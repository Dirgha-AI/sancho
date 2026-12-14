import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, metricsFor } from "../src/app.js";
import { JsonFileAuditLedgerStore } from "../src/audit/audit-ledger.js";
import { isValidRequestId, resolveRequestId } from "../src/middleware/request-id.js";
import { MetricsRegistry } from "../src/observability/metrics.js";
import { evaluateReadiness, probeStoreWritable } from "../src/observability/readiness.js";
import { JsonFileCaseStore, MemoryCaseStore } from "../src/store/case-store.js";
import { PostgresRlsCaseStore, type PostgresPool } from "../src/store/postgres-rls-store.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";

const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sancho-x3-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("GET /v1/health (liveness) vs GET /v1/ready (readiness)", () => {
  it("liveness keeps its shape and stays 200 even when readiness probes fail", async () => {
    const app = createApp(
      { demoMode: true },
      {
        readinessProbes: {
          storeWritable: async () => false,
          ledgerWritable: async () => {
            throw new Error("synthetic probe failure with a secret-shaped message");
          },
        },
      },
    );

    const health = await app.request("/v1/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", demoMode: true, providers: { configured: true } });

    const ready = await app.request("/v1/ready");
    expect(ready.status).toBe(503);
    const body = await ready.json();
    expect(body).toEqual({
      status: "not_ready",
      ready: false,
      demoMode: true,
      checks: { storeWritable: false, ledgerWritable: false, providers: { configured: true } },
    });
    expect(JSON.stringify(body)).not.toContain("synthetic probe failure");
  });

  it("ready is 200 with writable in-memory stores and reports provider booleans only", async () => {
    const app = createApp({ demoMode: true });
    const response = await app.request("/v1/ready");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ready",
      ready: true,
      demoMode: true,
      checks: { storeWritable: true, ledgerWritable: true, providers: { configured: true } },
    });
  });

  it("reports providers unconfigured in live mode without gating readiness on it", async () => {
    const app = createApp(
      { demoMode: false, jwtSecret: JWT_SECRET },
      { sarvamKey: "   " },
    );
    const response = await app.request("/v1/ready");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ready: true,
      checks: { storeWritable: true, ledgerWritable: true, providers: { configured: false } },
    });
  });

  it("a failing ledger probe alone makes the service not-ready", async () => {
    const app = createApp(
      { demoMode: true },
      { readinessProbes: { ledgerWritable: async () => false } },
    );
    const response = await app.request("/v1/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ready: false,
      checks: { storeWritable: true, ledgerWritable: false },
    });
  });

  it("file-backed stores pass their real writable probes without changing contents", async () => {
    const dir = tempDir();
    const caseFile = pathToFileURL(join(dir, "cases.json"));
    const ledgerFile = pathToFileURL(join(dir, "audit-ledger.json"));
    const store = new JsonFileCaseStore(caseFile);
    const ledger = new JsonFileAuditLedgerStore(ledgerFile);
    const app = createApp({ demoMode: true }, { store, auditLedger: ledger });

    const response = await app.request("/v1/ready");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ready: true,
      checks: { storeWritable: true, ledgerWritable: true },
    });
    // The probes rewrote identical empty state; no probe rows were appended.
    expect(JSON.parse(readFileSync(caseFile, "utf8"))).toEqual({ version: 1, cases: [] });
    expect(JSON.parse(readFileSync(ledgerFile, "utf8"))).toEqual({ version: 1, entries: [] });
  });

  it("a hung probe times out to not-writable instead of hanging readiness", async () => {
    const result = await evaluateReadiness({
      store: new MemoryCaseStore(),
      ledger: new JsonFileAuditLedgerStore(pathToFileURL(join(tempDir(), "ledger.json"))),
      providersConfigured: true,
      probes: { storeWritable: () => new Promise<boolean>(() => undefined) },
      probeTimeoutMs: 20,
    });
    expect(result).toEqual({
      ready: false,
      checks: { storeWritable: false, ledgerWritable: true, providers: { configured: true } },
    });
    await expect(
      probeStoreWritable(new MemoryCaseStore(), () => new Promise<boolean>(() => undefined), 20),
    ).resolves.toBe(false);
  });
});

describe("store writable probes (X3)", () => {
  it("sqlite probe proves writability and rolls back (no probe row survives)", async () => {
    const store = new SqliteCaseStore(join(tempDir(), "probe.db"));
    try {
      await expect(store.probeWritable()).resolves.toBe(true);
      await expect(store.probeWritable()).resolves.toBe(true);
      const page = await store.list({ limit: 10 });
      expect(page.items).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("postgres probe inserts under a probe tenant and rolls back (never commits)", async () => {
    const queries: string[] = [];
    const pool: PostgresPool = {
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql.trim().split(/\s+/).slice(0, 2).join(" "));
          return { rows: [], rowCount: 0 };
        },
        release: () => undefined,
      }),
      query: async () => ({ rows: [], rowCount: 0 }),
    };
    const store = new PostgresRlsCaseStore(pool);
    await expect(store.probeWritable()).resolves.toBe(true);
    expect(queries).toContain("BEGIN");
    expect(queries.some((q) => q.startsWith("INSERT INTO"))).toBe(true);
    expect(queries).toContain("ROLLBACK");
    expect(queries).not.toContain("COMMIT");
  });
});

describe("GET /v1/metrics (env/option-gated, privacy-safe aggregates)", () => {
  it("answers 404 by default", async () => {
    const app = createApp({ demoMode: true });
    const response = await app.request("/v1/metrics");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("counts by route template and status class, excluding probes and concrete paths", async () => {
    const app = createApp({ demoMode: true, metricsEnabled: true });
    await app.request("/v1/capabilities");
    await app.request("/v1/health");
    await app.request("/v1/ready");
    await app.request("/v1/nope-secret-segment");

    const response = await app.request("/v1/metrics");
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body).toMatchObject({
      enabled: true,
      requestsTotal: 2,
      byStatusClass: { "2xx": 1, "4xx": 1 },
      byRouteTemplate: { "/v1/capabilities": 1, unmatched: 1 },
    });
    const buckets = body.durationBucketsMs as Record<string, number>;
    expect(Object.values(buckets).reduce((sum, n) => sum + n, 0)).toBe(2);
    expect(text).not.toContain("nope-secret-segment");
    expect(metricsFor(app)?.snapshot().requestsTotal).toBe(2);
  });

  it("honours SANCHO_METRICS_ENABLED at creation; an explicit option wins over env", async () => {
    const previous = process.env.SANCHO_METRICS_ENABLED;
    process.env.SANCHO_METRICS_ENABLED = "true";
    try {
      const fromEnv = createApp({ demoMode: true });
      expect((await fromEnv.request("/v1/metrics")).status).toBe(200);
      const explicitOff = createApp({ demoMode: true, metricsEnabled: false });
      expect((await explicitOff.request("/v1/metrics")).status).toBe(404);
    } finally {
      if (previous === undefined) delete process.env.SANCHO_METRICS_ENABLED;
      else process.env.SANCHO_METRICS_ENABLED = previous;
    }
  });

  it("registry bounds route cardinality and excludes operational routes", () => {
    const registry = new MetricsRegistry(() => 0);
    registry.record("/v1/health", 200, 1);
    registry.record("/v1/ready", 200, 1);
    registry.record("/v1/metrics", 200, 1);
    for (let i = 0; i < 150; i += 1) registry.record(`/v1/route-${i}`, 200, 5);
    const snapshot = registry.snapshot();
    expect(snapshot.requestsTotal).toBe(150);
    // At most 100 distinct templates are kept; the rest collapse to `other`.
    const templates = Object.keys(snapshot.byRouteTemplate).filter((key) => key !== "unmatched" && key !== "other");
    expect(templates.length).toBeLessThanOrEqual(100);
    expect(snapshot.byRouteTemplate["other"]).toBe(50);
    expect(snapshot.byRouteTemplate["/v1/health"]).toBeUndefined();
  });
});

describe("request-id propagation (X3)", () => {
  it("validates inbound ids and mints a UUID otherwise", () => {
    expect(isValidRequestId(REQUEST_ID)).toBe(true);
    expect(isValidRequestId("req-abc_123:1")).toBe(true);
    expect(isValidRequestId("Bearer synthetic-secret")).toBe(false);
    expect(isValidRequestId("has space")).toBe(false);
    expect(isValidRequestId("https://example.test/x")).toBe(false);
    expect(isValidRequestId(undefined)).toBe(false);
    expect(resolveRequestId(REQUEST_ID)).toBe(REQUEST_ID);
    expect(resolveRequestId("Bearer synthetic-secret")).toMatch(UUID_PATTERN);
    expect(resolveRequestId(undefined)).toMatch(UUID_PATTERN);
  });

  it("echoes a valid inbound id on success and error responses; generates one when absent/invalid", async () => {
    const app = createApp({ demoMode: true });

    const ok = await app.request("/v1/health", { headers: { "x-request-id": REQUEST_ID } });
    expect(ok.headers.get("x-request-id")).toBe(REQUEST_ID);

    const missing = await app.request(`/v1/cases/${createCaseId()}`);
    expect(missing.headers.get("x-request-id") ?? "").toMatch(UUID_PATTERN);

    const invalid = await app.request("/v1/health", { headers: { "x-request-id": "Bearer synthetic-secret" } });
    const generated = invalid.headers.get("x-request-id") ?? "";
    expect(generated).toMatch(UUID_PATTERN);
    expect(generated).not.toContain("Bearer");
  });

  it("propagates the request id into structured provider logs", async () => {
    const consentId = createConsentId();
    const record: CaseRecord = {
      id: createCaseId(),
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
    };
    const store = new MemoryCaseStore();
    await store.upsert(record);
    const logs: string[] = [];
    const app = createApp({ demoMode: true }, { store, logSink: (line) => logs.push(line) });

    const response = await app.request("/v1/tts", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": REQUEST_ID },
      body: JSON.stringify({ consentId, languageTag: "hi", text: "Take one tablet." }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toBe(REQUEST_ID);
    const parsed = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.every((line) => line.requestId === REQUEST_ID)).toBe(true);
    expect(parsed.some((line) => line.route === "/v1/tts")).toBe(true);
  });
});
