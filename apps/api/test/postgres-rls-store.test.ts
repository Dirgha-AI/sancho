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
import { PostgresRlsCaseStore, type PostgresClient, type PostgresPool, type PostgresQueryResult } from "../src/store/postgres-rls-store.js";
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
  readonly cases = new Map<string, { record_json: string; organization_id: string; clinician_status: string; created_at: string }>();
  readonly prescriptions = new Map<string, { case_id: string; id: string; record_json: string }>();
  readonly auditEvents = new Map<string, { case_id: string; id: string; record_json: string }>();
  readonly provenance = new Map<number, { case_id: string; record_json: string }>();
  readonly consents = new Map<string, { case_id: string; id: string; kind: string; granted: boolean; record_json: string }>();
  readonly receipts = new Map<string, { case_id: string; record_json: string }>();

  async connect(): Promise<PostgresClient> {
    const pool = this;
    return {
      async query<R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<PostgresQueryResult<R>> {
        const trimmed = sql.trim();
        if (trimmed === "BEGIN" || trimmed === "COMMIT" || trimmed === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }
        if (trimmed.startsWith("SET LOCAL app.current_tenant_id")) {
          pool.currentTenant = (params[0] as string) || "";
          return { rows: [], rowCount: 0 };
        }

        // Cases SELECT by ID
        if (trimmed.startsWith("SELECT record_json, organization_id FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = pool.cases.get(id);
          if (!found) return { rows: [], rowCount: 0 };
          if (pool.currentTenant && found.organization_id !== pool.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        // Cases SELECT by organization_id
        if (trimmed.startsWith("SELECT organization_id FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = pool.cases.get(id);
          return found ? { rows: [{ organization_id: found.organization_id } as unknown as R], rowCount: 1 } : { rows: [], rowCount: 0 };
        }

        // Cases SELECT for UPDATE
        if (trimmed.includes("FROM cases WHERE id = $1 FOR UPDATE")) {
          const id = params[0] as string;
          const found = pool.cases.get(id);
          if (!found) return { rows: [], rowCount: 0 };
          if (pool.currentTenant && found.organization_id !== pool.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        // Cases INSERT
        if (trimmed.startsWith("INSERT INTO cases")) {
          const [id, org, json, created, status] = params as [string, string, string, string, string];
          pool.cases.set(id, { organization_id: org, record_json: json, created_at: created, clinician_status: status });
          return { rows: [], rowCount: 1 };
        }

        // Cases UPDATE
        if (trimmed.startsWith("UPDATE cases SET")) {
          const json = params[0] as string;
          const id = params[params.length - 1] as string;
          const existing = pool.cases.get(id);
          if (existing) {
            pool.cases.set(id, { ...existing, record_json: json });
          }
          return { rows: [], rowCount: existing ? 1 : 0 };
        }

        // Prescriptions INSERT
        if (trimmed.startsWith("INSERT INTO prescriptions")) {
          const [caseId, rxId, json] = params as [string, string, string];
          pool.prescriptions.set(`${caseId}:${rxId}`, { case_id: caseId, id: rxId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Audit Events INSERT
        if (trimmed.startsWith("INSERT INTO audit_events")) {
          const [caseId, evId, json] = params as [string, string, string];
          pool.auditEvents.set(`${caseId}:${evId}`, { case_id: caseId, id: evId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Receipts INSERT (upsert)
        if (trimmed.startsWith("INSERT INTO receipts")) {
          const [caseId, json] = params as [string, string];
          pool.receipts.set(caseId, { case_id: caseId, record_json: json });
          return { rows: [], rowCount: 1 };
        }

        // Receipts SELECT by case
        if (trimmed.startsWith("SELECT record_json FROM receipts WHERE case_id = $1")) {
          const caseId = params[0] as string;
          const found = pool.receipts.get(caseId);
          if (!found) return { rows: [], rowCount: 0 };
          const owner = pool.cases.get(caseId);
          if (pool.currentTenant && owner && owner.organization_id !== pool.currentTenant) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [found as unknown as R], rowCount: 1 };
        }

        // Cases DELETE
        if (trimmed.startsWith("DELETE FROM cases WHERE id = $1")) {
          const id = params[0] as string;
          const found = pool.cases.get(id);
          if (found && (!pool.currentTenant || found.organization_id === pool.currentTenant)) {
            pool.cases.delete(id);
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
});
