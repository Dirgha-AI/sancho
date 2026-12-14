import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkProviders, parseEnvFileValues } from "./check-providers.mjs";

/**
 * ASR bake-off harness over the repository golden set (measured, not claimed).
 *
 * Golden set: the existing ASR demo fixtures (`fixtures/api/asr/fixtures.json`)
 * used as reference transcripts, paired in file order with the synthetic
 * audio in `fixtures/synthetic/audio/` (`case-01.wav` …). Those WAV files are
 * 8 kHz tones — transport fixtures, not speaker recordings (see
 * `fixtures/README.md`) — so:
 *
 * - Fixture mode (the default, and the CI mode) runs the demo-fixture ASR
 *   provider (`demo-fixture`/`fixture-v1`, the same lookup the demo provider
 *   makes by `fixtureId`). It makes no network call and needs no key. Its
 *   WER of 0 is a harness self-check (normalisation + edit-distance +
 *   aggregation plumbing), never a speech-quality claim.
 * - Live mode (`--live`) additionally calls every *configured* live ASR
 *   provider using the exact HTTP contract of the app wiring
 *   (`apps/api/src/providers/openrouter-audio.ts`, `whisper-http.ts`,
 *   `sarvam.ts` — mirrored here because this script must run before the API
 *   is built). On tone audio a live WER measures only "tones are not
 *   speech"; speech WER stays UNMEASURED until consented/synthetic *speech*
 *   fixtures exist in the repo. There are none today.
 *
 * Reports hold counts, WER, latencies and error kinds only: no reference or
 * hypothesis text, no env values, no upstream bodies. A failed call counts
 * the utterance's reference words as deletions (no cherry-picking successes)
 * and is counted in `errors`.
 *
 * Cost per call is reported only where derivable: the fixture provider makes
 * no network call ($0). No price table exists in this repo and no provider
 * response here carries a price, so live cost/call is null (UNMEASURED)
 * rather than invented.
 */

export const OPENROUTER_ASR_BASE_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
export const OPENROUTER_ASR_MODEL = "openai/whisper-large-v3-turbo";
export const WHISPER_MODEL = "whisper-1";
export const SARVAM_ASR_BASE_URL = "https://api.sarvam.ai";
export const SARVAM_ASR_PATH = "/speech-to-text";
export const SARVAM_ASR_MODEL = "saaras:v4";

const FIXTURE_ID = /^[a-z0-9-]{1,64}$/;
const CALL_TIMEOUT_MS = 30_000;

/** Provider call failed. Carries the HTTP status only — never a body or value. */
export class AsrEvalProviderError extends Error {
  constructor(status) {
    super(`provider_http_${status}`);
    this.name = "AsrEvalProviderError";
    this.status = status;
  }
}

/**
 * Normalised tokens for WER: Unicode NFC, lower-cased, punctuation replaced
 * by spaces, split on whitespace. This is plain word WER — unlike Voice of
 * India's OI-WER it gives no credit for orthographic variation, so Indic
 * scores here are conservative and are not comparable to OI-WER numbers.
 */
export function transcriptTokens(text) {
  if (typeof text !== "string") return [];
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\p{P}/gu, " ")
    .split(/\s+/u)
    .filter((token) => token.length > 0);
}

/** Word-level Levenshtein counts for one reference/hypothesis pair. */
export function countWordErrors(reference, hypothesis) {
  const ref = transcriptTokens(reference);
  const hyp = transcriptTokens(hypothesis);
  let previous = Array.from({ length: hyp.length + 1 }, (_, index) => index);
  for (let i = 1; i <= ref.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= hyp.length; j += 1) {
      const substitution = previous[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitution);
    }
    previous = current;
  }
  return { edits: previous[hyp.length] ?? 0, refWords: ref.length, hypWords: hyp.length };
}

/**
 * Single-utterance WER. Empty reference convention: 0 when the hypothesis is
 * also empty, else 1 (corpus aggregation uses totals, never this convention).
 */
export function wordErrorRate(reference, hypothesis) {
  const { edits, refWords } = countWordErrors(reference, hypothesis);
  if (refWords === 0) return edits === 0 ? 0 : 1;
  return edits / refWords;
}

/** Nearest-rank percentile; null for an empty sample. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/**
 * Builds the golden set from parsed ASR fixture JSON: reference transcript
 * from `output.transcript`, audio paired deterministically in file order
 * (`case-01.wav`, `case-02.wav`, … in `fixtures/synthetic/audio/`).
 */
export function buildGoldenSet(fixtures) {
  if (!Array.isArray(fixtures) || fixtures.length === 0) {
    throw new Error("golden fixtures are invalid");
  }
  const seen = new Set();
  return fixtures.map((fixture, index) => {
    const valid =
      fixture !== null &&
      typeof fixture === "object" &&
      typeof fixture.id === "string" &&
      FIXTURE_ID.test(fixture.id) &&
      typeof fixture.languageTag === "string" &&
      fixture.languageTag.length > 0 &&
      typeof fixture.output?.transcript === "string";
    if (!valid || seen.has(fixture.id)) throw new Error("golden fixtures are invalid");
    seen.add(fixture.id);
    return Object.freeze({
      id: fixture.id,
      languageTag: fixture.languageTag,
      referenceTranscript: fixture.output.transcript,
      audio: `case-${String(index + 1).padStart(2, "0")}.wav`,
    });
  });
}

/**
 * The demo-fixture ASR provider over a golden set: answers by `fixtureId`
 * like `apps/api/src/providers/demo.ts`, ignoring the audio bytes.
 */
export function createFixtureAsrProvider(golden) {
  const byId = new Map(golden.map((entry) => [entry.id, entry.referenceTranscript]));
  return Object.freeze({
    provider: "demo-fixture",
    model: "fixture-v1",
    async transcribe(call) {
      const transcript = byId.get(call.fixtureId);
      if (transcript === undefined) throw new AsrEvalProviderError(502);
      return { provider: "demo-fixture", model: "fixture-v1", transcript };
    },
  });
}

/** CONFIGURED/UNCONFIGURED booleans for the three live ASR providers in scope. */
export function liveAsrProviderStatus(env) {
  const slices = new Map(checkProviders(env).providers.map((row) => [row.provider, row]));
  return ["openrouter-asr", "whisper-asr", "sarvam"].map((provider) => {
    const slice = slices.get(provider);
    return Object.freeze({
      provider,
      env: [...slice.env],
      present: { ...slice.present },
      configured: slice.configured,
      status: slice.status,
    });
  });
}

/** Default model name per live provider, mirroring the provider modules. */
export function defaultLiveModel(provider, env = {}) {
  if (provider === "openrouter-asr") {
    const override = (env.SANCHO_OPENROUTER_ASR_MODEL ?? "").trim();
    return override.length > 0 ? override : OPENROUTER_ASR_MODEL;
  }
  if (provider === "whisper-asr") return WHISPER_MODEL;
  if (provider === "sarvam") return SARVAM_ASR_MODEL;
  return null;
}

function wavBlob(bytes) {
  return new Blob([new Uint8Array(bytes)], { type: "audio/wav" });
}

async function providerJson(response) {
  if (!response.ok) throw new AsrEvalProviderError(response.status);
  try {
    return await response.json();
  } catch {
    throw new AsrEvalProviderError(502);
  }
}

function transcriptField(data) {
  if (data === null || typeof data !== "object" || typeof data.transcript !== "string") {
    throw new AsrEvalProviderError(502);
  }
  return data.transcript;
}

/**
 * A live ASR provider mirroring the app contract for `provider`
 * ("openrouter-asr" | "whisper-asr" | "sarvam"). The key is used only in the
 * outbound auth header, exactly as in the app provider modules.
 */
export function createLiveAsrProvider(provider, env, fetchImpl = globalThis.fetch) {
  if (provider === "openrouter-asr") {
    const apiKey = env.OPENROUTER_API_KEY ?? "";
    const model = defaultLiveModel(provider, env);
    return Object.freeze({
      provider: "openrouter",
      model,
      async transcribe(call) {
        const form = new FormData();
        form.append("file", wavBlob(call.audio), "take.wav");
        form.append("model", model);
        const lang = call.languageTag.split("-")[0]?.toLowerCase();
        if (lang && /^[a-z]{2,3}$/.test(lang)) form.append("language", lang);
        const response = await fetchImpl(OPENROUTER_ASR_BASE_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: call.signal,
        });
        const data = await providerJson(response);
        if (data === null || typeof data !== "object" || typeof data.text !== "string") {
          throw new AsrEvalProviderError(502);
        }
        return { provider: "openrouter", model, transcript: data.text.trim() };
      },
    });
  }
  if (provider === "whisper-asr") {
    const apiKey = env.WHISPER_API_KEY ?? "";
    const apiUrl = (env.WHISPER_API_URL ?? "").trim();
    return Object.freeze({
      provider: "whisper",
      model: WHISPER_MODEL,
      async transcribe(call) {
        const form = new FormData();
        form.append("file", wavBlob(call.audio), "audio.wav");
        form.append("model", WHISPER_MODEL);
        form.append("response_format", "json");
        form.append("language", call.languageTag.split("-")[0] ?? call.languageTag);
        const response = await fetchImpl(apiUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: call.signal,
        });
        return { provider: "whisper", model: WHISPER_MODEL, transcript: transcriptField(await providerJson(response)) };
      },
    });
  }
  if (provider === "sarvam") {
    const apiKey = env.SARVAM_API_KEY ?? "";
    return Object.freeze({
      provider: "sarvam",
      model: SARVAM_ASR_MODEL,
      async transcribe(call) {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(call.audio)]), "input.bin");
        form.append("model", SARVAM_ASR_MODEL);
        form.append("language_code", call.languageTag);
        const response = await fetchImpl(`${SARVAM_ASR_BASE_URL}${SARVAM_ASR_PATH}`, {
          method: "POST",
          headers: { "api-subscription-key": apiKey },
          body: form,
          signal: call.signal,
        });
        return { provider: "sarvam", model: SARVAM_ASR_MODEL, transcript: transcriptField(await providerJson(response)) };
      },
    });
  }
  throw new Error("unknown live ASR provider");
}

function summarizeRows(goldenById, rows) {
  const groups = new Map();
  const overall = { n: 0, errors: 0, refWords: 0, edits: 0, hypWords: 0, latencies: [] };
  for (const row of rows) {
    const golden = goldenById.get(row.id);
    const counts = row.error === null
      ? countWordErrors(golden.referenceTranscript, row.hypothesis)
      : { edits: transcriptTokens(golden.referenceTranscript).length, refWords: 0, hypWords: 0 };
    const refWords = row.error === null ? counts.refWords : transcriptTokens(golden.referenceTranscript).length;
    const group = groups.get(row.languageTag) ?? { n: 0, errors: 0, refWords: 0, edits: 0, hypWords: 0, latencies: [] };
    for (const bucket of [group, overall]) {
      bucket.n += 1;
      bucket.errors += row.error === null ? 0 : 1;
      bucket.refWords += refWords;
      bucket.edits += counts.edits;
      bucket.hypWords += counts.hypWords;
      bucket.latencies.push(row.latencyMs);
    }
    groups.set(row.languageTag, group);
  }
  const finish = (bucket) => ({
    n: bucket.n,
    errors: bucket.errors,
    refWords: bucket.refWords,
    edits: bucket.edits,
    hypWords: bucket.hypWords,
    wer: bucket.refWords > 0 ? bucket.edits / bucket.refWords : null,
    latencyP50Ms: percentile(bucket.latencies, 50),
    latencyP95Ms: percentile(bucket.latencies, 95),
  });
  return {
    overall: finish(overall),
    byLanguage: Object.fromEntries([...groups.entries()].map(([languageTag, bucket]) => [languageTag, finish(bucket)])),
  };
}

/**
 * Runs `providers` over `golden`. A descriptor without `transcribe` is
 * reported UNMEASURED and never called. `readAudio(name)` supplies bytes;
 * `now()` is the clock (injectable for tests).
 */
export async function evaluateAsr({ golden, providers, readAudio, now = () => performance.now() }) {
  const goldenById = new Map(golden.map((entry) => [entry.id, entry]));
  const providerReports = [];
  for (const descriptor of providers) {
    const base = {
      provider: descriptor.provider,
      mode: descriptor.mode,
      configured: descriptor.configured ?? true,
      model: descriptor.model ?? null,
      costPerCallUsd: descriptor.mode === "fixture" ? 0 : null,
      costNote: descriptor.mode === "fixture"
        ? "no network call"
        : "not derivable from repo provider contract or response (UNMEASURED)",
    };
    if (typeof descriptor.transcribe !== "function") {
      providerReports.push({
        ...base,
        measured: false,
        status: descriptor.configured ? "CONFIGURED" : "UNCONFIGURED",
        n: 0,
        errors: 0,
        refWords: 0,
        edits: 0,
        hypWords: 0,
        wer: null,
        latencyP50Ms: null,
        latencyP95Ms: null,
        byLanguage: {},
      });
      continue;
    }
    const rows = [];
    for (const entry of golden) {
      const audio = await readAudio(entry.audio);
      const started = now();
      let hypothesis = null;
      let error = null;
      let model = descriptor.model ?? null;
      try {
        const out = await descriptor.transcribe({
          audio: new Uint8Array(audio),
          languageTag: entry.languageTag,
          fixtureId: entry.id,
          consentId: "eval-asr-fixture",
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
        if (typeof out?.transcript !== "string") throw new AsrEvalProviderError(502);
        hypothesis = out.transcript;
        if (typeof out.model === "string") model = out.model;
      } catch (caught) {
        error = caught instanceof AsrEvalProviderError ? `provider_http_${caught.status}` : "provider_error";
      }
      rows.push({
        id: entry.id,
        languageTag: entry.languageTag,
        hypothesis,
        error,
        latencyMs: Math.max(0, now() - started),
        model,
      });
    }
    const { overall, byLanguage } = summarizeRows(goldenById, rows);
    providerReports.push({
      ...base,
      measured: true,
      status: "MEASURED",
      model: rows[0]?.model ?? base.model,
      ...overall,
      byLanguage,
    });
  }
  return {
    harness: "eval-asr",
    golden: {
      count: golden.length,
      languages: [...new Set(golden.map((entry) => entry.languageTag))],
      audio: "synthetic tone WAV transport fixtures (not speech recordings)",
      referenceSource: "fixtures/api/asr/fixtures.json output.transcript",
    },
    providers: providerReports,
  };
}

function formatWer(wer) {
  return wer === null ? "UNMEASURED" : `${(wer * 100).toFixed(2)}%`;
}

function formatMs(value) {
  return value === null ? "-" : `${value.toFixed(1)}ms`;
}

/** Human-readable table. Counts and statuses only — never transcript text. */
export function formatEvalReport(report) {
  const lines = [
    `ASR eval: golden n=${report.golden.count} languages=${report.golden.languages.join(",")}`,
    "note: audio is tone transport fixtures, not speech; fixture WER is a harness self-check",
  ];
  for (const row of report.providers) {
    if (!row.measured) {
      lines.push(`${row.provider} [${row.mode} model=${row.model ?? "n/a"}]: UNMEASURED (${row.status}, not run)`);
      continue;
    }
    lines.push(
      `${row.provider} [${row.mode} model=${row.model ?? "n/a"} overall]: n=${row.n} refWords=${row.refWords} edits=${row.edits} WER=${formatWer(row.wer)} p50=${formatMs(row.latencyP50Ms)} p95=${formatMs(row.latencyP95Ms)} errors=${row.errors} cost/call=${row.costPerCallUsd === null ? "UNMEASURED" : `$${row.costPerCallUsd}`}`,
    );
    for (const [languageTag, bucket] of Object.entries(row.byLanguage)) {
      lines.push(
        `  ${languageTag}: n=${bucket.n} refWords=${bucket.refWords} edits=${bucket.edits} WER=${formatWer(bucket.wer)} p50=${formatMs(bucket.latencyP50Ms)} p95=${formatMs(bucket.latencyP95Ms)} errors=${bucket.errors}`,
      );
    }
  }
  return lines.join("\n");
}

function usage() {
  return [
    "Usage: node scripts/eval-asr.mjs [--live] [--env-file <path>] [--json]",
    "Default (fixture mode) runs the demo-fixture provider only: no network, no keys, exits 1 on any fixture error.",
    "--live also calls every CONFIGURED live ASR provider (OpenRouter ASR, Whisper URL, Sarvam).",
    "With --env-file, values in that file take precedence for presence checks; values are never printed.",
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  let envFile = undefined;
  let live = false;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--json") json = true;
    else if (args[i] === "--live") live = true;
    else if (args[i] === "--env-file") {
      envFile = args[i + 1];
      i += 1;
      if (envFile === undefined) {
        console.error(usage());
        process.exitCode = 2;
        return;
      }
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(usage());
      return;
    } else {
      console.error(`unknown argument: ${args[i]}`);
      console.error(usage());
      process.exitCode = 2;
      return;
    }
  }

  let env = { ...process.env };
  if (envFile !== undefined) {
    let text;
    try {
      text = readFileSync(envFile, "utf8");
    } catch {
      console.error("eval-asr: env file could not be read");
      process.exitCode = 1;
      return;
    }
    env = { ...env, ...Object.fromEntries(parseEnvFileValues(text)) };
  }

  let golden;
  try {
    const fixturesPath = fileURLToPath(new URL("../fixtures/api/asr/fixtures.json", import.meta.url));
    golden = buildGoldenSet(JSON.parse(readFileSync(fixturesPath, "utf8")));
  } catch {
    console.error("eval-asr: golden fixture set could not be loaded");
    process.exitCode = 1;
    return;
  }
  const audioDir = fileURLToPath(new URL("../fixtures/synthetic/audio/", import.meta.url));
  const readAudio = (name) => readFileSync(join(audioDir, name));

  const fixtureProvider = createFixtureAsrProvider(golden);
  const descriptors = [{
    provider: "demo-fixture",
    mode: "fixture",
    configured: true,
    model: fixtureProvider.model,
    transcribe: fixtureProvider.transcribe,
  }];
  for (const row of liveAsrProviderStatus(env)) {
    const liveProvider = live && row.configured ? createLiveAsrProvider(row.provider, env) : undefined;
    descriptors.push({
      provider: row.provider,
      mode: "live",
      configured: row.configured,
      model: defaultLiveModel(row.provider, env),
      transcribe: liveProvider?.transcribe,
    });
  }

  let report;
  try {
    report = await evaluateAsr({ golden, providers: descriptors, readAudio });
  } catch {
    console.error("eval-asr: golden audio could not be read");
    process.exitCode = 1;
    return;
  }
  console.log(json ? JSON.stringify(report, null, 2) : formatEvalReport(report));
  const failedProviders = report.providers.filter((row) => row.measured && row.errors > 0);
  if (failedProviders.length > 0) {
    console.error(`eval-asr: ${failedProviders.map((row) => row.provider).join(", ")} reported provider error(s) (see report)`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await main();
}
