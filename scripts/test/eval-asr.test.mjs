import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AsrEvalProviderError,
  buildGoldenSet,
  countWordErrors,
  createFixtureAsrProvider,
  createLiveAsrProvider,
  evaluateAsr,
  formatEvalReport,
  liveAsrProviderStatus,
  percentile,
  transcriptTokens,
  wordErrorRate,
} from "../eval-asr.mjs";

const SECRET_MARKER = "SYNTHETIC-SECRET-VALUE-DO-NOT-PRINT";

function response(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const RIFF_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

function miniGolden() {
  return buildGoldenSet([
    { id: "asr-en-01", languageTag: "en", output: { transcript: "one two three four" } },
    { id: "asr-hi-01", languageTag: "hi", output: { transcript: "alpha beta" } },
  ]);
}

describe("eval-asr: normalisation and WER", () => {
  it("tokenises with NFC, case folding and punctuation removal across scripts", () => {
    expect(transcriptTokens("Hello, WORLD!")).toEqual(["hello", "world"]);
    expect(transcriptTokens("मुझे गोली।")).toEqual(["मुझे", "गोली"]);
    expect(transcriptTokens("أحتاج حبة؟")).toEqual(["أحتاج", "حبة"]);
  });

  it("scores exact, substitution, insertion and deletion cases", () => {
    expect(wordErrorRate("one two three", "one two three")).toBe(0);
    expect(wordErrorRate("one two three four", "one two 3 four")).toBe(0.25);
    expect(wordErrorRate("one two", "one extra two")).toBe(0.5);
    expect(wordErrorRate("one two three", "one three")).toBeCloseTo(1 / 3);
    expect(countWordErrors("one two", "one")).toEqual({ edits: 1, refWords: 2, hypWords: 1 });
  });

  it("handles empty hypotheses and references explicitly", () => {
    expect(wordErrorRate("one two", "")).toBe(1);
    expect(wordErrorRate("", "")).toBe(0);
    expect(wordErrorRate("", "something")).toBe(1);
  });

  it("uses nearest-rank percentiles and null for an empty sample", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
  });
});

describe("eval-asr: golden set", () => {
  it("builds the real repo golden set paired with the tone WAV fixtures", () => {
    const fixtures = JSON.parse(
      readFileSync(new URL("../../fixtures/api/asr/fixtures.json", import.meta.url), "utf8"),
    );
    const golden = buildGoldenSet(fixtures);
    expect(golden.map((entry) => entry.id)).toEqual(fixtures.map((fixture) => fixture.id));
    expect(golden.map((entry) => entry.languageTag)).toEqual(["en", "hi", "hi-Latn", "ta", "ar"]);
    expect(golden.map((entry) => entry.audio)).toEqual([
      "case-01.wav",
      "case-02.wav",
      "case-03.wav",
      "case-04.wav",
      "case-05.wav",
    ]);
    for (const entry of golden) {
      const bytes = readFileSync(new URL(`../../fixtures/synthetic/audio/${entry.audio}`, import.meta.url));
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(entry.referenceTranscript.length).toBeGreaterThan(0);
    }
  });

  it("rejects malformed and duplicate golden fixtures", () => {
    expect(() => buildGoldenSet([])).toThrow("golden fixtures are invalid");
    expect(() => buildGoldenSet([{ id: "Bad Id", languageTag: "en", output: { transcript: "x" } }])).toThrow();
    expect(() => buildGoldenSet([{ id: "asr-en-01", languageTag: "en", output: {} }])).toThrow();
    const one = { id: "asr-en-01", languageTag: "en", output: { transcript: "x" } };
    expect(() => buildGoldenSet([one, one])).toThrow();
  });
});

describe("eval-asr: provider configuration (booleans only)", () => {
  it("reports configured providers without ever holding a value in the row", () => {
    const rows = liveAsrProviderStatus({
      OPENROUTER_API_KEY: SECRET_MARKER,
      WHISPER_API_KEY: SECRET_MARKER,
      WHISPER_API_URL: "https://example.invalid/stt",
    });
    expect(rows.find((row) => row.provider === "openrouter-asr")).toMatchObject({ configured: true, status: "CONFIGURED" });
    expect(rows.find((row) => row.provider === "whisper-asr")).toMatchObject({ configured: true, status: "CONFIGURED" });
    expect(rows.find((row) => row.provider === "sarvam")).toMatchObject({ configured: false, status: "UNCONFIGURED" });
    expect(JSON.stringify(rows)).not.toContain(SECRET_MARKER);
  });

  it("requires both Whisper values and treats whitespace as unconfigured", () => {
    const onlyKey = liveAsrProviderStatus({ WHISPER_API_KEY: SECRET_MARKER });
    expect(onlyKey.find((row) => row.provider === "whisper-asr").configured).toBe(false);
    const blank = liveAsrProviderStatus({ OPENROUTER_API_KEY: "   ", SARVAM_API_KEY: "" });
    expect(blank.find((row) => row.provider === "openrouter-asr").configured).toBe(false);
    expect(blank.find((row) => row.provider === "sarvam").configured).toBe(false);
  });
});

describe("eval-asr: live provider contracts", () => {
  it("calls OpenRouter ASR like openrouter-audio.ts (model, language, text field)", async () => {
    const calls = [];
    const provider = createLiveAsrProvider("openrouter-asr", { OPENROUTER_API_KEY: SECRET_MARKER }, async (url, init) => {
      calls.push({ url, init });
      return response(200, { text: "  hello eval  " });
    });
    const out = await provider.transcribe({
      audio: RIFF_BYTES,
      languageTag: "hi-Latn",
      fixtureId: "asr-hi-01",
      signal: new AbortController().signal,
    });
    expect(out).toEqual({ provider: "openrouter", model: "openai/whisper-large-v3-turbo", transcript: "hello eval" });
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${SECRET_MARKER}`);
    const form = calls[0].init.body;
    expect(form.get("model")).toBe("openai/whisper-large-v3-turbo");
    expect(form.get("language")).toBe("hi");
    expect(form.get("file").name).toBe("take.wav");
  });

  it("maps a non-ok OpenRouter reply to a status-only error (body never echoed)", async () => {
    const provider = createLiveAsrProvider("openrouter-asr", { OPENROUTER_API_KEY: SECRET_MARKER }, async () =>
      response(401, { error: SECRET_MARKER }),
    );
    const failure = await provider
      .transcribe({ audio: RIFF_BYTES, languageTag: "en", signal: new AbortController().signal })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(AsrEvalProviderError);
    expect(failure.status).toBe(401);
    expect(failure.message).not.toContain(SECRET_MARKER);
  });

  it("calls the Whisper URL like whisper-http.ts (whisper-1, transcript field)", async () => {
    const calls = [];
    const provider = createLiveAsrProvider(
      "whisper-asr",
      { WHISPER_API_KEY: SECRET_MARKER, WHISPER_API_URL: "https://example.invalid/stt" },
      async (url, init) => {
        calls.push({ url, init });
        return response(200, { transcript: "synthetic reply" });
      },
    );
    const out = await provider.transcribe({
      audio: RIFF_BYTES,
      languageTag: "ta",
      signal: new AbortController().signal,
    });
    expect(out).toEqual({ provider: "whisper", model: "whisper-1", transcript: "synthetic reply" });
    expect(calls[0].url).toBe("https://example.invalid/stt");
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${SECRET_MARKER}`);
    expect(calls[0].init.body.get("model")).toBe("whisper-1");
    expect(calls[0].init.body.get("language")).toBe("ta");
  });

  it("calls Sarvam like sarvam.ts (saaras model, full language_code, transcript field)", async () => {
    const calls = [];
    const provider = createLiveAsrProvider("sarvam", { SARVAM_API_KEY: SECRET_MARKER }, async (url, init) => {
      calls.push({ url, init });
      return response(200, { transcript: "synthetic reply" });
    });
    const out = await provider.transcribe({
      audio: RIFF_BYTES,
      languageTag: "hi-Latn",
      signal: new AbortController().signal,
    });
    expect(out).toEqual({ provider: "sarvam", model: "saaras:v4", transcript: "synthetic reply" });
    expect(calls[0].url).toBe("https://api.sarvam.ai/speech-to-text");
    expect(calls[0].init.headers["api-subscription-key"]).toBe(SECRET_MARKER);
    expect(calls[0].init.body.get("model")).toBe("saaras:v4");
    expect(calls[0].init.body.get("language_code")).toBe("hi-Latn");
    expect(calls[0].init.body.get("file").name).toBe("input.bin");
  });
});

describe("eval-asr: evaluation and aggregation", () => {
  it("fixture mode is an exact self-check: WER 0 per language, $0, no secret text", async () => {
    const golden = miniGolden();
    const fixture = createFixtureAsrProvider(golden);
    let tick = 0;
    const report = await evaluateAsr({
      golden,
      providers: [
        { provider: "demo-fixture", mode: "fixture", configured: true, model: fixture.model, transcribe: fixture.transcribe },
        { provider: "sarvam", mode: "live", configured: false, model: "saaras:v4" },
      ],
      readAudio: async () => RIFF_BYTES,
      now: () => (tick += 5),
    });
    const [demo, sarvam] = report.providers;
    expect(demo).toMatchObject({ measured: true, n: 2, errors: 0, edits: 0, wer: 0, costPerCallUsd: 0 });
    expect(demo.byLanguage.en.wer).toBe(0);
    expect(demo.byLanguage.hi.wer).toBe(0);
    expect(demo.latencyP50Ms).toBe(5);
    expect(sarvam).toMatchObject({ measured: false, status: "UNCONFIGURED", wer: null, n: 0 });
    expect(sarvam.byLanguage).toEqual({});
    expect(JSON.stringify(report)).not.toContain(SECRET_MARKER);
    expect(formatEvalReport(report)).toContain("UNMEASURED (UNCONFIGURED, not run)");
  });

  it("aggregates corpus WER (total edits / total reference words), not a mean of WERs", async () => {
    const golden = miniGolden();
    const perturbed = {
      async transcribe(call) {
        return {
          provider: "fake",
          model: "fake-1",
          transcript: call.fixtureId === "asr-en-01" ? "one two three 4" : "alpha beta",
        };
      },
    };
    const report = await evaluateAsr({
      golden,
      providers: [{ provider: "fake-live", mode: "live", configured: true, transcribe: perturbed.transcribe }],
      readAudio: async () => RIFF_BYTES,
      now: () => 0,
    });
    const [row] = report.providers;
    expect(row.byLanguage.en).toMatchObject({ edits: 1, refWords: 4, wer: 0.25 });
    expect(row.byLanguage.hi.wer).toBe(0);
    expect(row).toMatchObject({ edits: 1, refWords: 6 });
    expect(row.wer).toBeCloseTo(1 / 6);
    expect(row.costPerCallUsd).toBeNull();
  });

  it("counts a failed call as full deletions and records only an error kind", async () => {
    const golden = miniGolden();
    const report = await evaluateAsr({
      golden,
      providers: [{
        provider: "fake-live",
        mode: "live",
        configured: true,
        transcribe: async (call) => {
          if (call.fixtureId === "asr-hi-01") throw new Error(SECRET_MARKER);
          return { provider: "fake", model: "fake-1", transcript: SECRET_MARKER };
        },
      }],
      readAudio: async () => RIFF_BYTES,
      now: () => 0,
    });
    const [row] = report.providers;
    expect(row.errors).toBe(1);
    expect(row.byLanguage.hi).toMatchObject({ errors: 1, edits: 2, refWords: 2, wer: 1 });
    expect(JSON.stringify(report)).not.toContain(SECRET_MARKER);
    expect(formatEvalReport(report)).not.toContain(SECRET_MARKER);
  });
});
