import { createAuditId, createCaseId, createUuidV4, type AuditEvent, type CaseRecord, type Prescription } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueApprovalReceipt } from "../src/governance/receipt-issuance.js";
import { createPgPool, type PgPoolHandle } from "../src/store/pg-pool-factory.js";
import { PostgresRlsCaseStore, applyPostgresRlsSchema } from "../src/store/postgres-rls-store.js";

/**
 * Live-Postgres integration suite for the case store (X14).
 *
 * Runs ONLY when BOTH env vars are set; otherwise every test skips
 * (`describe.skipIf`) and the default suite stays green:
 * - `SANCHO_CASE_TEST_PG_URL`: OWNER connection (superuser or BYPASSRLS role
 *   that owns the disposable test database) used to apply the schema and for
 *   cleanup/`pg_class` checks. The SECURITY DEFINER lookup functions rely on
 *   this owner bypassing RLS, exactly like the sovereign init scripts.
 * - `SANCHO_CASE_TEST_APP_PG_URL`: the RESTRICTED app connection
 *   (NOSUPERUSER NOBYPASSRLS, DML grants only — mirror
 *   `docker/postgres-init/10-app-role.sql`, including the EXECUTE grants on
 *   the `sancho_case_*` functions) used for every store assertion. FORCE RLS
 *   binds this role; a superuser/BYPASSRLS connection would silently bypass
 *   the policies and make the isolation assertions meaningless.
 * Both database names must contain "test" (refused otherwise).
 */
const OWNER_URL = process.env.SANCHO_CASE_TEST_PG_URL;
const APP_URL = process.env.SANCHO_CASE_TEST_APP_PG_URL;

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();
const RECEIPT_KEYS = generateSigningKeyPair();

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

function uniqueOrg(prefix: string): string {
  return `itest-${prefix}-${createUuidV4().slice(0, 8)}`;
}

describe.skipIf(!(OWNER_URL && APP_URL))("PostgresRlsCaseStore (live PG, X14)", () => {
  let ownerPool: PgPoolHandle;
  let appPool: PgPoolHandle;
  let store: PostgresRlsCaseStore;

  beforeAll(async () => {
    for (const url of [OWNER_URL as string, APP_URL as string]) {
      const dbName = new URL(url).pathname.slice(1);
      if (!dbName.includes("test")) {
        throw new Error("SANCHO_CASE_TEST_PG_URL / SANCHO_CASE_TEST_APP_PG_URL must name disposable test databases (refusing to run against a non-test database)");
      }
    }
    ownerPool = await createPgPool(OWNER_URL as string);
    // Idempotent: the second apply proves re-application (existing volumes) is safe.
    await applyPostgresRlsSchema(ownerPool);
    await applyPostgresRlsSchema(ownerPool);
    appPool = await createPgPool(APP_URL as string);
    store = new PostgresRlsCaseStore(appPool);
  });

  afterAll(async () => {
    await ownerPool?.query("TRUNCATE case_tombstones, cases CASCADE").catch(() => undefined);
    await ownerPool?.end().catch(() => undefined);
    await appPool?.end().catch(() => undefined);
  });

  it("applies FORCE RLS to every case table", async () => {
    const res = await ownerPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('cases','prescriptions','audit_events','provenance','consents','receipts','case_tombstones')",
    );
    expect(res.rows).toHaveLength(7);
    for (const row of res.rows) {
      expect(row).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  it("isolates tenants under FORCE RLS through the store (restricted role)", async () => {
    const orgA = uniqueOrg("case-a");
    const orgB = uniqueOrg("case-b");
    const syntheticCase = makeCase();
    const subjectId = "synthetic-subject";

    await expect(store.upsert(syntheticCase, undefined)).rejects.toThrow();
    await expect(store.upsert(syntheticCase, orgA, subjectId)).resolves.toMatchObject({ created: true });

    // Tenant-scoped, unscoped (discovery-resolved), and cross-tenant reads.
    expect((await store.get(syntheticCase.id, orgA))?.id).toBe(syntheticCase.id);
    expect((await store.get(syntheticCase.id))?.id).toBe(syntheticCase.id);
    expect(await store.get(syntheticCase.id, orgB)).toBeUndefined();
    expect(await store.organizationFor(syntheticCase.id)).toBe(orgA);
    expect(await store.subjectFor(syntheticCase.id)).toBe(subjectId);
    expect(await store.organizationIds()).toContain(orgA);
    expect((await store.list({ limit: 20, organizationId: orgA })).items.map((c) => c.id)).toContain(syntheticCase.id);
    expect(await store.list({ limit: 20, organizationId: orgB })).toEqual({ items: [] });

    // Approval path: discovery + child writes under per-table policies.
    const prescription = makePrescription();
    const audit = makeAudit(syntheticCase.id);
    const receipt = issueApprovalReceipt({ receiptId: createUuidV4(), caseId: syntheticCase.id, prescription, keys: RECEIPT_KEYS });
    await store.approve(syntheticCase.id, prescription, audit, receipt);
    expect((await store.get(syntheticCase.id, orgA))?.clinicianStatus).toBe("approved");
    expect(await store.receiptFor(syntheticCase.id)).toEqual(receipt);

    await store.appendProvenance(syntheticCase.id, {
      provider: "demo-fixture",
      model: "SYNTHETIC-MARKER",
      language: "en",
      consentId: createUuidV4(),
      timestamp: at(7),
      retentionNote: "Synthetic demo data, not retained.",
    });
    expect(await store.provenanceFor(syntheticCase.id)).toHaveLength(1);

    expect(await store.probeWritable()).toBe(true);
  });

  it("raw restricted-role SQL sees no rows without the app.tenant_id GUC", async () => {
    const orgA = uniqueOrg("raw-a");
    const orgB = uniqueOrg("raw-b");
    const syntheticCase = makeCase();
    await store.upsert(syntheticCase, orgA);

    const noGuc = await appPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM cases WHERE organization_id = $1",
      [orgA],
    );
    expect(noGuc.rows[0]?.n).toBe(0);

    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgB]);
      const otherTenant = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM cases WHERE organization_id = $1",
        [orgA],
      );
      expect(otherTenant.rows[0]?.n).toBe(0);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      const ownTenant = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM cases WHERE organization_id = $1",
        [orgA],
      );
      expect(ownTenant.rows[0]?.n).toBe(1);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });

  it("tombstones under FORCE RLS and retires the id in every tenant (X13+X14)", async () => {
    const orgA = uniqueOrg("tomb-a");
    const orgB = uniqueOrg("tomb-b");
    const syntheticCase = makeCase();
    await store.upsert(syntheticCase, orgA);
    await store.approve(syntheticCase.id, makePrescription(), makeAudit(syntheticCase.id));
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
    expect(result?.shredded).toMatchObject({ prescriptions: 1, auditEvents: 1, provenanceEntries: 1 });

    expect(await store.get(syntheticCase.id, orgA)).toBeUndefined();
    expect(await store.organizationFor(syntheticCase.id)).toBe(orgA);
    expect(await store.organizationIds()).toContain(orgA);
    // Retired forever — including for a different tenant (definer tombstone check).
    await expect(store.upsert(syntheticCase, orgB)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.upsert(syntheticCase, orgA)).rejects.toMatchObject({ code: "conflict" });

    const again = await store.tombstoneCase?.(syntheticCase.id, { deletedAtISO: "2026-12-12T03:00:00.000Z" });
    expect(again?.alreadyTombstoned).toBe(true);
    expect((await store.tombstoneFor(syntheticCase.id))?.audit).toHaveLength(1);
  });
});
