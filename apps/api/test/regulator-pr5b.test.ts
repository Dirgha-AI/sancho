import { createPrivateKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TenantRole } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppDeps } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { FileTraceSource, MemoryAuditSink, SYNTHETIC_CASE_REF_HASH } from "../src/routes/regulator.js";
import { JsonlAuditSink, AuditSinkError } from "../src/regulator/ledger-sink.js";
import { verifyRegulatorBundle } from "../src/regulator/bundle.js";

// Synthetic values only. In-process `app.request` — no server, no network.

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TS = "2026-12-13T09:00:00.000Z";
const ENV_KEYS = ["SANCHO_AUDIT_LEDGER_PATH", "SANCHO_TRACE_LOG_DIR", "SANCHO_BUNDLE_SIGNING_KEY_PATH"] as const;

const tmpDirs: string[] = [];
const savedEnv: Partial<Record<string, string | undefined>> = {};

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "regtrace-pr5b-"));
  tmpDirs.push(dir);
  return dir;
}

function setEnv(key: string, value: string): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  process.env[key] = value;
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (key in savedEnv) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
      delete savedEnv[key];
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function token(roles: readonly TenantRole[]): string {
  return signJwtForTests({ secret: SECRET, organizationId: "org-a", roles });
}

function authHeaders(roles: readonly TenantRole[]): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token(roles)}` };
}

function setup(deps: AppDeps = {}) {
  return { app: createApp({ demoMode: false, jwtSecret: SECRET }, deps) };
}

describe("JsonlAuditSink (PR5b ledger sink)", () => {
  it("append + readback: lines carry eventId and the stored event fields", async () => {
    const dir = tempDir();
    const path = join(dir, "audit.jsonl");
    const sink = new JsonlAuditSink(path);
    const first = await sink.append({
      type: "mode_entered",
      surface: "developer",
      ts: TS,
      role: "developer",
      organizationId: "org-a",
    });
    const second = await sink.append({
      type: "trace_shown",
      surface: "regulator",
      ts: TS,
      role: "regulator",
      organizationId: "org-a",
      caseRefHash: SYNTHETIC_CASE_REF_HASH,
    });
    expect(first.eventId).toBe("audit_synth_1");
    expect(second.eventId).toBe("audit_synth_2");
    const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ eventId: "audit_synth_1", type: "mode_entered", role: "developer" });
    expect(lines[1]).toMatchObject({ eventId: "audit_synth_2", type: "trace_shown", caseRefHash: SYNTHETIC_CASE_REF_HASH });
  });

  it("concurrent emits are serialized: exact count, all lines parse, ids unique", async () => {
    const dir = tempDir();
    const path = join(dir, "audit.jsonl");
    const sink = new JsonlAuditSink(path);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        sink.append({ type: "mode_entered", surface: "developer", ts: TS, role: "developer", organizationId: "org-a" }),
      ),
    );
    expect(new Set(results.map((r) => r.eventId)).size).toBe(20);
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(20);
    const ids = lines.map((line) => (JSON.parse(line) as { eventId: string }).eventId);
    expect(new Set(ids).size).toBe(20);
  });

  it("write failure rejects with AuditSinkError and the endpoint maps it to generic 500 (no path leak)", async () => {
    const dir = tempDir();
    const sink = new JsonlAuditSink(dir); // a directory: appendFile must fail
    await expect(
      sink.append({ type: "mode_entered", surface: "developer", ts: TS, role: "developer", organizationId: "org-a" }),
    ).rejects.toBeInstanceOf(AuditSinkError);

    const { app } = setup({ auditSink: sink });
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["developer"]),
      body: JSON.stringify({ type: "mode_entered", surface: "developer", ts: TS }),
    });
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).toContain("internal_error");
    expect(text).not.toContain(dir);
  });

  it("env SANCHO_AUDIT_LEDGER_PATH wires the ledger sink in createApp (unset = in-memory default)", async () => {
    const dir = tempDir();
    const path = join(dir, "env-audit.jsonl");
    setEnv("SANCHO_AUDIT_LEDGER_PATH", path);
    const { app } = setup();
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["developer"]),
      body: JSON.stringify({ type: "mode_entered", surface: "developer", ts: TS }),
    });
    expect(response.status).toBe(200);
    const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([expect.objectContaining({ type: "mode_entered", role: "developer" })]);
  });
});

describe("single emission (PR5b): GET is the only trace_shown emitter", () => {
  it("one GET appends exactly one trace_shown; a client POST trace_shown afterwards is 410 and appends nothing", async () => {
    const sink = new MemoryAuditSink();
    const { app } = setup({ auditSink: sink });
    const get = await app.request(`/v1/regulator/trace?caseRefHash=${SYNTHETIC_CASE_REF_HASH}`, {
      headers: authHeaders(["regulator"]),
    });
    expect(get.status).toBe(200);
    expect(sink.events().map((e) => e.type)).toEqual(["trace_shown"]);

    const post = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ type: "trace_shown", surface: "regulator", ts: TS }),
    });
    expect(post.status).toBe(410);
    expect((await post.json()).error.message).toContain("/v1/regulator/trace");
    expect(sink.events().map((e) => e.type)).toEqual(["trace_shown"]);
  });

  it("mode_entered and trace_hidden remain client-emitted", async () => {
    const sink = new MemoryAuditSink();
    const { app } = setup({ auditSink: sink });
    for (const type of ["mode_entered", "trace_hidden"] as const) {
      const response = await app.request("/v1/audit/events", {
        method: "POST",
        headers: authHeaders(["developer"]),
        body: JSON.stringify({ type, surface: "developer", ts: TS }),
      });
      expect(response.status).toBe(200);
    }
    expect(sink.events().map((e) => e.type)).toEqual(["mode_entered", "trace_hidden"]);
  });
});

describe("FileTraceSource (PR5b)", () => {
  function writeLogDir(lines: readonly string[]): string {
    const dir = tempDir();
    writeFileSync(join(dir, "session-log.jsonl"), `${lines.join("\n")}\n`);
    return dir;
  }

  const scopedA = JSON.stringify({ id: "a0", ts: TS, lane: "l", kind: "launch", label: "scoped A", caseRefHash: "sha256:case-a-001" });
  const scopedB = JSON.stringify({ id: "b0", ts: TS, lane: "l", kind: "gate", label: "scoped B", verdict: "FAIL", caseRefHash: "sha256:case-b-002" });
  const unscoped = JSON.stringify({ id: "u0", ts: TS, lane: "l", kind: "tool", label: "unscoped line" });
  const malformed = "{not json";
  const extraField = JSON.stringify({ id: "x0", ts: TS, lane: "l", label: "extra field line", secretDetail: "MUST_BE_DROPPED", caseRefHash: "sha256:case-a-001" });

  it("scopes by caseRefHash, includes unscoped lines with warning, drops unknown fields and malformed lines", () => {
    const source = new FileTraceSource(writeLogDir([scopedA, scopedB, unscoped, malformed, extraField]));
    const lookup = source.lookup("sha256:case-a-001");
    expect(lookup.events.map((e) => e.id)).toEqual(["a0", "x0", "u0"]);
    expect(lookup.scope).toBe("unscoped-dev");
    expect(lookup.warning).toContain("unscoped dev mode");
    expect(JSON.stringify(lookup.events)).not.toContain("MUST_BE_DROPPED");
    expect(JSON.stringify(lookup.events)).not.toContain("scoped B");
  });

  it("fully-scoped hash returns scope caseRefHash with no warning", () => {
    const source = new FileTraceSource(writeLogDir([scopedB]));
    const lookup = source.lookup("sha256:case-b-002");
    expect(lookup.scope).toBe("caseRefHash");
    expect(lookup.warning).toBeUndefined();
    expect(lookup.events.map((e) => e.id)).toEqual(["b0"]);
  });

  it("missing directory → empty events plus unscoped warning (never silently scoped)", () => {
    const source = new FileTraceSource(join(tempDir(), "does-not-exist"));
    const lookup = source.lookup("sha256:case-a-001");
    expect(lookup.events).toEqual([]);
    expect(lookup.scope).toBe("unscoped-dev");
    expect(lookup.warning).toContain("unavailable");
  });

  it("endpoint: unscoped warning present in response; missing dir still 200 + audited", async () => {
    const dir = writeLogDir([scopedA, unscoped]);
    const sink = new MemoryAuditSink();
    const { app } = setup({ auditSink: sink, traceSource: new FileTraceSource(dir) });
    const response = await app.request("/v1/regulator/trace?caseRefHash=sha256:case-a-001", {
      headers: authHeaders(["regulator"]),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toBe("unscoped-dev");
    expect(body.warning).toContain("unscoped dev mode");
    expect(body.events.map((e: { id: string }) => e.id)).toEqual(["a0", "u0"]);
    expect(sink.events().map((e) => e.type)).toEqual(["trace_shown"]);

    const sink2 = new MemoryAuditSink();
    const missing = setup({
      auditSink: sink2,
      traceSource: new FileTraceSource(join(tempDir(), "nope")),
    }).app;
    const missingRes = await missing.request("/v1/regulator/trace?caseRefHash=sha256:case-a-001", {
      headers: authHeaders(["regulator"]),
    });
    expect(missingRes.status).toBe(200);
    const missingBody = await missingRes.json();
    expect(missingBody.events).toEqual([]);
    expect(missingBody.warning).toContain("unavailable");
    expect(sink2.events().map((e) => e.type)).toEqual(["trace_shown"]);
  });

  it("env SANCHO_TRACE_LOG_DIR wires the file source in createApp", async () => {
    const dir = writeLogDir([scopedA]);
    setEnv("SANCHO_TRACE_LOG_DIR", dir);
    const { app } = setup();
    const response = await app.request("/v1/regulator/trace?caseRefHash=sha256:case-a-001", {
      headers: authHeaders(["developer"]),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.events.map((e: { label: string }) => e.label)).toEqual(["scoped A"]);
    expect(body.scope).toBe("caseRefHash");
  });
});

describe("pinned bundle key (PR5b)", () => {
  it("PEM key file via env → keyLabel pinned:<basename>, bundle verifies, public key matches", async () => {
    const dir = tempDir();
    const keys = generateSigningKeyPair();
    const path = join(dir, "bundle-pinned.pem");
    writeFileSync(path, keys.privateKeyPem, "utf8");
    setEnv("SANCHO_BUNDLE_SIGNING_KEY_PATH", path);
    const { app } = setup();
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(200);
    const signed = await response.json();
    expect(signed.keyLabel).toBe("pinned:bundle-pinned.pem");
    expect(signed.publicKey).toBe(keys.publicKeyPem);
    expect(verifyRegulatorBundle(signed)).toBe(true);
  });

  it("hex seed key file via env → pinned label and verifiable bundle", async () => {
    const dir = tempDir();
    const keys = generateSigningKeyPair();
    const der = createPrivateKey(keys.privateKeyPem).export({ type: "pkcs8", format: "der" });
    const seedHex = Buffer.from(der).subarray(-32).toString("hex");
    const path = join(dir, "seed.hex");
    writeFileSync(path, `${seedHex}\n`, "utf8");
    setEnv("SANCHO_BUNDLE_SIGNING_KEY_PATH", path);
    const { app } = setup();
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["developer"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(200);
    const signed = await response.json();
    expect(signed.keyLabel).toBe("pinned:seed.hex");
    expect(verifyRegulatorBundle(signed)).toBe(true);
  });

  it("invalid key file → bundle endpoint generic 500 with no key material or path leak; other routes unaffected", async () => {
    const dir = tempDir();
    const path = join(dir, "broken.pem");
    writeFileSync(path, "not-a-key SECRET_MATERIAL_VALUE", "utf8");
    setEnv("SANCHO_BUNDLE_SIGNING_KEY_PATH", path);
    const { app } = setup();
    const bundle = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(bundle.status).toBe(500);
    const text = JSON.stringify(await bundle.json());
    expect(text).toContain("internal_error");
    expect(text).not.toContain("SECRET_MATERIAL_VALUE");
    expect(text).not.toContain("broken.pem");
    expect(text).not.toContain("signature");

    const other = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ type: "mode_entered", surface: "regulator", ts: TS }),
    });
    expect(other.status).toBe(200);
  });

  it("missing key file → bundle 500 generic (lazy: app creation and other routes unaffected)", async () => {
    setEnv("SANCHO_BUNDLE_SIGNING_KEY_PATH", join(tempDir(), "absent.pem"));
    const { app } = setup();
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("absent.pem");
  });
});
