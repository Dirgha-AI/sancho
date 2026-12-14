import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  type AuditEvent,
  type CaseRecord,
  type Prescription,
  type TenantRole,
} from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp, platformAuditEventsFor } from "../src/app.js";
import { issueApprovalReceipt } from "../src/governance/receipt-issuance.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { verifyDeletionCertificate } from "../src/store/deletion-certificate.js";
import { applyTombstonesOnRestore } from "../src/store/deletion-replay.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";
import { purgeDeletionRequest } from "../src/store/deletion-purge-worker.js";
import { createDeletionWorkerScheduler } from "../src/store/deletion-worker-scheduler.js";

// Every value is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TENANT_A = "org-a";
const TENANT_B = "org-b";
const DEMO_ORG = "demo-synthetic-tenant";
const SUBJECT = "synthetic-subject";
const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const AT = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-CLINICAL-MARKER";
const subjectRef = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const verifiedByRef = pseudonymisedSubjectRef("synthetic-verifier-id");
const PINNED_KEYS = generateSigningKeyPair();
const PINNED_SIGNER = { keys: PINNED_KEYS, keyLabel: "receipt-signing-key" };

interface SeededCase {
  readonly record: CaseRecord;
  readonly consentId: string;
  readonly prescription: Prescription;
  readonly event: AuditEvent;
}

/** A rich synthetic case: clinical free text in facts, transcript, OCR, answer and prescription. */
async function seedRichCase(store: CaseStore, organizationId?: string, subjectId?: string): Promise<SeededCase> {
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
    answers: [
      { questionId: "synthetic-q", answer: "yes", audioBlobId: createUuidV4(), transcriptStatus: "done" },
    ],
    originalAudioBlobId: createUuidV4(),
    transcriptOriginal: MARKER,
    transcriptEnglish: MARKER,
    translationStatus: "complete",
    ocrCandidates: [
      { id: createUuidV4(), sourcePhotoBlobId: createUuidV4(), text: MARKER, originalLanguage: "en", confirmed: false },
    ],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
  await store.upsert(record, organizationId, subjectId);
  await store.appendProvenance(record.id, {
    provider: "demo-fixture",
    model: MARKER,
    language: "en",
    consentId,
    timestamp: AT,
    retentionNote: "Synthetic demo data, not retained.",
  });
  const prescription: Prescription = {
    id: createUuidV4(),
    clinicianId: "synthetic-clinician",
    approvedAtISO: AT,
    medicineName: "Synthetic Medicine",
    strength: "10 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "7 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 7 },
    patientLanguage: "en",
    instructionText: `Take one tablet. ${MARKER}`,
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
  };
  const event: AuditEvent = {
    id: createAuditId(),
    atISO: AT,
    actorType: "clinician",
    actorId: "synthetic-clinician",
    action: "approve_instruction",
    caseId: record.id,
    before: MARKER,
    after: MARKER,
  };
  const receipt = issueApprovalReceipt({
    receiptId: event.id,
    caseId: record.id,
    prescription,
    keys: generateSigningKeyPair(),
  });
  await store.approve(record.id, prescription, event, receipt);
  return { record, consentId, prescription, event };
}

async function verifiedEntry(
  deletionStore: DeletionRequestStore,
  organizationId: string,
  caseId: string,
): Promise<string> {
  const created = await deletionStore.create({
    organizationId,
    caseId,
    subjectRef,
    reasonCode: "subject_request",
    requestedAtISO: T0,
  });
  await deletionStore.verify(organizationId, created.id, { atISO: T1, verifiedByRef });
  return created.id;
}

function headers(organizationId: string, roles: readonly TenantRole[] = ["patient"]): HeadersInit {
  return { authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, roles })}` };
}

describe("SqliteCaseStore tombstone (X13)", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-sqlite-tombstone-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("shreds every cascade row, keeps one stub, retires the id and persists across reopen", async () => {
    const file = join(folder, "tombstone.db");
    const store = new SqliteCaseStore(file);
    const seeded = await seedRichCase(store, TENANT_A, SUBJECT);
    const deletionId = createUuidV4();

    const result = await store.tombstoneCase?.(seeded.record.id, {
      deletedAtISO: T2,
      deletionId,
      actorRef: verifiedByRef,
    });
    expect(result?.alreadyTombstoned).toBe(false);
    expect(result?.shredded).toEqual({
      facts: 1,
      answers: 1,
      ocrCandidates: 1,
      prescriptions: 1,
      consents: 1,
      auditEvents: 1,
      provenanceEntries: 1,
      mediaBlobs: 3,
      receiptPresent: true,
    });
    expect(result?.stub).toEqual({
      caseId: seeded.record.id,
      organizationId: TENANT_A,
      deletedAtISO: T2,
      deletionId,
      audit: [{ action: "case_deleted", atISO: T2, deletionId, actorRef: verifiedByRef }],
    });
    expect(JSON.stringify(result?.stub)).not.toContain(MARKER);
    expect(JSON.stringify(result?.stub)).not.toContain(seeded.consentId);
    expect(JSON.stringify(result?.stub)).not.toContain(seeded.prescription.id);

    // Every clinical read surface treats the case as absent.
    expect(await store.get(seeded.record.id)).toBeUndefined();
    expect(await store.list({ limit: 20, includeUnowned: true })).toEqual({ items: [] });
    await expect(store.provenanceFor(seeded.record.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await store.hasCloudConsent(seeded.consentId)).toBe(false);
    expect(await store.hasCloudConsent(seeded.consentId, TENANT_A)).toBe(false);
    expect(await store.receiptFor(seeded.record.id)).toBeUndefined();
    await expect(store.appendProvenance(seeded.record.id, {
      provider: "demo-fixture",
      model: "fixture",
      language: "en",
      consentId: seeded.consentId,
      timestamp: AT,
      retentionNote: "Synthetic demo data, not retained.",
    })).rejects.toMatchObject({ code: "not_found" });
    await expect(store.appendAudit(seeded.record.id, seeded.event)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.upsert(seeded.record, TENANT_A, SUBJECT)).rejects.toMatchObject({ code: "conflict" });

    // Routing surfaces keep working for the register; subject binding is shredded with the case.
    expect(await store.organizationFor(seeded.record.id)).toBe(TENANT_A);
    expect(await store.subjectFor(seeded.record.id)).toBeUndefined();
    expect(await store.organizationIds?.()).toEqual([TENANT_A]);
    expect(await store.tombstoneFor?.(seeded.record.id)).toEqual(result?.stub);

    // Idempotent re-tombstone; unknown ids refuse.
    const again = await store.tombstoneCase?.(seeded.record.id, {
      deletedAtISO: "2026-12-12T03:00:00.000Z",
      deletionId: createUuidV4(),
    });
    expect(again?.alreadyTombstoned).toBe(true);
    expect(again?.stub).toEqual(result?.stub);
    expect((await store.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
    await expect(store.tombstoneCase?.(createCaseId(), { deletedAtISO: T2 })).rejects.toMatchObject({
      code: "not_found",
    });

    store.close();
    const reopened = new SqliteCaseStore(file);
    expect(await reopened.get(seeded.record.id)).toBeUndefined();
    expect(await reopened.tombstoneFor?.(seeded.record.id)).toEqual(result?.stub);
    await expect(reopened.upsert(seeded.record, TENANT_A, SUBJECT)).rejects.toMatchObject({ code: "conflict" });
    await expect(reopened.provenanceFor(seeded.record.id)).rejects.toMatchObject({ code: "not_found" });
    reopened.close();
  });
});

describe("DELETE /v1/cases/:id through the deletion register (X13)", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-delete-register-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("purges on the live SQLite store and leaves a verifiable certificate in the register", async () => {
    const store = new SqliteCaseStore(join(folder, "live.db"));
    const seeded = await seedRichCase(store, TENANT_A, SUBJECT);
    const deletionStore = new JsonFileDeletionRequestStore(
      pathToFileURL(join(folder, "deletion-requests-http.json")),
    );
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, receiptSigningKeyPair: PINNED_KEYS },
      { store, deletionStore },
    );

    // Cross-tenant attempts refuse before any register entry exists.
    const foreign = await app.request(`/v1/cases/${seeded.record.id}`, {
      method: "DELETE",
      headers: headers(TENANT_B),
    });
    expect(foreign.status).toBe(403);
    expect(await deletionStore.listForTenant(TENANT_A)).toEqual([]);
    expect(await store.get(seeded.record.id)).toBeDefined();

    const response = await app.request(`/v1/cases/${seeded.record.id}`, {
      method: "DELETE",
      headers: headers(TENANT_A),
    });
    expect(response.status).toBe(204);
    expect((await app.request(`/v1/cases/${seeded.record.id}`, { headers: headers(TENANT_A) })).status).toBe(404);
    expect(await store.get(seeded.record.id)).toBeUndefined();

    const entry = await deletionStore.getForCase(TENANT_A, seeded.record.id);
    expect(entry?.state).toBe("purged");
    expect(entry?.organizationId).toBe(TENANT_A);
    if (entry === undefined) throw new Error("unreachable");
    const certificate = await deletionStore.getCertificate(TENANT_A, entry.id);
    if (certificate === undefined) throw new Error("no certificate stored for the purge");
    expect(verifyDeletionCertificate(certificate)).toBe(true);
    expect(verifyDeletionCertificate(certificate, [PINNED_KEYS.publicKeyPem])).toBe(true);
    expect(certificate.publicKey).toBe(PINNED_KEYS.publicKeyPem);
    expect(certificate.keyLabel).toBe("receipt-signing-key");
    expect(certificate.requestId).toBe(entry.id);
    expect(certificate.orgId).toBe(TENANT_A);
    expect(certificate.caseRefHash).toBe(deletionCaseIdDigest(TENANT_A, seeded.record.id));
    expect(certificate.purgedAt).toBe(entry.purgedAtISO);
    expect(certificate.counts).toEqual({
      facts: 1,
      answers: 1,
      ocrCandidates: 1,
      prescriptions: 1,
      consents: 1,
      auditEvents: 1,
      provenanceEntries: 1,
      mediaBlobs: 3,
      receiptPresent: true,
    });
    const certificateText = JSON.stringify(certificate);
    expect(certificateText).not.toContain(seeded.record.id);
    expect(certificateText).not.toContain(MARKER);
    expect(certificateText).not.toContain(seeded.consentId);

    const stub = await store.tombstoneFor?.(seeded.record.id);
    expect(stub?.organizationId).toBe(TENANT_A);
    expect(stub?.deletionId).toBe(entry.id);
    expect(stub?.deletedAtISO).toBe(entry.purgedAtISO);
    expect(stub?.audit).toEqual([
      {
        action: "case_deleted",
        atISO: entry.purgedAtISO,
        deletionId: entry.id,
        actorRef: pseudonymisedSubjectRef(SUBJECT),
      },
    ]);

    // A second delete of the retired case answers the same 404 as a gone case.
    const second = await app.request(`/v1/cases/${seeded.record.id}`, {
      method: "DELETE",
      headers: headers(TENANT_A),
    });
    expect(second.status).toBe(404);
    store.close();
  });

  it("refuses (409) while a legal hold pauses the deletion and leaves the case untouched", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, DEMO_ORG, seeded.record.id);
    await deletionStore.placeLegalHold(DEMO_ORG, deletionId, { atISO: T2, reasonCode: "litigation" });
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });

    const response = await app.request(`/v1/cases/${seeded.record.id}`, { method: "DELETE" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "conflict", fields: ["state"] } });
    expect((await caseStore.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
    expect(await caseStore.tombstoneFor?.(seeded.record.id)).toBeUndefined();
    expect((await deletionStore.get(DEMO_ORG, deletionId))?.state).toBe("legal_hold_paused");
    expect(platformAuditEventsFor(app).map((event) => event.action)).not.toContain("case_deleted");
  });

  it("refuses (409) for a rejected register entry and leaves the case untouched", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore);
    const deletionStore = new MemoryDeletionRequestStore();
    const created = await deletionStore.create({
      organizationId: DEMO_ORG,
      caseId: seeded.record.id,
      subjectRef,
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });
    await deletionStore.reject(DEMO_ORG, created.id, { atISO: T1 });
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });

    const response = await app.request(`/v1/cases/${seeded.record.id}`, { method: "DELETE" });

    expect(response.status).toBe(409);
    expect(await caseStore.get(seeded.record.id)).toBeDefined();
    expect(await caseStore.tombstoneFor?.(seeded.record.id)).toBeUndefined();
    expect(platformAuditEventsFor(app).map((event) => event.action)).not.toContain("case_deleted");
  });

  it("retires a restored case whose register entry already purged, under the same deletion id", async () => {
    const liveStore = new MemoryCaseStore();
    const seeded = await seedRichCase(liveStore, TENANT_A, SUBJECT);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const outcome = await purgeDeletionRequest(
      { caseStore: liveStore, deletionStore, certificateSigner: PINNED_SIGNER },
      { organizationId: TENANT_A, deletionId, atISO: T2 },
    );
    expect(outcome.kind).toBe("purged");

    // Simulate a backup restore that resurrects the live record without replay.
    const restoredStore = new MemoryCaseStore();
    await restoredStore.upsert(seeded.record, TENANT_A, SUBJECT);
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: restoredStore, deletionStore },
    );

    const response = await app.request(`/v1/cases/${seeded.record.id}`, {
      method: "DELETE",
      headers: headers(TENANT_A),
    });

    expect(response.status).toBe(204);
    expect(await restoredStore.get(seeded.record.id)).toBeUndefined();
    const stub = await restoredStore.tombstoneFor?.(seeded.record.id);
    expect(stub?.deletionId).toBe(deletionId);
    expect(stub?.organizationId).toBe(TENANT_A);
  });

  it("fails closed (500) on a store without tombstone support, case and register untouched", async () => {
    const backing = new MemoryCaseStore();
    const seeded = await seedRichCase(backing);
    const unsupported = new Proxy(backing, {
      get(target, prop, receiver) {
        if (prop === "tombstoneCase" || prop === "tombstoneFor") return undefined;
        return Reflect.get(target, prop, receiver);
      },
    }) as CaseStore;
    const deletionStore = new MemoryDeletionRequestStore();
    const app = createApp({ demoMode: true }, { store: unsupported, deletionStore });

    const response = await app.request(`/v1/cases/${seeded.record.id}`, { method: "DELETE" });

    expect(response.status).toBe(500);
    expect(await backing.get(seeded.record.id)).toBeDefined();
    expect(await deletionStore.listForTenant(DEMO_ORG)).toEqual([]);
  });
});

describe("delete -> backup -> restore -> replay on SQLite (X13)", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-sqlite-restore-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("a pre-delete backup does not resurrect the case once certificates replay, and the certificate verifies", async () => {
    const liveFile = join(folder, "live.db");
    const backupFile = join(folder, "backup.db");
    const registerFile = pathToFileURL(join(folder, "deletion-requests.json"));

    const live = new SqliteCaseStore(liveFile);
    const seeded = await seedRichCase(live, TENANT_A, SUBJECT);
    live.close();

    // Point-in-time backup taken before the deletion exists (closed DB copy).
    await copyFile(liveFile, backupFile);

    const liveAgain = new SqliteCaseStore(liveFile);
    const deletionStore = new JsonFileDeletionRequestStore(registerFile);
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const outcome = await purgeDeletionRequest(
      { caseStore: liveAgain, deletionStore, certificateSigner: PINNED_SIGNER },
      { organizationId: TENANT_A, deletionId, atISO: T2 },
    );
    expect(outcome.kind).toBe("purged");
    expect(await liveAgain.get(seeded.record.id)).toBeUndefined();
    liveAgain.close();

    // The certificate travels in the separately-backed-up register and survives a reopen.
    const reopenedRegister = new JsonFileDeletionRequestStore(registerFile);
    const certificates = await reopenedRegister.listCertificates(TENANT_A);
    expect(certificates).toHaveLength(1);
    const certificate = certificates[0];
    if (certificate === undefined) throw new Error("unreachable");
    expect(verifyDeletionCertificate(certificate)).toBe(true);
    expect(verifyDeletionCertificate(certificate, [PINNED_KEYS.publicKeyPem])).toBe(true);
    expect(certificate.caseRefHash).toBe(deletionCaseIdDigest(TENANT_A, seeded.record.id));

    // Restore #1: snapshot alone resurrects the case (the failure replay exists to prevent).
    const restored = new SqliteCaseStore(backupFile);
    expect((await restored.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);

    const summary = await applyTombstonesOnRestore(restored, certificates, {
      trustedPublicKeys: [PINNED_KEYS.publicKeyPem],
    });
    expect(summary.replayedCount).toBe(1);
    expect(summary.ignoredCount).toBe(0);
    expect(summary.outcomes).toEqual([
      {
        kind: "replayed",
        requestId: deletionId,
        orgId: TENANT_A,
        caseRefHash: deletionCaseIdDigest(TENANT_A, seeded.record.id),
        caseId: seeded.record.id,
        purgedAt: T2,
      },
    ]);
    expect(await restored.get(seeded.record.id)).toBeUndefined();
    expect(await restored.list({ limit: 20, includeUnowned: true })).toEqual({ items: [] });
    await expect(restored.provenanceFor(seeded.record.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await restored.hasCloudConsent(seeded.consentId, TENANT_A)).toBe(false);
    expect(await restored.receiptFor(seeded.record.id)).toBeUndefined();
    const stub = await restored.tombstoneFor?.(seeded.record.id);
    expect(stub?.deletedAtISO).toBe(T2);
    expect(stub?.deletionId).toBe(deletionId);
    expect(stub?.audit).toEqual([{ action: "case_deleted", atISO: T2, deletionId }]);
    await expect(restored.upsert(seeded.record, TENANT_A, SUBJECT)).rejects.toMatchObject({ code: "conflict" });
    restored.close();

    // The replayed tombstone persists in the restored DB across a reopen.
    const reopened = new SqliteCaseStore(backupFile);
    expect(await reopened.get(seeded.record.id)).toBeUndefined();
    expect((await reopened.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
    reopened.close();
  });
});

describe("purge scheduler on the SQLite live store (X13)", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-sqlite-scheduler-"));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
    folder = await mkdtemp(join(tmpdir(), "vc-api-sqlite-scheduler-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("tickNow purges a verified entry on SQLite and stores a verifiable certificate", async () => {
    const store = new SqliteCaseStore(join(folder, "scheduler.db"));
    const seeded = await seedRichCase(store, TENANT_A, SUBJECT);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const scheduler = createDeletionWorkerScheduler({
      deps: { caseStore: store, deletionStore, certificateSigner: PINNED_SIGNER },
      organizationIds: [TENANT_A],
    });
    const tick = await scheduler.tickNow();
    await scheduler.stop();

    expect(tick.kind).toBe("completed");
    if (tick.kind !== "completed") throw new Error("unreachable");
    expect(tick.summary.purgedCount).toBe(1);
    expect(tick.summary.outcomes).toEqual([
      expect.objectContaining({ kind: "purged", deletionId, caseId: seeded.record.id, alreadyPurged: false }),
    ]);
    expect(await store.get(seeded.record.id)).toBeUndefined();
    expect((await store.tombstoneFor?.(seeded.record.id))?.deletionId).toBe(deletionId);

    const certificate = await deletionStore.getCertificate(TENANT_A, deletionId);
    if (certificate === undefined) throw new Error("no certificate stored for the purge");
    expect(verifyDeletionCertificate(certificate, [PINNED_KEYS.publicKeyPem])).toBe(true);
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("purged");
    store.close();
  });
});
