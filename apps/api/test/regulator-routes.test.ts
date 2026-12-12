import { describe, expect, it } from "vitest";
import type { TenantRole } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { createApp, platformAuditEventsFor, type AppDeps } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  MemoryAuditSink,
  SYNTHETIC_CASE_REF_HASH,
  type AuditSink,
} from "../src/routes/regulator.js";
import {
  computeRowsHash,
  loadGuardrailDecisionTable,
  verifyRegulatorBundle,
} from "../src/regulator/bundle.js";

// Every value here is synthetic. In-process `app.request` only — no server.

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TS = "2026-12-13T09:00:00.000Z";

function token(roles: readonly TenantRole[]): string {
  return signJwtForTests({ secret: SECRET, organizationId: "org-a", roles });
}

function authHeaders(roles: readonly TenantRole[]): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token(roles)}` };
}

function setup(deps: AppDeps = {}) {
  const app = createApp({ demoMode: false, jwtSecret: SECRET }, deps);
  return { app };
}

const failingSink: AuditSink = {
  append: async () => {
    throw new Error("sink down (synthetic)");
  },
};

describe("POST /v1/audit/events", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const { app } = setup();
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "mode_entered", surface: "developer", ts: TS }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
    );
  });

  it("accepts mode_entered for any authenticated role and returns eventId (unified ledger sink default)", async () => {
    const { app } = setup();
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["patient"]),
      body: JSON.stringify({ type: "mode_entered", role: "patient", surface: "developer", ts: TS }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; eventId: string };
    expect(body.ok).toBe(true);
    expect(typeof body.eventId).toBe("string");
    // Step-8 unification: the default sink is the E5 ledger-first platform
    // sink, so the event is in the collector under the returned id.
    expect(platformAuditEventsFor(app).map((event) => event.id)).toContain(body.eventId);
    expect(platformAuditEventsFor(app).map((event) => event.action)).toEqual(["mode_entered"]);
  });

  it("stores the server-derived role, ignoring any client-claimed role", async () => {
    const sink = new MemoryAuditSink();
    const { app } = setup({ auditSink: sink });
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({
        type: "mode_entered",
        role: "patient",
        surface: "regulator",
        ts: TS,
        caseRefHash: SYNTHETIC_CASE_REF_HASH,
      }),
    });
    expect(response.status).toBe(200);
    expect(sink.events()).toEqual([
      {
        type: "mode_entered",
        surface: "regulator",
        ts: TS,
        role: "regulator",
        // Step-8: routes stamp the verified JWT subject for the unified ledger actorId.
        actorId: "synthetic-subject",
        organizationId: "org-a",
        caseRefHash: SYNTHETIC_CASE_REF_HASH,
      },
    ]);
  });

  it.each([["patient"], ["clinician"], ["regulator"], ["developer"]] as const)(
    "PR5b single-emission: client trace_shown POST for role %s is 410 Gone with a GET pointer, sink untouched",
    async (role) => {
      const sink = new MemoryAuditSink();
      const { app } = setup({ auditSink: sink });
      const response = await app.request("/v1/audit/events", {
        method: "POST",
        headers: authHeaders([role]),
        body: JSON.stringify({ type: "trace_shown", role, surface: "regulator", ts: TS }),
      });
      expect(response.status).toBe(410);
      const body = await response.json();
      expect(body.error.code).toBe("gone");
      expect(body.error.message).toContain("/v1/regulator/trace");
      expect(JSON.stringify(body)).not.toContain("SERVER_FIXTURE");
      expect(sink.events()).toEqual([]);
    },
  );

  it("rejects unknown event types with 400", async () => {
    const { app } = setup();
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ type: "case_deleted", surface: "regulator", ts: TS }),
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("invalid_request");
    expect(JSON.stringify(body)).not.toContain("case_deleted");
  });

  it("rejects extra PHI/content fields with 400 and never echoes values", async () => {
    const { app } = setup();
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({
        type: "trace_shown",
        surface: "regulator",
        ts: TS,
        label: "SECRET_LABEL_VALUE",
        detail: "SECRET_DETAIL_VALUE",
        caseId: "case_RAW_IDENTIFIER",
        transcript: "patient words secret",
      }),
    });
    expect(response.status).toBe(400);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("SECRET_LABEL_VALUE");
    expect(text).not.toContain("SECRET_DETAIL_VALUE");
    expect(text).not.toContain("case_RAW_IDENTIFIER");
    expect(text).not.toContain("patient words secret");
  });

  it("rejects a bad surface token and a bad timestamp with 400", async () => {
    const { app } = setup();
    for (const body of [
      { type: "mode_entered", surface: "Regulator Surface!", ts: TS },
      { type: "mode_entered", surface: "regulator", ts: "not-a-date" },
    ]) {
      const response = await app.request("/v1/audit/events", {
        method: "POST",
        headers: authHeaders(["regulator"]),
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

  it("fails closed with generic 500 when the sink throws (mode_entered append)", async () => {
    const { app } = setup({ auditSink: failingSink });
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ type: "mode_entered", surface: "regulator", ts: TS }),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "internal_error" }) }),
    );
  });
});

describe("GET /v1/regulator/trace", () => {
  it("rejects unauthenticated with 401", async () => {
    const { app } = setup();
    const response = await app.request(`/v1/regulator/trace?caseRefHash=${SYNTHETIC_CASE_REF_HASH}`);
    expect(response.status).toBe(401);
  });

  it.each([["patient"], ["clinician"], ["caregiver"], ["org_admin"]] as const)(
    "rejects role %s with generic 403 and no fixture leak",
    async (role) => {
      const { app } = setup();
      const response = await app.request(`/v1/regulator/trace?caseRefHash=${SYNTHETIC_CASE_REF_HASH}`, {
        headers: authHeaders([role]),
      });
      expect(response.status).toBe(403);
      const text = JSON.stringify(await response.json());
      expect(text).toContain("tenant_access_denied");
      expect(text).not.toContain("SERVER_FIXTURE");
      expect(text).not.toContain(SYNTHETIC_CASE_REF_HASH);
    },
  );

  it("returns fixture events for regulator/developer and emits trace_shown server-side first", async () => {
    for (const role of ["regulator", "developer"] as const) {
      const sink = new MemoryAuditSink();
      const { app } = setup({ auditSink: sink });
      const response = await app.request(`/v1/regulator/trace?caseRefHash=${SYNTHETIC_CASE_REF_HASH}`, {
        headers: authHeaders([role]),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.synthetic).toBe(true);
      expect(body.label).toBe("SYNTHETIC TRACE FIXTURE");
      expect(body.events).toHaveLength(3);
      expect(JSON.stringify(body.events)).toContain("SERVER_FIXTURE");
      expect(sink.events()).toEqual([
        expect.objectContaining({ type: "trace_shown", surface: role, role, caseRefHash: SYNTHETIC_CASE_REF_HASH }),
      ]);
    }
  });

  it("sink failure → generic 500 with NO data returned (fail-closed)", async () => {
    const { app } = setup({ auditSink: failingSink });
    const response = await app.request(`/v1/regulator/trace?caseRefHash=${SYNTHETIC_CASE_REF_HASH}`, {
      headers: authHeaders(["regulator"]),
    });
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).toContain("internal_error");
    expect(text).not.toContain("SERVER_FIXTURE");
    expect(text).not.toContain("events");
  });

  it("unknown hash returns only the unscoped fixture lines with the unscoped warning (PR5b), still emits, missing hash is 400", async () => {
    const sink = new MemoryAuditSink();
    const { app } = setup({ auditSink: sink });
    const unknown = await app.request("/v1/regulator/trace?caseRefHash=sha256:unknown-case-999", {
      headers: authHeaders(["regulator"]),
    });
    expect(unknown.status).toBe(200);
    const body = await unknown.json();
    // fx0 is scoped to the fixture hash (excluded); fx1/fx2 carry no hash → unscoped fallback.
    expect(body.events.map((e: { id: string }) => e.id)).toEqual(["fx1", "fx2"]);
    expect(body.scope).toBe("unscoped-dev");
    expect(body.warning).toContain("unscoped dev mode");
    expect(sink.events()).toHaveLength(1);

    const missing = await app.request("/v1/regulator/trace", { headers: authHeaders(["regulator"]) });
    expect(missing.status).toBe(400);
  });
});

describe("POST /v1/regulator/bundle (signed export)", () => {
  const decisionTable = {
    tableVersion: "v-test",
    rows: [
      { ruleId: "S-0", decision: "ALLOW", context: "consent" },
      { ruleId: "S-9", decision: "FAIL", context: "research_release" },
    ],
  };

  it("rejects patient with generic 403 (no leak) and unauthenticated with 401", async () => {
    const { app } = setup({ guardrailDecisionTable: decisionTable });
    const asPatient = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["patient"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(asPatient.status).toBe(403);
    const text = JSON.stringify(await asPatient.json());
    expect(text).not.toContain("SERVER_FIXTURE");
    expect(text).not.toContain("rowsHash");

    const unauth = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(unauth.status).toBe(401);
  });

  it("returns a verifiable signed bundle: rowsHash over the injected table, pinned key label", async () => {
    const keys = generateSigningKeyPair();
    const { app } = setup({
      guardrailDecisionTable: decisionTable,
      regulatorBundleKeyPair: keys,
      regulatorBundleKeyLabel: "pinned-test",
    });
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(200);
    const signed = await response.json();
    expect(signed.keyLabel).toBe("pinned-test");
    expect(signed.publicKey).toBe(keys.publicKeyPem);
    expect(signed.bundle.tableVersion).toBe("v-test");
    expect(signed.bundle.rowsHash).toBe(computeRowsHash(decisionTable.rows));
    expect(signed.bundle.receipts).toEqual([]);
    expect(signed.bundle.events).toHaveLength(3);
    expect(verifyRegulatorBundle(signed)).toBe(true);
  });

  it("tamper fails verification (event label and rowsHash)", async () => {
    const { app } = setup({ guardrailDecisionTable: decisionTable });
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["developer"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(200);
    const signed = await response.json();
    expect(signed.keyLabel).toContain("ephemeral-dev");
    expect(verifyRegulatorBundle(signed)).toBe(true);

    const tamperedEvent = structuredClone(signed);
    tamperedEvent.bundle.events[0].label = "tampered label";
    expect(verifyRegulatorBundle(tamperedEvent)).toBe(false);

    const tamperedHash = structuredClone(signed);
    tamperedHash.bundle.rowsHash = "sha256:0000";
    expect(verifyRegulatorBundle(tamperedHash)).toBe(false);

    expect(verifyRegulatorBundle(null)).toBe(false);
    expect(verifyRegulatorBundle({ bundle: {} })).toBe(false);
  });

  it("default decision table loads from fixtures/guardrail-decision-table.json", async () => {
    const { app } = setup();
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH }),
    });
    expect(response.status).toBe(200);
    const signed = await response.json();
    const table = loadGuardrailDecisionTable();
    expect(signed.bundle.tableVersion).toBe(table.tableVersion);
    expect(signed.bundle.rowsHash).toBe(computeRowsHash(table.rows));
    expect(verifyRegulatorBundle(signed)).toBe(true);
  });

  it("rejects extra body fields with 400 and never echoes values", async () => {
    const { app } = setup({ guardrailDecisionTable: decisionTable });
    const response = await app.request("/v1/regulator/bundle", {
      method: "POST",
      headers: authHeaders(["regulator"]),
      body: JSON.stringify({ caseRefHash: SYNTHETIC_CASE_REF_HASH, detail: "SECRET_DETAIL_VALUE" }),
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain("SECRET_DETAIL_VALUE");
  });
});
