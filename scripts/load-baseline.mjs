import { pathToFileURL } from "node:url";

/**
 * Local load baseline over an ephemeral loopback server (measured, not claimed).
 *
 * Boots the real API in demo mode with an in-memory case store on an
 * ephemeral 127.0.0.1 port (the built `apps/api/dist/app.js`, loaded lazily in
 * `main` so unit tests never need a build), seeds one synthetic case with a
 * granted cloud-processing consent, then hammers three endpoints at a fixed
 * concurrency:
 *
 * - `health`        GET  /v1/health   (liveness, no store/provider work)
 * - `cases`         GET  /v1/cases    (demo-mode case list read)
 * - `chat-fixture`  POST /v1/chat     (demo-fixture chat provider, no network)
 *
 * Per endpoint it records request count, error count (any response that is
 * not the expected 200, or a thrown fetch), status counts, throughput
 * (requests/second over the endpoint's wall-clock window) and nearest-rank
 * p50/p95/p99 latencies. Nothing about request/response bodies is recorded.
 *
 * Rate-limit note: the provider routes carry a production per-client limiter
 * of 60 calls/minute (W6). A single-key baseline above that cap would measure
 * the limiter (fast 429s), not the server, so the ephemeral server is created
 * with proxy trust on and every request carries a unique synthetic
 * `X-Forwarded-For` client key. That only rotates the limiter bucket; the
 * production wiring keeps its single-client cap, whose behaviour is covered
 * by the API unit tests. The report states this mode explicitly.
 *
 * SLO targets (`LOAD_SLO`) are local-baseline targets for the demo-fixture
 * path on a reference host (loopback, in-memory store, no network provider),
 * documented in docs/ARCHITECTURE.md §8. They are not live-provider latency
 * claims: in live mode, provider network time dominates chat latency.
 */

export const DEFAULT_CONCURRENCY = 10;
export const DEFAULT_REQUESTS_PER_ENDPOINT = 200;
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Local baseline SLOs: p95 ceiling per endpoint at the default concurrency. */
export const LOAD_SLO = Object.freeze({
  health: Object.freeze({ p95Ms: 100 }),
  cases: Object.freeze({ p95Ms: 100 }),
  "chat-fixture": Object.freeze({ p95Ms: 250 }),
});

const MAX_CONCURRENCY = 100;
const MAX_REQUESTS_PER_ENDPOINT = 10_000;

/** Nearest-rank percentile; null for an empty sample. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/** Latency/throughput summary for one endpoint run. */
export function summarizeLatencies(latenciesMs, durationMs) {
  return {
    reqPerSec: durationMs > 0 ? (latenciesMs.length / durationMs) * 1000 : null,
    p50Ms: percentile(latenciesMs, 50),
    p95Ms: percentile(latenciesMs, 95),
    p99Ms: percentile(latenciesMs, 99),
  };
}

/**
 * The fixed endpoint set. The chat body is synthetic demo text against the
 * seeded consent/case created by the ephemeral boot; no other ids exist.
 */
export function buildLoadEndpoints({ consentId, caseId }) {
  return Object.freeze([
    Object.freeze({ name: "health", method: "GET", path: "/v1/health", expectedStatus: 200 }),
    Object.freeze({ name: "cases", method: "GET", path: "/v1/cases", expectedStatus: 200 }),
    Object.freeze({
      name: "chat-fixture",
      method: "POST",
      path: "/v1/chat",
      expectedStatus: 200,
      body: Object.freeze({
        consentId,
        caseId,
        languageTag: "en",
        messages: Object.freeze([Object.freeze({ role: "user", content: "Headache since morning" })]),
      }),
    }),
  ]);
}

/** Unique synthetic limiter key per request (ephemeral-server mode only). */
export function syntheticClientKey(index) {
  return `synthetic-load-client-${index}`;
}

function positiveIntFlag(args, index, flag, fallback, max) {
  const raw = args[index + 1];
  if (raw === undefined) throw new Error(`${flag} needs a value`);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${flag} must be an integer between 1 and ${max}`);
  }
  return value;
}

/** Parses CLI args. Throws `Error` with a plain message on invalid input. */
export function parseLoadArgs(argv) {
  const parsed = {
    concurrency: DEFAULT_CONCURRENCY,
    requestsPerEndpoint: DEFAULT_REQUESTS_PER_ENDPOINT,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") parsed.json = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--concurrency") {
      parsed.concurrency = positiveIntFlag(argv, i, arg, parsed.concurrency, MAX_CONCURRENCY);
      i += 1;
    } else if (arg === "--requests") {
      parsed.requestsPerEndpoint = positiveIntFlag(argv, i, arg, parsed.requestsPerEndpoint, MAX_REQUESTS_PER_ENDPOINT);
      i += 1;
    } else if (arg === "--timeout-ms") {
      parsed.timeoutMs = positiveIntFlag(argv, i, arg, parsed.timeoutMs, 120_000);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return parsed;
}

async function runEndpoint({ baseUrl, endpoint, indexOffset, concurrency, requests, timeoutMs, fetchImpl, now }) {
  const latencies = [];
  const statusCounts = {};
  let errors = 0;
  let next = 0;
  const startedAll = now();

  async function worker() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= requests) return;
      const started = now();
      let status = 0;
      try {
        const init = {
          method: endpoint.method,
          headers: { "x-forwarded-for": syntheticClientKey(indexOffset + index) },
          signal: AbortSignal.timeout(timeoutMs),
        };
        if (endpoint.body !== undefined) {
          init.headers["content-type"] = "application/json";
          init.body = JSON.stringify(endpoint.body);
        }
        const response = await fetchImpl(`${baseUrl}${endpoint.path}`, init);
        status = response.status;
        // Consume the body so keep-alive sockets return to the pool.
        await response.text();
      } catch {
        status = 0;
      }
      latencies.push(Math.max(0, now() - started));
      const key = String(status);
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
      if (status !== endpoint.expectedStatus) errors += 1;
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, requests) }, () => worker()));
  const durationMs = Math.max(0, now() - startedAll);
  const summary = summarizeLatencies(latencies, durationMs);
  const slo = LOAD_SLO[endpoint.name] ?? null;
  return {
    name: endpoint.name,
    method: endpoint.method,
    path: endpoint.path,
    requests,
    errors,
    statusCounts,
    durationMs,
    ...summary,
    sloP95Ms: slo?.p95Ms ?? null,
    meetsSlo: slo !== null && errors === 0 && summary.p95Ms !== null && summary.p95Ms <= slo.p95Ms,
  };
}

/**
 * Runs every endpoint sequentially at the fixed concurrency against
 * `baseUrl`. `fetchImpl` and `now` are injectable for tests.
 */
export async function runLoadBaseline({
  baseUrl,
  endpoints,
  concurrency = DEFAULT_CONCURRENCY,
  requestsPerEndpoint = DEFAULT_REQUESTS_PER_ENDPOINT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  now = () => performance.now(),
}) {
  const results = [];
  let indexOffset = 0;
  for (const endpoint of endpoints) {
    results.push(
      await runEndpoint({
        baseUrl,
        endpoint,
        indexOffset,
        concurrency,
        requests: requestsPerEndpoint,
        timeoutMs,
        fetchImpl,
        now,
      }),
    );
    indexOffset += requestsPerEndpoint;
  }
  return {
    harness: "load-baseline",
    mode: "ephemeral local server (demo mode, in-memory case store, loopback)",
    clientKeyMode:
      "rotating synthetic X-Forwarded-For per request on the ephemeral server only (production provider limiter remains 60/min per client)",
    concurrency,
    requestsPerEndpoint,
    timeoutMs,
    endpoints: results,
    sloMet: results.every((row) => row.meetsSlo),
  };
}

function formatMs(value) {
  return value === null ? "-" : `${value.toFixed(1)}ms`;
}

function formatRate(value) {
  return value === null ? "-" : value.toFixed(1);
}

/** Human-readable table. Counts and latencies only — never body content. */
export function formatLoadReport(report) {
  const lines = [
    `Load baseline: concurrency=${report.concurrency} requests/endpoint=${report.requestsPerEndpoint} mode=${report.mode}`,
    `client keys: ${report.clientKeyMode}`,
  ];
  for (const row of report.endpoints) {
    const slo = row.sloP95Ms === null ? "no SLO" : `SLO p95<=${row.sloP95Ms}ms ${row.meetsSlo ? "PASS" : "FAIL"}`;
    lines.push(
      `${row.name} ${row.method} ${row.path}: n=${row.requests} errors=${row.errors} req/s=${formatRate(row.reqPerSec)} p50=${formatMs(row.p50Ms)} p95=${formatMs(row.p95Ms)} p99=${formatMs(row.p99Ms)} ${slo}`,
    );
  }
  lines.push(`SLO overall: ${report.sloMet ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}

function usage() {
  return [
    "Usage: node scripts/load-baseline.mjs [--concurrency <n>] [--requests <n>] [--timeout-ms <n>] [--json]",
    "Boots an ephemeral loopback demo-mode server (built dist required: run `npm run build` first),",
    "then hammers GET /v1/health, GET /v1/cases and POST /v1/chat (demo fixture) at a fixed concurrency.",
    `Defaults: concurrency=${DEFAULT_CONCURRENCY}, requests per endpoint=${DEFAULT_REQUESTS_PER_ENDPOINT}, timeout=${DEFAULT_TIMEOUT_MS}ms.`,
  ].join("\n");
}

/**
 * Boots the built API on an ephemeral loopback port with one seeded synthetic
 * consented case. Dist imports are dynamic so importing this module (tests)
 * never requires a build. Returns a handle whose `close()` stops the server.
 */
export async function startEphemeralServer() {
  const [{ createApp }, { MemoryCaseStore }, core, { serve }] = await Promise.all([
    import("../apps/api/dist/app.js"),
    import("../apps/api/dist/store/case-store.js"),
    import("../packages/core/dist/index.js"),
    import("@hono/node-server"),
  ]);
  // Clear any key the shell happens to carry, so live providers cannot be built.
  for (const key of ["SARVAM_API_KEY", "WHISPER_API_KEY", "WHISPER_API_URL", "OPENROUTER_API_KEY", "HEYGEN_API_KEY"]) {
    delete process.env[key];
  }
  const store = new MemoryCaseStore();
  const consentId = core.createConsentId();
  const caseId = core.createCaseId();
  await store.upsert({
    id: caseId,
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: "2026-11-18T10:00:00.000Z", language: "en" }],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });
  const app = createApp(
    { demoMode: true, providerMode: "demo", trustProxy: true },
    { store, logSink: () => undefined },
  );
  const server = await new Promise((resolve) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
      resolve({ server: started, port: info.port });
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    endpoints: buildLoadEndpoints({ consentId, caseId }),
    close: () =>
      new Promise((resolveClose) => {
        server.server.close(() => resolveClose());
        server.server.closeIdleConnections?.();
      }),
  };
}

async function main() {
  let options;
  try {
    options = parseLoadArgs(process.argv.slice(2));
  } catch (caught) {
    console.error(caught instanceof Error ? caught.message : "invalid arguments");
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }

  let handle;
  try {
    handle = await startEphemeralServer();
  } catch {
    console.error("load-baseline: ephemeral server could not start (is the API built? run `npm run build`)");
    process.exitCode = 1;
    return;
  }
  try {
    const report = await runLoadBaseline({
      baseUrl: handle.baseUrl,
      endpoints: handle.endpoints,
      concurrency: options.concurrency,
      requestsPerEndpoint: options.requestsPerEndpoint,
      timeoutMs: options.timeoutMs,
    });
    console.log(options.json ? JSON.stringify(report, null, 2) : formatLoadReport(report));
    if (!report.sloMet) process.exitCode = 1;
  } finally {
    await handle.close();
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await main();
}
