import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  deletionRemainingMs,
  type AuditEvent,
  type CaseRecord,
  type Prescription,
  type TenantRole,
} from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { issueApprovalReceipt } from "../src/governance/receipt-issuance.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";
import {
  purgeDeletionRequest,
  runDeletionPurgeWorker,
  type DeletionPurgeDeps,
} from "../src/store/deletion-purge-worker.js";

// Every value is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TENANT_A = "org-a";
const TENANT_B = "org-b";
const DEMO_ORG = "demo-synthetic-tenant";
const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const T3 = "2026-12-12T03:00:00.000Z";
const T4 = "2026-12-13T03:00:00.000Z";
const AT = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-CLINICAL-MARKER";
const subjectRef = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const verifiedByRef = pseudonymisedSubjectRef("synthetic-verifier-id");

interface SeededCase {
  readonly record: CaseRecord;
  readonly consentId: string;
  readonly prescription: Prescription;
  readonly event: AuditEvent;
}

/** A case carrying clinical free text in every cascade position the stores hold. */
async function seedRichCase(store: CaseStore, organizationId?: string): Promise<SeededCase> {
  const consentId = createConsentId();
  const audioBlobId = createUuidV4();
  const answerAudioBlobId = createUuidV4();
  const photoBlobId = createUuidV4();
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
      { questionId: "synthetic-q", answer: "yes", audioBlobId: answerAudioBlobId, transcriptStatus: "done" },
    ],
    originalAudioBlobId: audioBlobId,
    transcriptOriginal: MARKER,
    transcriptEnglish: MARKER,
    translationStatus: "complete",
    ocrCandidates: [
      { id: createUuidV4(), sourcePhotoBlobId: photoBlobId, text: MARKER, originalLanguage: "en", confirmed: false },
    ],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
  await store.upsert(record, organizationId);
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

function deps(caseStore: CaseStore, deletionStore: DeletionRequestStore): DeletionPurgeDeps {
  return { caseStore, deletionStore };
}

describe("purge worker: full lifecycle requested -> verified -> purging -> purged (memory store)", () => {
  it("shreds every cascade, keeps one stub, and excludes the case from every read surface", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore);
    let nowMs = Date.parse(T0);
    const deletionStore = new MemoryDeletionRequestStore({ now: () => new Date(nowMs) });
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });

    // Register-first creation/verification through the PR1 routes; clock advanced by hand.
    const createdResponse = await app.request(`/v1/cases/${seeded.record.id}/deletion-requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { id: string; state: string };
    nowMs = Date.parse(T1);
    const verifiedResponse = await app.request(`/v1/deletions/${created.id}/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(verifiedResponse.status).toBe(200);
    const verifiedBody = (await verifiedResponse.json()) as { state: string; verifiedByRef?: string };
    expect(verifiedBody.state).toBe("verified");
    expect((await app.request(`/v1/cases/${seeded.record.id}`)).status).toBe(200);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: DEMO_ORG,
      deletionId: created.id,
      atISO: T2,
    });

    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged") throw new Error("unreachable");
    expect(outcome.alreadyPurged).toBe(false);
    expect(outcome.purgedAtISO).toBe(T2);
    expect(outcome.caseIdDigest).toBe(deletionCaseIdDigest(DEMO_ORG, seeded.record.id));
    expect(outcome.manifestDigest).toMatch(/^[0-9a-f]{64}$/);
    // 1 fact, 1 answer, 1 OCR candidate, 1 prescription, 1 consent, 1 pre-existing audit event,
    // 1 provenance side row, 3 distinct media blobs (case audio, answer audio, OCR photo).
    expect(outcome.shredded).toEqual({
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

    const register = await deletionStore.get(DEMO_ORG, created.id);
    expect(register?.state).toBe("purged");
    expect(register?.purgedAtISO).toBe(T2);
    expect(register?.purgingStartedAtISO).toBe(T2);
    expect(register?.manifestDigest).toBe(outcome.manifestDigest);

    // Content gone from every store read surface.
    expect(await caseStore.get(seeded.record.id)).toBeUndefined();
    expect(await caseStore.list({ limit: 20, includeUnowned: true })).toMatchObject({ items: [] });
    await expect(caseStore.provenanceFor(seeded.record.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await caseStore.hasCloudConsent(seeded.consentId)).toBe(false);
    expect(await caseStore.receiptFor(seeded.record.id)).toBeUndefined();
    await expect(caseStore.upsert(seeded.record)).rejects.toMatchObject({ code: "conflict" });

    // The stub is present and carries no clinical content — one minimal case_deleted entry only.
    const stub = await caseStore.tombstoneFor?.(seeded.record.id);
    expect(stub?.caseId).toBe(seeded.record.id);
    expect(stub?.deletedAtISO).toBe(T2);
    expect(stub?.deletionId).toBe(created.id);
    expect(stub?.audit).toEqual([
      { action: "case_deleted", atISO: T2, deletionId: created.id, actorRef: verifiedBody.verifiedByRef },
    ]);
    const stubText = JSON.stringify(stub);
    expect(stubText).not.toContain(MARKER);
    expect(stubText).not.toContain(seeded.consentId);
    expect(stubText).not.toContain(seeded.prescription.id);

    // HTTP surfaces agree; the register status stays pollable after the purge.
    expect((await app.request(`/v1/cases/${seeded.record.id}`)).status).toBe(404);
    const list = (await (await app.request("/v1/cases")).json()) as { items: { id: string }[] };
    expect(list.items.map((item) => item.id)).not.toContain(seeded.record.id);
    expect((await app.request(`/v1/cases/${seeded.record.id}/receipt`)).status).toBe(404);
    expect((await app.request(`/v1/cases/${seeded.record.id}/fhir`)).status).toBe(404);
    const approve = await app.request(`/v1/cases/${seeded.record.id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prescription: seeded.prescription }),
    });
    expect(approve.status).toBe(404);
    const status = (await (await app.request(`/v1/deletions/${created.id}`)).json()) as { state: string };
    expect(status.state).toBe("purged");
  });
});

describe("purge worker: JSON file store", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-purge-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("rewrites the case file without the shredded content and the stub survives a reopen", async () => {
    const caseFile = join(folder, "purge-cases.json");
    const caseStore = new JsonFileCaseStore(pathToFileURL(caseFile));
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionFile = join(folder, "purge-deletion-requests.json");
    const deletionStore = new JsonFileDeletionRequestStore(pathToFileURL(deletionFile));
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome.kind).toBe("purged");

    const text = await readFile(caseFile, "utf8");
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain(seeded.consentId);
    expect(text).toContain('"tombstone"');
    expect(text).toContain(seeded.record.id); // the stub routing key — the only trace left

    const reopenedCases = new JsonFileCaseStore(pathToFileURL(caseFile));
    expect(await reopenedCases.get(seeded.record.id)).toBeUndefined();
    const stub = await reopenedCases.tombstoneFor?.(seeded.record.id);
    expect(stub?.organizationId).toBe(TENANT_A);
    expect(stub?.deletedAtISO).toBe(T2);
    expect(stub?.audit).toHaveLength(1);
    await expect(reopenedCases.provenanceFor(seeded.record.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(reopenedCases.upsert(seeded.record, TENANT_A)).rejects.toMatchObject({ code: "conflict" });

    const reopenedRegister = new JsonFileDeletionRequestStore(pathToFileURL(deletionFile));
    expect((await reopenedRegister.get(TENANT_A, deletionId))?.state).toBe("purged");
  });

  it("refuses a case file whose tombstone entry carries smuggled content", async () => {
    const { writeFile } = await import("node:fs/promises");
    const file = join(folder, "bad-tombstone.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        cases: [
          {
            tombstone: {
              caseId: seededCaseId(),
              deletedAtISO: T2,
              audit: [{ action: "case_deleted", atISO: T2, before: MARKER }],
            },
          },
        ],
      }),
      "utf8",
    );
    expect(() => new JsonFileCaseStore(pathToFileURL(file))).toThrow("case store file is unreadable");
  });

  function seededCaseId(): string {
    return createCaseId();
  }
});

describe("purge worker: legal hold blocks and pauses the clock", () => {
  it("skips a held verified entry with the paused deadline, leaves the case live, then purges after release", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    await deletionStore.placeLegalHold(TENANT_A, deletionId, { atISO: T2, reasonCode: "litigation" });
    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T3,
    });

    expect(outcome.kind).toBe("skipped");
    if (outcome.kind !== "skipped") throw new Error("unreachable");
    expect(outcome.reason).toBe("legal_hold_paused");
    expect(outcome.state).toBe("legal_hold_paused");
    expect(outcome.preHoldState).toBe("verified");
    expect(outcome.legalHoldReasonCode).toBe("litigation");
    // Requested T0 + 72h = 2026-12-15T00; held from T2, read at T3: 1h held, deadline moves out 1h.
    expect(outcome.effectiveDeadlineAtISO).toBe("2026-12-15T01:00:00.000Z");

    // Case untouched, register untouched, remaining budget frozen while held.
    expect((await caseStore.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
    expect(await caseStore.tombstoneFor?.(seeded.record.id)).toBeUndefined();
    const paused = await deletionStore.get(TENANT_A, deletionId);
    expect(paused?.state).toBe("legal_hold_paused");
    expect(deletionRemainingMs(paused!, T3)).toBe(deletionRemainingMs(paused!, T4));
    expect(paused?.deadlineAtISO).toBe("2026-12-15T00:00:00.000Z");

    // A batch pass reports the hold instead of silently dropping the entry.
    const batch = await runDeletionPurgeWorker(deps(caseStore, deletionStore), {
      organizationIds: [TENANT_A],
      atISO: T3,
    });
    expect(batch.purgedCount).toBe(0);
    expect(batch.skippedCount).toBe(1);
    expect(batch.outcomes[0]).toMatchObject({ kind: "skipped", reason: "legal_hold_paused" });

    await deletionStore.releaseLegalHold(TENANT_A, deletionId, { atISO: T4 });
    const afterRelease = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: "2026-12-13T04:00:00.000Z",
    });
    expect(afterRelease.kind).toBe("purged");
    expect(await caseStore.get(seeded.record.id)).toBeUndefined();
    // Held T2 -> T4 is 25h, materialised into the stored deadline on release.
    expect((await deletionStore.get(TENANT_A, deletionId))?.deadlineAtISO).toBe("2026-12-16T01:00:00.000Z");
  });

  it("a hold placed from purging resumes at purging and then completes", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    await deletionStore.beginPurging(TENANT_A, deletionId, { atISO: T2 });
    await deletionStore.placeLegalHold(TENANT_A, deletionId, { atISO: T3, reasonCode: "safety_review" });

    const held = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T4,
    });
    expect(held).toMatchObject({ kind: "skipped", reason: "legal_hold_paused", preHoldState: "purging" });
    expect(await caseStore.get(seeded.record.id)).toBeDefined();

    await deletionStore.releaseLegalHold(TENANT_A, deletionId, { atISO: T4 });
    const purged = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: "2026-12-13T04:00:00.000Z",
    });
    expect(purged.kind).toBe("purged");
    if (purged.kind === "purged") expect(purged.shredded.prescriptions).toBe(1);
  });
});

describe("purge worker: idempotent re-runs and crash resume", () => {
  it("a second purge on a purged entry is a no-op success and never emits a second audit entry", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const first = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(first.kind).toBe("purged");
    const stubAfterFirst = await caseStore.tombstoneFor?.(seeded.record.id);

    const second = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T3,
    });
    expect(second.kind).toBe("purged");
    if (second.kind !== "purged" || first.kind !== "purged") throw new Error("unreachable");
    expect(second.alreadyPurged).toBe(true);
    expect(second.purgedAtISO).toBe(T2);
    expect(second.manifestDigest).toBe(first.manifestDigest);
    expect(second.shredded.prescriptions).toBe(0);
    expect(await caseStore.tombstoneFor?.(seeded.record.id)).toEqual(stubAfterFirst);
    expect((await caseStore.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
    expect((await deletionStore.get(TENANT_A, deletionId))?.purgedAtISO).toBe(T2);

    // Store-level re-tombstone is likewise a no-op, and a batch pass finds nothing due.
    const again = await caseStore.tombstoneCase?.(seeded.record.id, { deletedAtISO: T3, deletionId });
    expect(again?.alreadyTombstoned).toBe(true);
    expect((await caseStore.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
    const batch = await runDeletionPurgeWorker(deps(caseStore, deletionStore), {
      organizationIds: [TENANT_A],
      atISO: T3,
    });
    expect(batch).toMatchObject({ purgedCount: 0, skippedCount: 0, outcomes: [] });
  });

  it("resumes after a crash between shredding and completing the register entry", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    await deletionStore.beginPurging(TENANT_A, deletionId, { atISO: T2 });
    // Simulate the crashed worker: case already shredded, register still `purging`.
    await caseStore.tombstoneCase?.(seeded.record.id, {
      deletedAtISO: T2,
      deletionId,
      actorRef: verifiedByRef,
    });

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T3,
    });
    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged") throw new Error("unreachable");
    expect(outcome.alreadyPurged).toBe(false);
    expect(outcome.purgedAtISO).toBe(T3);
    expect(outcome.shredded.prescriptions).toBe(0); // already shredded by the crashed run
    const stub = await caseStore.tombstoneFor?.(seeded.record.id);
    expect(stub?.deletedAtISO).toBe(T2);
    expect(stub?.audit).toEqual([{ action: "case_deleted", atISO: T2, deletionId, actorRef: verifiedByRef }]);
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("purged");
  });
});

describe("purge worker: skips leave state and case untouched", () => {
  it("requested entries are not_verified and rejected entries are rejected", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const created = await deletionStore.create({
      organizationId: TENANT_A,
      caseId: seeded.record.id,
      subjectRef,
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });
    const requested = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId: created.id,
      atISO: T1,
    });
    expect(requested).toMatchObject({ kind: "skipped", reason: "not_verified", state: "requested" });
    expect(await caseStore.get(seeded.record.id)).toBeDefined();

    await deletionStore.reject(TENANT_A, created.id, { atISO: T1 });
    const rejected = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId: created.id,
      atISO: T2,
    });
    expect(rejected).toMatchObject({ kind: "skipped", reason: "rejected", state: "rejected" });
    expect(await caseStore.get(seeded.record.id)).toBeDefined();
  });

  it("a verified entry whose case is gone is case_not_found and stays verified", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    await caseStore.delete(seeded.record.id);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome).toMatchObject({ kind: "skipped", reason: "case_not_found" });
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("verified");
  });

  it("a store without tombstone support is unsupported_store, checked before any transition", async () => {
    const backing = new MemoryCaseStore();
    const seeded = await seedRichCase(backing, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const unsupported = new Proxy(backing, {
      get(target, prop, receiver) {
        if (prop === "tombstoneCase" || prop === "tombstoneFor") return undefined;
        return Reflect.get(target, prop, receiver);
      },
    }) as CaseStore;

    const outcome = await purgeDeletionRequest(deps(unsupported, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome).toMatchObject({ kind: "skipped", reason: "unsupported_store", state: "verified" });
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("verified");
    expect((await backing.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
  });
});

describe("purge worker: tenant isolation", () => {
  it("cross-tenant purge attempts are indistinguishable from unknown ids and change nothing", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_B,
      deletionId,
      atISO: T2,
    });
    expect(outcome).toMatchObject({ kind: "skipped", reason: "not_found" });
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("verified");
    expect((await caseStore.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);

    const batchB = await runDeletionPurgeWorker(deps(caseStore, deletionStore), {
      organizationIds: [TENANT_B],
      atISO: T2,
    });
    expect(batchB.outcomes).toEqual([]);
    expect(await caseStore.get(seeded.record.id)).toBeDefined();
  });

  it("a register entry pointing at another tenant's case is tenant_mismatch, before beginPurging", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_B);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome).toMatchObject({ kind: "skipped", reason: "tenant_mismatch", state: "verified" });
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("verified");
    expect((await caseStore.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
  });

  it("after purge, the other tenant still gets no oracle on the register or the case", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedRichCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store: caseStore, deletionStore });
    const headers = (organizationId: string, roles: readonly TenantRole[] = ["patient"]): HeadersInit => ({
      authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, roles })}`,
    });

    await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });

    const registerB = await app.request(`/v1/deletions/${deletionId}`, { headers: headers(TENANT_B) });
    expect(registerB.status).toBe(404);
    expect(await registerB.json()).toMatchObject({ error: { code: "not_found" } });
    // Case routes keep their pre-existing cross-tenant answer (403, pinned by e09-tenant.test.ts).
    expect((await app.request(`/v1/cases/${seeded.record.id}`, { headers: headers(TENANT_B) })).status).toBe(403);
    expect((await app.request(`/v1/cases/${seeded.record.id}`, { headers: headers(TENANT_A) })).status).toBe(404);
    const statusA = await app.request(`/v1/deletions/${deletionId}`, { headers: headers(TENANT_A) });
    expect(statusA.status).toBe(200);
    expect(((await statusA.json()) as { state: string }).state).toBe("purged");
  });

  it("one batch pass purges every tenant in scope and a second pass is empty", async () => {
    const caseStore = new MemoryCaseStore();
    const a = await seedRichCase(caseStore, TENANT_A);
    const b = await seedRichCase(caseStore, TENANT_B);
    const deletionStore = new MemoryDeletionRequestStore();
    const idA = await verifiedEntry(deletionStore, TENANT_A, a.record.id);
    const idB = await verifiedEntry(deletionStore, TENANT_B, b.record.id);

    const first = await runDeletionPurgeWorker(deps(caseStore, deletionStore), {
      organizationIds: [TENANT_A, TENANT_B],
      atISO: T2,
    });
    expect(first.purgedCount).toBe(2);
    expect(first.skippedCount).toBe(0);
    expect(first.outcomes.map((o) => o.deletionId).sort()).toEqual([idA, idB].sort());
    expect(await caseStore.get(a.record.id)).toBeUndefined();
    expect(await caseStore.get(b.record.id)).toBeUndefined();

    const second = await runDeletionPurgeWorker(deps(caseStore, deletionStore), {
      organizationIds: [TENANT_A, TENANT_B],
      atISO: T3,
    });
    expect(second).toMatchObject({ purgedCount: 0, skippedCount: 0, outcomes: [] });
  });
});
