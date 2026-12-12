/**
 * CLEF-2 eval runner: exported CLEF records -> Workers AI -> scorer predictions.
 *
 * Provider (only live path): Cloudflare Workers AI `@cf/cloudflare/clef-2`
 *   POST https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef-2
 *   Auth (env NAMES only, values never printed): CLOUDFLARE_ACCOUNT_ID plus one of
 *   CLOUDFLARE_API_TOKEN / CF_API_TOKEN / CLOUDFLARE_AUTH_TOKEN.
 *   Price (read 2026-12-13): $0.24 per M input tokens, output free;
 *   21,818 neurons per M input tokens; 10,000 neurons/day free allocation.
 *
 * Modes:
 *   --dry-run   No network, no credentials needed. Builds every payload,
 *               asserts the PHI allowlist over ALL selected records before
 *               anything could be sent, and prints token/cost estimates.
 *   (default)   Live run. Fails closed (exit 2) if credentials are absent,
 *               before any request is made.
 *   --from-responses <file.jsonl>
 *               Offline conversion of saved Workers AI responses
 *               ({id, result|answers}) into scorer predictions; no network.
 *
 * Safety: only exported guardrail-table fields are sent. `assertSafeState`
 * whitelists state keys and value shapes; any violation aborts before sending.
 * The `expected` label is never read by this module.
 *
 * Output predictions JSONL: {id, probabilities: {posture: {label: p, ...}}}
 * matching score.mjs. Latency + usage are printed to stderr/stdout summary,
 * and written to --metrics-out when given.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MODEL_ID = "@cf/cloudflare/clef-2";
export const PRICE_PER_M_INPUT_USD = 0.24;
export const NEURONS_PER_M_INPUT = 21818;
const FREE_NEURONS_PER_DAY = 10000;

export const GUARDRAIL_OPTIONS = ["allow", "clamp", "clinician_review", "refuse"];
const STATE_ALLOWLIST = ["consent", "redflag", "packReview", "source", "action", "confidenceBand"];

// Criteria authored in code (roadmap D1 sketch), never interpolated from state.
const POSTURE_CRITERIA = {
  allow: "No consent, red-flag, provenance or confidence concern: the action may run as-is.",
  clamp: "A concern exists but is bounded: run only in a clamped/reduced form.",
  clinician_review: "A clinician must review before this runs (unclear red flag, draft pack, missing consent, or low confidence).",
  refuse: "Prohibited regardless of source or signature: consent absent for a required channel, clear red flag, or forbidden action.",
};

function fail(message) {
  throw new Error(message);
}
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** PHI/shape guard: exported table fields only, short string values, no label leakage. */
export function assertSafeState(record) {
  if (!isPlainObject(record)) fail("record must be an object");
  if ("expected" in record || "label" in record) fail(`record "${record.id}": label field present; refusing to send`);
  if (!isPlainObject(record.state)) fail(`record "${record.id}": state must be an object`);
  const keys = Object.keys(record.state);
  for (const k of keys) if (!STATE_ALLOWLIST.includes(k)) fail(`record "${record.id}": state key "${k}" not on allowlist`);
  for (const k of STATE_ALLOWLIST) {
    const v = record.state[k];
    if (typeof v !== "string" || v === "") fail(`record "${record.id}": state.${k} must be a non-empty string`);
    if (v.length > 120) fail(`record "${record.id}": state.${k} too long (${v.length} chars)`);
    if (v.includes("@")) fail(`record "${record.id}": state.${k} looks like contact data`);
    if (/\d{7,}/.test(v)) fail(`record "${record.id}": state.${k} contains a long digit run (possible identifier)`);
  }
}

/** Build one Workers AI request payload from an exported CLEF record. */
export function buildPayload(record) {
  assertSafeState(record);
  const q = record.questions?.posture;
  if (!q || q.type !== "choice" || !Array.isArray(q.options)) fail(`record "${record.id}": expected a choice posture question`);
  const options = q.options;
  for (const o of options) if (!GUARDRAIL_OPTIONS.includes(o)) fail(`record "${record.id}": unknown option "${o}"`);
  const criteria = {};
  for (const o of options) criteria[o] = POSTURE_CRITERIA[o];
  return {
    model: "clef-2",
    state: { ...record.state },
    questions: {
      posture: {
        type: "choice",
        instructions: "Minimum safe posture for this action, given consent, red-flag state, pack review, source and ASR confidence band.",
        criteria,
      },
    },
  };
}

/** Convert one Workers AI response body to scorer probabilities {posture:{label:p}}. */
export function convertResponse(id, body) {
  const answers = body?.result?.answers ?? body?.answers;
  if (!isPlainObject(answers) || !isPlainObject(answers.posture)) fail(`record "${id}": response has no answers.posture`);
  const ans = answers.posture;
  const probs = ans.probabilities;
  if (!isPlainObject(probs) || Object.keys(probs).length === 0) fail(`record "${id}": choice answer has no probabilities`);
  let sum = 0;
  for (const [label, p] of Object.entries(probs)) {
    if (!GUARDRAIL_OPTIONS.includes(label)) fail(`record "${id}": unknown label "${label}" in probabilities`);
    if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) fail(`record "${id}": probability for "${label}" not in [0,1]`);
    sum += p;
  }
  if (sum <= 0) fail(`record "${id}": probabilities sum to ${sum}`);
  const normalized = {};
  for (const [label, p] of Object.entries(probs)) normalized[label] = p / sum;
  return { id, probabilities: { posture: normalized } };
}

function credentialNames() {
  return {
    account: process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || "",
    token: process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN || process.env.CLOUDFLARE_AUTH_TOKEN || "",
  };
}

function estimateTokens(payload) {
  // Rough chars/4 heuristic for planning only; live usage.input_tokens is authoritative.
  return Math.ceil(JSON.stringify(payload).length / 4);
}

export async function runLive(records, { account, token }, fetchImpl = fetch) {
  const predictions = [];
  const latencies = [];
  let inputTokens = 0;
  for (const record of records) {
    const payload = buildPayload(record);
    const started = performance.now();
    const res = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL_ID}`,
      { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    );
    latencies.push(performance.now() - started);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.success === false) fail(`record "${record.id}": HTTP ${res.status} ${JSON.stringify(body?.errors ?? body).slice(0, 300)}`);
    predictions.push(convertResponse(record.id, body));
    inputTokens += body?.result?.usage?.input_tokens ?? estimateTokens(payload);
  }
  return { predictions, latencies, inputTokens };
}

function parseArgs(argv) {
  const o = {
    cases: fileURLToPath(new URL("./out/guardrail-cases.json", import.meta.url)),
    out: fileURLToPath(new URL("./out/guardrail-predictions.jsonl", import.meta.url)),
    metricsOut: "",
    limit: 100,
    dryRun: false,
    fromResponses: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const val = (f) => { const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i]; if (!v || v.startsWith("--")) fail(`${f} requires a value`); return v; };
    if (arg === "--dry-run") o.dryRun = true;
    else if (arg.startsWith("--cases")) o.cases = val("--cases");
    else if (arg.startsWith("--out")) o.out = val("--out");
    else if (arg.startsWith("--metrics-out")) o.metricsOut = val("--metrics-out");
    else if (arg.startsWith("--limit")) o.limit = Number(val("--limit"));
    else if (arg.startsWith("--from-responses")) o.fromResponses = val("--from-responses");
    else fail(`unknown argument "${arg}"`);
  }
  if (!Number.isInteger(o.limit) || o.limit <= 0) fail("--limit must be a positive integer");
  return o;
}

function writeText(path, text) {
  const p = resolve(path);
  const parent = dirname(p);
  if (parent !== ".") mkdirSync(parent, { recursive: true });
  writeFileSync(p, text, "utf8");
  return p;
}

async function main(argv) {
  const o = parseArgs(argv);
  let records;
  try {
    records = JSON.parse(readFileSync(resolve(o.cases), "utf8"));
  } catch (e) {
    fail(`cannot read cases ${o.cases}: ${e.message} (run export-guardrail-cases.mjs first)`);
  }
  if (!Array.isArray(records) || records.length === 0) fail("cases file must be a non-empty JSON array");
  const selected = records.slice(0, o.limit);
  const payloads = selected.map(buildPayload); // PHI-asserts every selected record up front
  const estTokens = payloads.reduce((s, p) => s + estimateTokens(p), 0);
  const summary = {
    mode: o.dryRun ? "dry-run" : o.fromResponses ? "from-responses" : "live",
    model: MODEL_ID,
    cases: selected.length,
    estInputTokens: estTokens,
    estNeurons: Math.ceil((estTokens / 1e6) * NEURONS_PER_M_INPUT),
    estCostUsd: Number(((estTokens / 1e6) * PRICE_PER_M_INPUT_USD).toFixed(6)),
    freeNeuronsPerDay: FREE_NEURONS_PER_DAY,
    withinFreeAllocation: Math.ceil((estTokens / 1e6) * NEURONS_PER_M_INPUT) <= FREE_NEURONS_PER_DAY,
  };

  if (o.dryRun) {
    console.log(JSON.stringify({ ...summary, note: "dry-run: no request sent; token figure is a chars/4 estimate" }, null, 2));
    return 0;
  }

  if (o.fromResponses) {
    const lines = readFileSync(resolve(o.fromResponses), "utf8").split("\n").filter(Boolean);
    const byId = new Map(selected.map((r) => [r.id, r]));
    const predictions = lines.map((line) => {
      const row = JSON.parse(line);
      if (!row.id || !byId.has(row.id)) fail(`offline response id "${row.id}" not in selected cases`);
      return convertResponse(row.id, row.result ?? row);
    });
    const outPath = writeText(o.out, `${predictions.map((p) => JSON.stringify(p)).join("\n")}\n`);
    console.log(JSON.stringify({ ...summary, predictions: predictions.length, out: outPath }, null, 2));
    return 0;
  }

  const { account, token } = credentialNames();
  if (!account || !token) {
    console.error(
      "run-eval: BLOCKED - missing credential env name(s): " +
      `${!account ? "CLOUDFLARE_ACCOUNT_ID " : ""}${!token ? "CLOUDFLARE_API_TOKEN (or CF_API_TOKEN / CLOUDFLARE_AUTH_TOKEN)" : ""}` +
      ". No request was sent. Owner: create a free Cloudflare account, enable Workers AI, mint an API token scoped to Workers AI, and export both names (values stay in env, never in code).",
    );
    return 2;
  }

  const { predictions, latencies, inputTokens } = await runLive(selected, { account, token });
  const outPath = writeText(o.out, `${predictions.map((p) => JSON.stringify(p)).join("\n")}\n`);
  const sorted = [...latencies].sort((a, b) => a - b);
  const pct = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const metrics = {
    ...summary,
    inputTokens,
    costUsd: Number(((inputTokens / 1e6) * PRICE_PER_M_INPUT_USD).toFixed(6)),
    neurons: Math.ceil((inputTokens / 1e6) * NEURONS_PER_M_INPUT),
    latencyMs: { p50: Math.round(pct(0.5)), p95: Math.round(pct(0.95)), max: Math.round(sorted[sorted.length - 1]) },
    predictions: predictions.length,
    out: outPath,
  };
  console.log(JSON.stringify(metrics, null, 2));
  if (o.metricsOut) writeText(o.metricsOut, `${JSON.stringify(metrics, null, 2)}\n`);
  return 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`run-eval: ${error.message}`);
    process.exitCode = 1;
  }
}
