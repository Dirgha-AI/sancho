import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createAuditId,
  createCaseId,
  createUuidV4,
  type AuditEvent,
  type CaseRecord,
  type Prescription,
} from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import {
  POSTGRES_RLS_SCHEMA,
  PostgresRlsCaseStore,
  applyPostgresRlsSchema,
  type PostgresClient,
  type PostgresPool,
  type PostgresQueryResult,
} from "../src/store/postgres-rls-store.js";
import { ApiError } from "../src/errors.js";
import { issueApprovalReceipt } from "../src/governance/receipt-issuance.js";

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();

function makeCase(): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: at(0),
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [],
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
}

function makePrescription(): Prescription {
  return {
    id: createUuidV4(),
    clinicianId: "synthetic-clinician",
    approvedAtISO: at(5),
    medicineName: "Synthetic Medicine",
    strength: "10 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "7 days",
    patientLanguage: "en",
    instructionText: "Take one tablet each morning.",
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
    schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 7 },
  };
}

const RECEIPT_KEYS = generateSigningKeyPair();

function receiptForApproval(caseId: string, prescription: Prescription, receiptId: string) {
  return issueApprovalReceipt({ receiptId, caseId, prescription, keys: RECEIPT_KEYS });
}

function makeAudit(caseId: string): AuditEvent {
  return {
    id: createAuditId(),
    atISO: at(6),
    actorType: "clinician",
    actorId: "synthetic-clinician",
    action: "approve_instruction",
    caseId,
  };
}

class MockPostgresPool implements PostgresPool {
  private currentTenant: string = "";
  readonly queries: string[] = [];
  readonly cases = new Map<string, { record_json: string; organization_id: string; clinician_status: string; created_at: string; subject_id: string | null }>();
  readonly prescriptions = new Map<string, { case_id: string; id: string; record_json: string }>();
  readonly auditEvents = new Map<string, { case_id: string; id: string; record_json: string }>();
  readonly provenance = new Map<number, { case_id: string; record_json: string }>();
  readonly consents = new Map<string, { case_id: string; id: string; kind: string; granted: boolean; record_json: string }>();
  readonly receipts = new Map<string, { case_id: string; record_json: string }>();
  readonly tombstones = new Map<string, { case_id: string; organization_id: string | null; stub_json: string; deleted_at: string | null }>();

  async connect(): Promise<PostgresClient> {
    return {
      query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<PostgresQueryResult<R>> => {
        const trimmed = sql.trim();
        this.queries.push(trimmed);
        if (trimmed === "BEGIN" || trimmed === "COMMIT" || trimmed === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }
        if (trimmed.startsWith("SELECT set_config('app.tenant_id'")) {
          this.currentTenant = (params[0] as string) || "";
          return { rows: [], rowCount: 0 };
        }

        // Cases SELECT by ID
        if (trimmed.startsWith("SELECT record_json, organization_id FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = this.cases.get(id);
          if (!found) return { rows: [], rowCount: 0 };
          if (this.currentTenant && found.organization_id !== this.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        // Tenant-discovery lookups (X14 SECURITY DEFINER functions; tenant-agnostic like the real ones)
        if (trimmed.startsWith("SELECT sancho_case_organization($1)")) {
          const id = params[0] as string;
          const org = this.cases.get(id)?.organization_id ?? this.tombstones.get(id)?.organization_id ?? null;
          return { rows: [{ organization_id: org } as unknown as R], rowCount: 1 };
        }
        if (trimmed.startsWith("SELECT sancho_case_subject($1)")) {
          const id = params[0] as string;
          const subject = this.cases.get(id)?.subject_id ?? null;
          return { rows: [{ subject_id: subject } as unknown as R], rowCount: 1 };
        }
        if (trimmed.startsWith("SELECT sancho_case_organizations()")) {
          const organizations = new Set<string>();
          for (const found of this.cases.values()) organizations.add(found.organization_id);
          for (const found of this.tombstones.values()) {
            if (found.organization_id !== null) organizations.add(found.organization_id);
          }
          return {
            rows: [...organizations].map((organization_id) => ({ organization_id }) as unknown as R),
            rowCount: organizations.size,
          };
        }
        if (trimmed.startsWith("SELECT case_id, organization_id, stub_json, deleted_at FROM sancho_case_tombstone($1)")) {
          const id = params[0] as string;
          const found = this.tombstones.get(id);
          return found ? { rows: [found as unknown as R], rowCount: 1 } : { rows: [], rowCount: 0 };
        }

        // Cases SELECT for UPDATE
        if (trimmed.includes("FROM cases WHERE id = $1 FOR UPDATE")) {
          const id = params[0] as string;
          const found = this.cases.get(id);
          if (!found) return { rows: [], rowCount: 0 };
          if (this.currentTenant && found.organization_id !== this.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        // Cases INSERT
        if (trimmed.startsWith("INSERT INTO cases")) {
          const [id, org, json, created, status, subjectId] = params as [string, string, string, string, string, string?];
          this.cases.set(id, { organization_id: org, record_json: json, created_at: created, clinician_status: status, subject_id: subjectId ?? null });
          return { rows: [], rowCount: 1 };
        }

        // Cases UPDATE
        if (trimmed.startsWith("UPDATE cases SET")) {
          const json = params[0] as string;
          const id = params[params.length - 1] as string;
          const existing = this.cases.get(id);
          if (existing) {
            this.cases.set(id, { ...existing, record_json: json });
          }
          return { rows: [], rowCount: existing ? 1 : 0 };
        }

        // Prescriptions INSERT
        if (trimmed.startsWith("INSERT INTO prescriptions")) {
          const [caseId, rxId, json] = params as [string, string, string];
          this.prescriptions.set(`${caseId}:${rxId}`, { case_id: caseId, id: rxId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Audit Events INSERT
        if (trimmed.startsWith("INSERT INTO audit_events")) {
          const [caseId, evId, json] = params as [string, string, string];
          this.auditEvents.set(`${caseId}:${evId}`, { case_id: caseId, id: evId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Receipts INSERT (upsert)
        if (trimmed.startsWith("INSERT INTO receipts")) {
          const [caseId, json] = params as [string, string];
          this.receipts.set(caseId, { case_id: caseId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Receipts SELECT by case
        if (trimmed.startsWith("SELECT record_json FROM receipts WHERE case_id = $1")) {
          const caseId = params[0] as string;
          const found = this.receipts.get(caseId);
          if (!found) return { rows: [], rowCount: 0 };
          const owner = this.cases.get(caseId);
          if (this.currentTenant && owner && owner.organization_id !== this.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        if (trimmed.startsWith("SELECT 1 FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = this.cases.get(id);
          if (!found || (this.currentTenant && found.organization_id !== this.currentTenant)) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [{ "?column?": 1 } as unknown as R], rowCount: 1 };
        }

        // Tombstones (X13; reads go through sancho_case_tombstone above)
        if (trimmed.startsWith("INSERT INTO case_tombstones")) {
          const [caseId, org, stub, deletedAt] = params as [string, string | null, string, string?];
          this.tombstones.set(caseId, { case_id: caseId, organization_id: org, stub_json: stub, deleted_at: deletedAt ?? null });
          return { rows: [], rowCount: 1 };
        }
        if (trimmed.startsWith("DELETE FROM case_tombstones WHERE case_id = $1")) {
          const id = params[0] as string;
          const existed = this.tombstones.delete(id);
          return { rows: existed ? [{ case_id: id } as unknown as R] : [], rowCount: existed ? 1 : 0 };
        }
        if (trimmed.startsWith("SELECT COUNT(*)::int AS count FROM provenance WHERE case_id = $1")) {
          const caseId = params[0] as string;
          const count = [...this.provenance.values()].filter((row) => row.case_id === caseId).length;
          return { rows: [{ count } as unknown as R], rowCount: 1 };
        }
        if (trimmed.startsWith("SELECT 1 AS present FROM receipts WHERE case_id = $1")) {
          const caseId = params[0] as string;
          const found = this.receipts.has(caseId);
          return { rows: found ? [{ present: 1 } as unknown as R] : [], rowCount: found ? 1 : 0 };
        }
        if (trimmed.startsWith("INSERT INTO provenance")) {
          const [caseId, json] = params as [string, string];
          const id = this.provenance.size + 1;
          this.provenance.set(id, { case_id: caseId, record_json: json });
          return { rows: [], rowCount: 1 };
        }
        if (trimmed.startsWith("DELETE FROM ") && trimmed.includes("WHERE case_id = $1")) {
          const caseId = params[0] as string;
          for (const [key, row] of [...this.prescriptions.entries()]) if (row.case_id === caseId) this.prescriptions.delete(key);
          for (const [key, row] of [...this.auditEvents.entries()]) if (row.case_id === caseId) this.auditEvents.delete(key);
          for (const [key, row] of [...this.provenance.entries()]) if (row.case_id === caseId) this.provenance.delete(key);
          for (const [key, row] of [...this.consents.entries()]) if (row.case_id === caseId) this.consents.delete(key);
          this.receipts.delete(caseId);
          return { rows: [], rowCount: 1 };
        }

        // Cases DELETE
        if (trimmed.startsWith("DELETE FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = this.cases.get(id);
          if (found && (!this.currentTenant || found.organization_id === this.currentTenant)) {
            this.cases.delete(id);
            return { rows: [{ id } as unknown as R], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }

        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
  }

  async query<R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<PostgresQueryResult<R>> {
    const client = await this.connect();
    try {
      return await client.query<R>(sql, params);
    } finally {
      client.release();
    }
  }
}

describe("PostgresRlsCaseStore", () => {
  it("enforces tenant context on case insertion and retrieval", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);

    // Fail insertion without organizationId
    await expect(store.upsert(syntheticCase, undefined)).rejects.toThrowError(ApiError);

    // Successful insertion with tenant
    const res = await store.upsert(syntheticCase, "org-alpha");
    expect(res.created).toBe(true);

    // Query with matching tenant succeeds
    const loaded = await store.get(syntheticCase.id, "org-alpha");
    expect(loaded?.id).toBe(syntheticCase.id);

    // Query with different tenant returns undefined (RLS isolation)
    const hidden = await store.get(syntheticCase.id, "org-beta");
    expect(hidden).toBeUndefined();
  });

  it("appends audit events and prescriptions with tenant validation", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha");

    const audit = makeAudit(syntheticCase.id);
    const prescription = makePrescription();

    await store.approve(syntheticCase.id, prescription, audit);
    const updated = await store.get(syntheticCase.id, "org-alpha");
    expect(updated?.clinicianStatus).toBe("approved");
    expect(updated?.prescriptions).toHaveLength(1);
    expect(updated?.auditEvents).toHaveLength(1);
    expect(await store.receiptFor(syntheticCase.id)).toBeUndefined();
  });

  it("persists the approval receipt and returns it for the owning tenant", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha");

    const audit = makeAudit(syntheticCase.id);
    const prescription = makePrescription();
    const receipt = receiptForApproval(syntheticCase.id, prescription, audit.id);
    await store.approve(syntheticCase.id, prescription, audit, receipt);

    expect(await store.receiptFor(syntheticCase.id)).toEqual(receipt);
  });

  it("refuses a receipt that does not verify and stores no approval", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha");

    const audit = makeAudit(syntheticCase.id);
    const prescription = makePrescription();
    const valid = receiptForApproval(syntheticCase.id, prescription, audit.id);
    const flipped = valid.signature.startsWith("00") ? "01" : "00";
    const tampered = { ...valid, signature: `${flipped}${valid.signature.slice(2)}` };

    await expect(store.approve(syntheticCase.id, prescription, audit, tampered)).rejects.toMatchObject({
      code: "conflict",
      fields: ["receipt"],
    });
    const updated = await store.get(syntheticCase.id, "org-alpha");
    expect(updated?.clinicianStatus).toBe("needs_review");
    expect(updated?.prescriptions).toEqual([]);
    expect(await store.receiptFor(syntheticCase.id)).toBeUndefined();
  });

  it("tombstones a case (X13): shreds every child row, retires the id, and re-tombstones idempotently", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha");
    const prescription = makePrescription();
    const audit = makeAudit(syntheticCase.id);
    const receipt = receiptForApproval(syntheticCase.id, prescription, audit.id);
    await store.approve(syntheticCase.id, prescription, audit, receipt);
    await store.appendProvenance(syntheticCase.id, {
      provider: "demo-fixture",
      model: "SYNTHETIC-MARKER",
      language: "en",
      consentId: createUuidV4(),
      timestamp: at(7),
      retentionNote: "Synthetic demo data, not retained.",
    });

    const deletedAtISO = "2026-12-12T02:00:00.000Z";
    const result = await store.tombstoneCase?.(syntheticCase.id, {
      deletedAtISO,
      deletionId: "11111111-1111-4111-8111-111111111111",
      actorRef: "digest:sha256:synthetic",
    });
    expect(result?.alreadyTombstoned).toBe(false);
    expect(result?.shredded).toMatchObject({
      prescriptions: 1,
      auditEvents: 1,
      provenanceEntries: 1,
      receiptPresent: true,
    });
    expect(result?.stub).toEqual({
      caseId: syntheticCase.id,
      organizationId: "org-alpha",
      deletedAtISO,
      deletionId: "11111111-1111-4111-8111-111111111111",
      audit: [
        {
          action: "case_deleted",
          atISO: deletedAtISO,
          deletionId: "11111111-1111-4111-8111-111111111111",
          actorRef: "digest:sha256:synthetic",
        },
      ],
    });
    expect(JSON.stringify(result?.stub)).not.toContain("SYNTHETIC-MARKER");

    // Every read surface treats the case as absent; the stub still routes by tenant.
    expect(await store.get(syntheticCase.id, "org-alpha")).toBeUndefined();
    expect(await store.list({ limit: 20, organizationId: "org-alpha" })).toEqual({ items: [] });
    expect(await store.receiptFor(syntheticCase.id)).toBeUndefined();
    expect(await store.organizationFor(syntheticCase.id)).toBe("org-alpha");
    expect(await store.organizationIds?.()).toEqual(["org-alpha"]);
    await expect(store.upsert(syntheticCase, "org-alpha")).rejects.toMatchObject({ code: "conflict" });
    await expect(store.appendProvenance(syntheticCase.id, {
      provider: "demo-fixture",
      model: "fixture",
      language: "en",
      consentId: createUuidV4(),
      timestamp: at(8),
      retentionNote: "Synthetic demo data, not retained.",
    })).rejects.toMatchObject({ code: "not_found" });

    // Idempotent re-tombstone and unknown ids.
    const again = await store.tombstoneCase?.(syntheticCase.id, { deletedAtISO: "2026-12-12T03:00:00.000Z" });
    expect(again?.alreadyTombstoned).toBe(true);
    expect(again?.stub).toEqual(result?.stub);
    expect((await store.tombstoneFor?.(syntheticCase.id))?.audit).toHaveLength(1);
    await expect(
      store.tombstoneCase?.(createCaseId(), { deletedAtISO }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("asserts the unified app.tenant_id GUC on every tenant transaction (X14)", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha");
    await store.get(syntheticCase.id, "org-alpha");
    await expect(store.probeWritable()).resolves.toBe(true);

    expect(pool.queries.some((q) => q.startsWith("SELECT set_config('app.tenant_id'"))).toBe(true);
    expect(pool.queries.join("\n")).not.toContain("app.current_tenant_id");
    expect(pool.queries.join("\n")).not.toContain("SET LOCAL app.");
  });

  it("resolves the owning tenant for unscoped get/subject discovery (X14)", async () => {
    const syntheticCase = makeCase();
    const pool = new MockPostgresPool();
    const store = new PostgresRlsCaseStore(pool);
    await store.upsert(syntheticCase, "org-alpha", "synthetic-subject");

    // Unscoped get resolves via organizationFor, then reads tenant-scoped.
    expect((await store.get(syntheticCase.id))?.id).toBe(syntheticCase.id);
    expect(await store.organizationFor(syntheticCase.id)).toBe("org-alpha");
    expect(await store.subjectFor(syntheticCase.id)).toBe("synthetic-subject");
    expect(await store.organizationIds?.()).toEqual(["org-alpha"]);
    expect(await store.organizationFor(createCaseId())).toBeUndefined();
    expect(await store.get(createCaseId())).toBeUndefined();
  });
});

describe("Postgres case schema (X14)", () => {
  const file = readFileSync(new URL("../src/store/postgres-schema.sql", import.meta.url), "utf8");
  const ddl = file.slice(file.indexOf("CREATE TABLE IF NOT EXISTS cases")).trim();
  const TABLES = ["cases", "prescriptions", "audit_events", "provenance", "consents", "receipts", "case_tombstones"] as const;

  it("keeps postgres-schema.sql and POSTGRES_RLS_SCHEMA identical (parity)", () => {
    expect(POSTGRES_RLS_SCHEMA).toBe(ddl);
  });

  it("ships ENABLE + FORCE RLS with a tenant-isolation policy per table, keyed on app.tenant_id only", () => {
    for (const table of TABLES) {
      expect(ddl).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(ddl).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      expect(ddl).toContain(`DROP POLICY IF EXISTS ${table}_tenant_isolation ON ${table};`);
      expect(ddl).toContain(`CREATE POLICY ${table}_tenant_isolation ON ${table}`);
    }
    // USING + WITH CHECK per policy, all on the unified GUC; the old name is gone from the DDL.
    expect(ddl.match(/current_setting\('app\.tenant_id', true\)/g)).toHaveLength(TABLES.length * 2);
    expect(ddl).not.toContain("app.current_tenant_id");
    // Child tables (no organization_id column) join through cases.
    for (const table of ["prescriptions", "audit_events", "provenance", "consents", "receipts"] as const) {
      expect(ddl).toContain(
        `EXISTS (SELECT 1 FROM cases c WHERE c.id = ${table}.case_id AND c.organization_id = current_setting('app.tenant_id', true))`,
      );
    }
  });

  it("ships the SECURITY DEFINER tenant-discovery functions with PUBLIC revoked", () => {
    for (const fn of ["sancho_case_organization", "sancho_case_subject", "sancho_case_tombstone", "sancho_case_organizations"] as const) {
      expect(ddl).toContain(`CREATE OR REPLACE FUNCTION ${fn}(`);
      expect(ddl).toContain("SECURITY DEFINER");
      expect(ddl).toContain(`REVOKE EXECUTE ON FUNCTION ${fn}(`);
    }
    expect(ddl).toContain("GRANT EXECUTE ON FUNCTION sancho_case_organization(uuid) TO sancho_app;");
    // Discovery never returns case payloads: the lookup-function section has no record_json.
    const lookups = ddl.slice(ddl.indexOf("CREATE OR REPLACE FUNCTION sancho_case_organization"));
    expect(lookups).not.toContain("record_json");
  });

  it("applyPostgresRlsSchema sends the embedded DDL through pool.query once", async () => {
    const seen: string[] = [];
    const pool: PostgresPool = {
      connect: async () => {
        throw new Error("unused");
      },
      query: async (sql: string) => {
        seen.push(sql);
        return { rows: [], rowCount: 0 };
      },
    };
    await applyPostgresRlsSchema(pool);
    expect(seen).toEqual([POSTGRES_RLS_SCHEMA]);
  });
});
