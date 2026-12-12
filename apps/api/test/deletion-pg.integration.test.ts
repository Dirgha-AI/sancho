import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryCaseStore } from "../src/store/case-store.js";
import {
  deletionCertificateDigest,
  issueDeletionCertificate,
  type DeletionCertificateCounts,
  type SignedDeletionCertificate,
} from "../src/store/deletion-certificate.js";
import { purgeDeletionRequest } from "../src/store/deletion-purge-worker.js";
import { applyTombstonesOnRestore } from "../src/store/deletion-replay.js";
import { deletionCaseIdDigest, pseudonymisedSubjectRef } from "../src/store/deletion-store.js";
import { createPgPool, type PgPoolHandle } from "../src/store/pg-pool-factory.js";
import {
  PostgresDeletionRequestStore,
  applyDeletionRequestsPostgresSchema,
} from "../src/store/postgres-deletion-request-store.js";

/**
 * Live-Postgres integration suite for the deletion register (E5-T4 PR6a).
 *
 * Runs ONLY when `SANCHODELETION_TEST_PG_URL` is set; otherwise every test
 * skips (`describe.skipIf`) and the default targeted suite stays green with
 * the skip counted. The URL must name a disposable database whose name
 * contains "test" — the suite refuses anything else. It needs the `pg`
 * driver installed in apps/api; without it, pool creation fails loudly
 * (PgDriverMissingError) rather than skipping.
 *
 * FORCE-RLS caveat: row-level security (even FORCE) never binds a SUPERUSER
 * or a BYPASSRLS role. The isolation assertions below are meaningful only
 * when the URL's role is NOSUPERUSER NOBYPASSRLS (the schema-owning
 * non-superuser role is bound via FORCE; a superuser silently bypasses
 * everything and these tests would fail for that reason alone). Owner setup
 * commands are in /root/E5-deletion-pr6-2026-12-13.md.
 */
const PG_URL = process.env.SANCHODELETION_TEST_PG_URL;

const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const T3 = "2026-12-12T03:00:00.000Z";
const AT = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-CLINICAL-MARKER";
const SUBJECT_REF = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const VERIFIED_BY = pseudonymisedSubjectRef("synthetic-verifier-id");
const MANIFEST = "b".repeat(64);
const PINNED_KEYS = generateSigningKeyPair();
const OTHER_KEYS = generateSigningKeyPair();

const ZERO_COUNTS: DeletionCertificateCounts = {
  facts: 0,
  answers: 0,
  ocrCandidates: 0,
  prescriptions: 0,
  consents: 0,
  auditEvents: 0,
  provenanceEntries: 0,
  mediaBlobs: 0,
  receiptPresent: false,
};

function uniqueOrg(prefix: string): string {
  return `itest-${prefix}-${createUuidV4().slice(0, 8)}`;
}

describe.skipIf(!PG_URL)("PostgresDeletionRequestStore (live PG)", () => {
  let pool: PgPoolHandle;
  let pool2: PgPoolHandle;
  let store: PostgresDeletionRequestStore;
  let store2: PostgresDeletionRequestStore;

  beforeAll(async () => {
    const url = PG_URL as string;
    const dbName = new URL(url).pathname.slice(1);
    if (!dbName.includes("test")) {
      throw new Error(
        "SANCHODELETION_TEST_PG_URL must name a disposable test database (refusing to run against a non-test database)",
      );
    }
    pool = await createPgPool(url);
    pool2 = await createPgPool(url);
    await applyDeletionRequestsPostgresSchema(pool);
    store = new PostgresDeletionRequestStore(pool);
    store2 = new PostgresDeletionRequestStore(pool2);
  });

  afterAll(async () => {
    // Disposable-DB tidiness only; the append-only triggers block DELETE, so
    // TRUNCATE (owner privilege, no DELETE trigger fires) is the cleanup path.
    await pool?.query("TRUNCATE deletion_certificates, deletion_requests").catch(() => undefined);
    await pool?.end().catch(() => undefined);
    await pool2?.end().catch(() => undefined);
  });

  async function createVerified(
    target: PostgresDeletionRequestStore,
    organizationId: string,
    caseId: string,
  ): Promise<string> {
    const { record } = await target.createIdempotent({
      organizationId,
      caseId,
      subjectRef: SUBJECT_REF,
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });
    const verified = await target.verifyCas(organizationId, record.id, {
      verifiedByRef: VERIFIED_BY,
      atISO: T1,
      expectedStates: ["requested"],
    });
    expect(verified).toMatchObject({ applied: true });
    return record.id;
  }

  function issueCert(
    deletionId: string,
    organizationId: string,
    caseId: string,
    facts: number,
    keys: typeof PINNED_KEYS,
  ): SignedDeletionCertificate {
    return issueDeletionCertificate(
      {
        requestId: deletionId,
        caseRefHash: deletionCaseIdDigest(organizationId, caseId),
        orgId: organizationId,
        purgedAt: T3,
        tombstoneDigest: MANIFEST,
        counts: { ...ZERO_COUNTS, facts },
      },
      keys,
      "live-test",
    );
  }

  it("applies the migration idempotently (twice) with FORCE RLS enabled", async () => {
    await applyDeletionRequestsPostgresSchema(pool);
    await applyDeletionRequestsPostgresSchema(pool2);

    const res = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'deletion_requests'",
    );
    expect(res.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    // Still fully usable after the double apply.
    const organizationId = uniqueOrg("mig");
    const deletionId = await createVerified(store, organizationId, createCaseId());
    expect(await store.get(organizationId, deletionId)).toMatchObject({ state: "verified" });
  });

  it("two workers claim the same due row, then beginPurgingCas lets exactly one win", async () => {
    const organizationId = uniqueOrg("race");
    const deletionId = await createVerified(store, organizationId, createCaseId());

    // Claims are snapshots (locks release at COMMIT): both workers see the row.
    const claimA = await store.claimDueForPurge([organizationId]);
    const claimB = await store2.claimDueForPurge([organizationId]);
    expect(claimA.map((r) => r.id)).toContain(deletionId);
    expect(claimB.map((r) => r.id)).toContain(deletionId);

    const outcomes = await Promise.all([
      store.beginPurgingCas(organizationId, deletionId, { atISO: T2, expectedStates: ["verified"] }),
      store2.beginPurgingCas(organizationId, deletionId, { atISO: T2, expectedStates: ["verified"] }),
    ]);
    const applied = outcomes.filter((o) => o.applied);
    const conflicts = outcomes.filter((o) => !o.applied);
    expect(applied).toHaveLength(1);
    expect(conflicts).toEqual([{ applied: false, reason: "conflict", currentState: "purging" }]);
  });

  it("completePurgeCas race leaves exactly one certificate row (loser's insert rolled back)", async () => {
    const organizationId = uniqueOrg("cert-race");
    const caseId = createCaseId();
    const deletionId = await createVerified(store, organizationId, caseId);
    const begun = await store.beginPurgingCas(organizationId, deletionId, {
      atISO: T2,
      expectedStates: ["verified"],
    });
    expect(begun).toMatchObject({ applied: true });

    const certA = issueCert(deletionId, organizationId, caseId, 1, PINNED_KEYS);
    const certB = issueCert(deletionId, organizationId, caseId, 2, OTHER_KEYS);
    const outcomes = await Promise.all([
      store.completePurgeCas(organizationId, deletionId, {
        atISO: T3,
        certificate: certA,
        manifestDigest: MANIFEST,
        expectedStates: ["purging"],
      }),
      store2.completePurgeCas(organizationId, deletionId, {
        atISO: T3,
        certificate: certB,
        manifestDigest: MANIFEST,
        expectedStates: ["purging"],
      }),
    ]);

    const winnerIndex = outcomes.findIndex((o) => o.applied);
    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    expect(outcomes.filter((o) => o.applied)).toHaveLength(1);
    expect(outcomes[1 - winnerIndex]).toEqual({
      applied: false,
      reason: "conflict",
      currentState: "purged",
    });

    const winnerCert = winnerIndex === 0 ? certA : certB;
    const stored = await store.listCertificates(organizationId);
    expect(stored).toHaveLength(1);
    expect(deletionCertificateDigest(stored[0] as SignedDeletionCertificate)).toBe(
      deletionCertificateDigest(winnerCert),
    );
    const record = await store.get(organizationId, deletionId);
    expect(record).toMatchObject({
      state: "purged",
      certificateDigest: deletionCertificateDigest(winnerCert),
    });
  });

  it("isolates tenants under FORCE RLS (non-superuser role required — see header caveat)", async () => {
    const orgA = uniqueOrg("iso-a");
    const orgB = uniqueOrg("iso-b");
    const caseId = createCaseId();
    const deletionId = await createVerified(store, orgA, caseId);
    await store.beginPurgingCas(orgA, deletionId, { atISO: T2, expectedStates: ["verified"] });
    const completed = await store.completePurgeCas(orgA, deletionId, {
      atISO: T3,
      certificate: issueCert(deletionId, orgA, caseId, 0, PINNED_KEYS),
      manifestDigest: MANIFEST,
      expectedStates: ["purging"],
    });
    expect(completed).toMatchObject({ applied: true });

    // Org B sees nothing of org A, and CAS against A's id is a bare not_found.
    await expect(store2.get(orgB, deletionId)).resolves.toBeUndefined();
    await expect(store2.getForCase(orgB, caseId)).resolves.toBeUndefined();
    await expect(store2.listForTenant(orgB)).resolves.toEqual([]);
    await expect(store2.getCertificate(orgB, deletionId)).resolves.toBeUndefined();
    await expect(store2.listCertificates(orgB)).resolves.toEqual([]);
    await expect(
      store2.verifyCas(orgB, deletionId, { verifiedByRef: VERIFIED_BY, atISO: T3, expectedStates: ["requested"] }),
    ).resolves.toEqual({ applied: false, reason: "not_found" });
    const claimB = await store2.claimDueForPurge([orgB]);
    expect(claimB.map((r) => r.id)).not.toContain(deletionId);

    // The (org, case) unique is per-tenant: org B may register the same case id.
    const sameCaseOtherOrg = await store2.createIdempotent({
      organizationId: orgB,
      caseId,
      subjectRef: SUBJECT_REF,
      reasonCode: "duplicate_record",
      requestedAtISO: T0,
    });
    expect(sameCaseOtherOrg.created).toBe(true);
    expect(sameCaseOtherOrg.record.id).not.toBe(deletionId);

    // Raw query with no tenant GUC in this session sees nothing under FORCE
    // RLS — meaningful only for a NOSUPERUSER NOBYPASSRLS role (see header).
    const raw = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deletion_requests WHERE organization_id = $1",
      [orgA],
    );
    expect(raw.rows[0]?.n).toBe(0);
  });

  it("replays PG-stored certificates after a restore (fresh store instance + fresh case store)", async () => {
    const organizationId = uniqueOrg("replay");
    const consentId = createConsentId();
    const record: CaseRecord = {
      id: createCaseId(),
      createdAtISO: AT,
      languagesSpoken: ["en"],
      scriptsObserved: ["Latn"],
      capabilityAtCapture: "full_voice",
      facts: [
        {
          id: createUuidV4(),
          key: "synthetic_symptom",
          value: MARKER,
          source: "clinician",
          confirmed: false,
          language: "en",
          reviewStatus: "drafted",
        },
      ],
      consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "en" }],
      answers: [],
      transcriptOriginal: MARKER,
      transcriptEnglish: MARKER,
      translationStatus: "complete",
      ocrCandidates: [],
      redFlagState: "not_screened",
      redFlagEvidence: [],
      clinicianStatus: "needs_review",
      prescriptions: [],
      provenance: [],
      auditEvents: [],
    };
    const liveCaseStore = new MemoryCaseStore();
    await liveCaseStore.upsert(record, organizationId);
    const deletionId = await createVerified(store, organizationId, record.id);
    const outcome = await purgeDeletionRequest(
      {
        caseStore: liveCaseStore,
        deletionStore: store,
        certificateSigner: { keys: PINNED_KEYS, keyLabel: "live-test" },
      },
      { organizationId, deletionId, atISO: T2 },
    );
    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged" || outcome.certificate === undefined) {
      throw new Error("purge did not issue a certificate");
    }

    // "Restart": a brand-new store instance over the second pool reads the
    // certificate back from Postgres (JSONB round-trip + binding re-verify).
    const certificates = await store2.listCertificates(organizationId);
    expect(certificates).toEqual([outcome.certificate]);

    // "Restore": a pre-purge backup case store is tombstone-replayed from
    // the PG-stored certificates before serving reads.
    const restoredCaseStore = new MemoryCaseStore();
    await restoredCaseStore.upsert(record, organizationId);
    const summary = await applyTombstonesOnRestore(restoredCaseStore, certificates, {
      trustedPublicKeys: [outcome.certificate.publicKey],
    });
    expect(summary.replayedCount).toBe(1);
    const stub = await restoredCaseStore.tombstoneFor(record.id);
    expect(stub?.deletionId).toBe(deletionId);
    expect(JSON.stringify(stub)).not.toContain(MARKER);
  });
});
