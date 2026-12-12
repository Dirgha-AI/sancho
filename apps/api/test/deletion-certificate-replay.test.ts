import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createCaseId,
  createConsentId,
  createUuidV4,
  type CaseRecord,
  type TenantRole,
} from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";
import {
  deletionCertificateDigest,
  ephemeralDeletionCertificateSigner,
  issueDeletionCertificate,
  verifyDeletionCertificate,
  type DeletionCertificateCounts,
  type SignedDeletionCertificate,
} from "../src/store/deletion-certificate.js";
import {
  applyTombstonesOnRestore,
} from "../src/store/deletion-replay.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";
import {
  purgeDeletionRequest,
  type DeletionPurgeDeps,
} from "../src/store/deletion-purge-worker.js";

// Every value is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TENANT_A = "org-a";
const TENANT_B = "org-b";
const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const T3 = "2026-12-12T03:00:00.000Z";
const AT = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-CLINICAL-MARKER";
const subjectRef = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const verifiedByRef = pseudonymisedSubjectRef("synthetic-verifier-id");
const PINNED_KEYS = generateSigningKeyPair();
const OTHER_KEYS = generateSigningKeyPair();
const PINNED_SIGNER = { keys: PINNED_KEYS, keyLabel: "test-pinned" };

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

interface SeededCase {
  readonly record: CaseRecord;
  readonly consentId: string;
}

/** A minimal synthetic case carrying the marker in a fact value and a consent. */
async function seedCase(store: CaseStore, organizationId: string): Promise<SeededCase> {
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
  await store.upsert(record, organizationId);
  return { record, consentId };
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
  return { caseStore, deletionStore, certificateSigner: PINNED_SIGNER };
}

/** Seeds, registers, verifies and purges one case; returns its stored certificate. */
async function purgeAndCertify(
  caseStore: CaseStore,
  deletionStore: DeletionRequestStore,
  organizationId: string,
): Promise<{ seeded: SeededCase; deletionId: string; certificate: SignedDeletionCertificate }> {
  const seeded = await seedCase(caseStore, organizationId);
  const deletionId = await verifiedEntry(deletionStore, organizationId, seeded.record.id);
  const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
    organizationId,
    deletionId,
    atISO: T2,
  });
  expect(outcome.kind).toBe("purged");
  if (outcome.kind !== "purged" || outcome.certificate === undefined) {
    throw new Error("purge did not issue a certificate");
  }
  return { seeded, deletionId, certificate: outcome.certificate };
}

describe("deletion certificate: issued on the purged transition and verifies", () => {
  it("binds request/org/digest/counts, is stored in the register, and rides the PR1 GET route additively", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store: caseStore, deletionStore });
    const headers = (organizationId: string, roles: readonly TenantRole[] = ["patient"]): HeadersInit => ({
      authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, roles })}`,
    });

    // Pre-purge the GET surface is exactly the PR1 shape: no certificate field.
    const before = await app.request(`/v1/deletions/${deletionId}`, { headers: headers(TENANT_A) });
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as Record<string, unknown>;
    expect(beforeBody.state).toBe("verified");
    expect("certificate" in beforeBody).toBe(false);

    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged" || outcome.certificate === undefined) throw new Error("unreachable");
    const certificate = outcome.certificate;

    // Payload: task fields, digest-only case reference, manifest-bound tombstone digest.
    expect(certificate.requestId).toBe(deletionId);
    expect(certificate.orgId).toBe(TENANT_A);
    expect(certificate.purgedAt).toBe(T2);
    expect(certificate.caseRefHash).toBe(deletionCaseIdDigest(TENANT_A, seeded.record.id));
    expect(certificate.tombstoneDigest).toBe(outcome.manifestDigest);
    expect(certificate.counts).toEqual(outcome.shredded);
    expect(certificate.algorithm).toBe("Ed25519");
    expect(certificate.keyLabel).toBe("test-pinned");
    expect(certificate.publicKey).toBe(PINNED_KEYS.publicKeyPem);
    const certificateText = JSON.stringify(certificate);
    expect(certificateText).not.toContain(seeded.record.id);
    expect(certificateText).not.toContain(MARKER);
    expect(certificateText).not.toContain(seeded.consentId);

    // Signature verifies self-contained and against the pinned key; a foreign key is refused.
    expect(verifyDeletionCertificate(certificate)).toBe(true);
    expect(verifyDeletionCertificate(certificate, [PINNED_KEYS.publicKeyPem])).toBe(true);
    expect(verifyDeletionCertificate(certificate, [OTHER_KEYS.publicKeyPem])).toBe(false);
    expect(deletionCertificateDigest(certificate)).toBe(outcome.certificateDigest);

    // Stored in the register, tenant-scoped.
    const register = await deletionStore.get(TENANT_A, deletionId);
    expect(register?.state).toBe("purged");
    expect(register?.certificateDigest).toBe(outcome.certificateDigest);
    expect(register?.manifestDigest).toBe(certificate.tombstoneDigest);
    expect(await deletionStore.getCertificate(TENANT_A, deletionId)).toEqual(certificate);
    expect(await deletionStore.listCertificates(TENANT_A)).toEqual([certificate]);
    expect(await deletionStore.getCertificate(TENANT_B, deletionId)).toBeUndefined();
    expect(await deletionStore.listCertificates(TENANT_B)).toEqual([]);

    // Additive on the PR1 GET routes (tenant-level and case-scoped alike).
    const after = await app.request(`/v1/deletions/${deletionId}`, { headers: headers(TENANT_A) });
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as { state: string; certificate?: SignedDeletionCertificate };
    expect(afterBody.state).toBe("purged");
    expect(afterBody.certificate).toEqual(certificate);
    const caseScoped = await app.request(
      `/v1/cases/${seeded.record.id}/deletion-requests/${deletionId}`,
      { headers: headers(TENANT_A) },
    );
    expect(caseScoped.status).toBe(200);
    expect(((await caseScoped.json()) as { certificate?: SignedDeletionCertificate }).certificate).toEqual(certificate);

    // Cross-tenant GET stays an indistinguishable 404 and leaks no certificate.
    const foreign = await app.request(`/v1/deletions/${deletionId}`, { headers: headers(TENANT_B) });
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain(certificate.signature);
  });

  it("labels a default ephemeral signer as ephemeral-dev and still verifies", async () => {
    const caseStore = new MemoryCaseStore();
    const deletionStore = new MemoryDeletionRequestStore();
    const seeded = await seedCase(caseStore, TENANT_A);
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);

    const outcome = await purgeDeletionRequest(
      { caseStore, deletionStore },
      { organizationId: TENANT_A, deletionId, atISO: T2 },
    );
    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged" || outcome.certificate === undefined) throw new Error("unreachable");
    expect(outcome.certificate.keyLabel).toBe("ephemeral-dev");
    expect(outcome.certificate.keyLabel).toBe(ephemeralDeletionCertificateSigner().keyLabel);
    expect(verifyDeletionCertificate(outcome.certificate)).toBe(true);
  });
});

describe("deletion certificate: tampering is rejected", () => {
  it("verification fails closed on tampered counts, org, signature or key, and replay ignores a tampered certificate", async () => {
    const caseStore = new MemoryCaseStore();
    const deletionStore = new MemoryDeletionRequestStore();
    const { seeded, certificate } = await purgeAndCertify(caseStore, deletionStore, TENANT_A);
    expect(verifyDeletionCertificate(certificate)).toBe(true);

    const tamperedCounts: SignedDeletionCertificate = {
      ...certificate,
      counts: { ...certificate.counts, facts: certificate.counts.facts + 1 },
    };
    const tamperedOrg: SignedDeletionCertificate = { ...certificate, orgId: TENANT_B };
    const tamperedDigest: SignedDeletionCertificate = {
      ...certificate,
      tombstoneDigest: "0".repeat(64),
    };
    const tamperedSignature: SignedDeletionCertificate = {
      ...certificate,
      signature: `${certificate.signature.startsWith("00") ? "ff" : "00"}${certificate.signature.slice(2)}`,
    };
    const tamperedKey: SignedDeletionCertificate = { ...certificate, publicKey: OTHER_KEYS.publicKeyPem };
    for (const tampered of [tamperedCounts, tamperedOrg, tamperedDigest, tamperedSignature, tamperedKey]) {
      expect(verifyDeletionCertificate(tampered)).toBe(false);
      expect(verifyDeletionCertificate(tampered, [PINNED_KEYS.publicKeyPem])).toBe(false);
    }
    expect(verifyDeletionCertificate(null)).toBe(false);
    expect(verifyDeletionCertificate({ ...certificate, extra: "smuggled" })).toBe(false);

    // Replay refuses the tampered certificate: the live case in a fresh store survives it.
    const restored = new MemoryCaseStore();
    await restored.upsert(seeded.record, TENANT_A);
    const summary = await applyTombstonesOnRestore(restored, [tamperedCounts]);
    expect(summary.replayedCount).toBe(0);
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ kind: "ignored", reason: "invalid_certificate" }),
    ]);
    expect((await restored.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);

    // The untampered certificate does apply to the same store.
    const legit = await applyTombstonesOnRestore(restored, [certificate]);
    expect(legit.replayedCount).toBe(1);
    expect(await restored.get(seeded.record.id)).toBeUndefined();
  });
});

describe("tombstone replay on restore (JSON backup snapshot)", () => {
  let folder = "";
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-cert-replay-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("restore without replay resurrects, restore with replay retires, and replay is idempotent", async () => {
    const liveFile = join(folder, "live-cases.json");
    const backupFile = join(folder, "backup-cases.json");
    const registerFile = join(folder, "deletion-requests.json");
    const caseStore = new JsonFileCaseStore(pathToFileURL(liveFile));
    const seeded = await seedCase(caseStore, TENANT_A);

    // Point-in-time backup taken before the deletion exists.
    await copyFile(liveFile, backupFile);

    const deletionStore = new JsonFileDeletionRequestStore(pathToFileURL(registerFile));
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const outcome = await purgeDeletionRequest(deps(caseStore, deletionStore), {
      organizationId: TENANT_A,
      deletionId,
      atISO: T2,
    });
    expect(outcome.kind).toBe("purged");
    if (outcome.kind !== "purged" || outcome.certificate === undefined) throw new Error("unreachable");
    expect(await caseStore.get(seeded.record.id)).toBeUndefined();

    // The certificate travels in the separately-backed-up register and survives a reopen.
    const reopenedRegister = new JsonFileDeletionRequestStore(pathToFileURL(registerFile));
    const certificates = await reopenedRegister.listCertificates(TENANT_A);
    expect(certificates).toEqual([outcome.certificate]);
    expect((await reopenedRegister.get(TENANT_A, deletionId))?.certificateDigest).toBe(
      deletionCertificateDigest(outcome.certificate),
    );

    // Restore #1: snapshot alone — the case is resurrected. This is the failure replay exists to prevent.
    const restored = new JsonFileCaseStore(pathToFileURL(backupFile));
    expect((await restored.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
    expect(await readFile(backupFile, "utf8")).toContain(MARKER);

    // Restore replay: the purged certificate retires the resurrected case.
    const summary = await applyTombstonesOnRestore(restored, certificates);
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
    const stub = await restored.tombstoneFor?.(seeded.record.id);
    expect(stub?.deletedAtISO).toBe(T2);
    expect(stub?.deletionId).toBe(deletionId);
    expect(stub?.audit).toEqual([{ action: "case_deleted", atISO: T2, deletionId }]);
    const restoredText = await readFile(backupFile, "utf8");
    expect(restoredText).not.toContain(MARKER);
    expect(restoredText).not.toContain(seeded.consentId);
    await expect(restored.upsert(seeded.record, TENANT_A)).rejects.toMatchObject({ code: "conflict" });

    // Idempotent: a second replay over the same certificates changes nothing.
    const second = await applyTombstonesOnRestore(restored, certificates, {
      trustedPublicKeys: [PINNED_KEYS.publicKeyPem],
    });
    expect(second.replayedCount).toBe(0);
    expect(second.outcomes).toEqual([
      expect.objectContaining({ kind: "ignored", reason: "case_not_present" }),
    ]);
    expect((await restored.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
    expect(await restored.get(seeded.record.id)).toBeUndefined();

    // The replayed tombstone persists in the restored file across a reopen.
    const reopened = new JsonFileCaseStore(pathToFileURL(backupFile));
    expect(await reopened.get(seeded.record.id)).toBeUndefined();
    expect((await reopened.tombstoneFor?.(seeded.record.id))?.audit).toHaveLength(1);
  });
});

describe("tombstone replay: cross-tenant certificates are ignored", () => {
  it("a certificate for org-a never retires org-b's case, even with the same case id", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedCase(caseStore, TENANT_B);

    // A validly signed org-a certificate whose digest matches this case id under org-a.
    const foreign = issueDeletionCertificate(
      {
        requestId: createUuidV4(),
        caseRefHash: deletionCaseIdDigest(TENANT_A, seeded.record.id),
        orgId: TENANT_A,
        purgedAt: T2,
        tombstoneDigest: "a".repeat(64),
        counts: { ...ZERO_COUNTS },
      },
      PINNED_KEYS,
      "test-pinned",
    );
    expect(verifyDeletionCertificate(foreign)).toBe(true);

    const summary = await applyTombstonesOnRestore(caseStore, [foreign]);
    expect(summary.replayedCount).toBe(0);
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ kind: "ignored", reason: "tenant_mismatch", orgId: TENANT_A }),
    ]);
    expect((await caseStore.get(seeded.record.id))?.transcriptOriginal).toBe(MARKER);
    expect(await caseStore.tombstoneFor?.(seeded.record.id)).toBeUndefined();

    // And org-a's own certificate for a different (absent) case is simply not present here.
    const absent = issueDeletionCertificate(
      {
        requestId: createUuidV4(),
        caseRefHash: deletionCaseIdDigest(TENANT_B, createCaseId()),
        orgId: TENANT_B,
        purgedAt: T3,
        tombstoneDigest: "b".repeat(64),
        counts: { ...ZERO_COUNTS },
      },
      PINNED_KEYS,
      "test-pinned",
    );
    const second = await applyTombstonesOnRestore(caseStore, [absent]);
    expect(second.outcomes).toEqual([
      expect.objectContaining({ kind: "ignored", reason: "case_not_present" }),
    ]);
    expect(await caseStore.get(seeded.record.id)).toBeDefined();
  });
});
