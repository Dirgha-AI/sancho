import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAuditId,
  createCaseId,
  createUuidV4,
  type AuditEvent,
  type CaseRecord,
  type Prescription,
} from "@sancho/core";
import { generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/errors.js";
import {
  approvalReceiptValidFor,
  issueApprovalReceipt,
  resolveApprovalReceiptTrust,
} from "../src/governance/receipt-issuance.js";
import { JsonFileCaseStore, MemoryCaseStore } from "../src/store/case-store.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";

// Every value here is synthetic. No real patient data is used.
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

const PINNED_KEYS = generateSigningKeyPair();
const FOREIGN_KEYS: SigningKeyPair = generateSigningKeyPair();

function receiptFor(caseId: string, prescription: Prescription, keys: SigningKeyPair) {
  return issueApprovalReceipt({ receiptId: createAuditId(), caseId, prescription, keys });
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("resolveApprovalReceiptTrust (X15)", () => {
  it("explicit pin wins; signing public half is the default pin; live without either requires a pin; demo keeps embedded", () => {
    expect(
      resolveApprovalReceiptTrust({
        demoMode: false,
        pinnedPublicKey: PINNED_KEYS.publicKeyPem,
        signingPublicKey: FOREIGN_KEYS.publicKeyPem,
      }),
    ).toEqual({ expectedPublicKey: PINNED_KEYS.publicKeyPem.trim() });
    expect(
      resolveApprovalReceiptTrust({ demoMode: false, signingPublicKey: PINNED_KEYS.publicKeyPem }),
    ).toEqual({ expectedPublicKey: PINNED_KEYS.publicKeyPem.trim() });
    expect(resolveApprovalReceiptTrust({ demoMode: false })).toEqual({ requirePinnedKey: true });
    expect(resolveApprovalReceiptTrust({ demoMode: true })).toEqual({});
    expect(resolveApprovalReceiptTrust({ demoMode: true, pinnedPublicKey: "  " })).toEqual({});
  });
});

describe("approvalReceiptValidFor trust options (X15)", () => {
  it("accepts the pinned signer and refuses a foreign signer under the pin", () => {
    const caseId = createCaseId();
    const prescription = makePrescription();
    const trust = { expectedPublicKey: PINNED_KEYS.publicKeyPem };
    expect(approvalReceiptValidFor(receiptFor(caseId, prescription, PINNED_KEYS), caseId, prescription, trust)).toBe(true);
    expect(approvalReceiptValidFor(receiptFor(caseId, prescription, FOREIGN_KEYS), caseId, prescription, trust)).toBe(false);
    // No options: legacy embedded verification still passes for both.
    expect(approvalReceiptValidFor(receiptFor(caseId, prescription, FOREIGN_KEYS), caseId, prescription)).toBe(true);
  });

  it("requirePinnedKey refuses even a valid embedded receipt", () => {
    const caseId = createCaseId();
    const prescription = makePrescription();
    expect(
      approvalReceiptValidFor(receiptFor(caseId, prescription, PINNED_KEYS), caseId, prescription, {
        requirePinnedKey: true,
      }),
    ).toBe(false);
  });
});

describe("store receipt pinning (X15)", () => {
  it("memory store: pinned approve succeeds, foreign receipt conflicts", async () => {
    const store = new MemoryCaseStore({ receiptTrust: { expectedPublicKey: PINNED_KEYS.publicKeyPem } });
    const record = makeCase();
    await store.upsert(record);
    const prescription = makePrescription();
    await store.approve(record.id, prescription, makeAudit(record.id), receiptFor(record.id, prescription, PINNED_KEYS));
    await expect(store.receiptFor(record.id)).resolves.toBeDefined();

    const second = makeCase();
    await store.upsert(second);
    const foreignPrescription = makePrescription();
    await expect(
      store.approve(
        second.id,
        foreignPrescription,
        makeAudit(second.id),
        receiptFor(second.id, foreignPrescription, FOREIGN_KEYS),
      ),
    ).rejects.toEqual(new ApiError("conflict", ["receipt"]));
  });

  it("memory store: requirePinnedKey refuses embedded receipts (live default)", async () => {
    const store = new MemoryCaseStore({ receiptTrust: { requirePinnedKey: true } });
    const record = makeCase();
    await store.upsert(record);
    const prescription = makePrescription();
    await expect(
      store.approve(record.id, prescription, makeAudit(record.id), receiptFor(record.id, prescription, PINNED_KEYS)),
    ).rejects.toEqual(new ApiError("conflict", ["receipt"]));
  });

  it("sqlite store enforces the pin on approve and on receipt read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sancho-receipt-pin-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const store = new SqliteCaseStore(join(dir, "cases.db"), {
      receiptTrust: { expectedPublicKey: PINNED_KEYS.publicKeyPem },
    });
    cleanups.push(async () => store.close());
    const record = makeCase();
    await store.upsert(record);
    const prescription = makePrescription();
    await expect(
      store.approve(
        record.id,
        prescription,
        makeAudit(record.id),
        receiptFor(record.id, prescription, FOREIGN_KEYS),
      ),
    ).rejects.toEqual(new ApiError("conflict", ["receipt"]));
    await store.approve(record.id, prescription, makeAudit(record.id), receiptFor(record.id, prescription, PINNED_KEYS));
    await expect(store.receiptFor(record.id)).resolves.toBeDefined();
  });

  it("json store: a file whose receipt is foreign to the pin is unreadable on reopen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sancho-receipt-pin-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const file = pathToFileURL(join(dir, "cases.json"));
    const writer = new JsonFileCaseStore(file);
    const record = makeCase();
    await writer.upsert(record);
    const prescription = makePrescription();
    await writer.approve(
      record.id,
      prescription,
      makeAudit(record.id),
      receiptFor(record.id, prescription, FOREIGN_KEYS),
    );
    expect(() => new JsonFileCaseStore(file)).not.toThrow();
    expect(
      () => new JsonFileCaseStore(file, { receiptTrust: { expectedPublicKey: PINNED_KEYS.publicKeyPem } }),
    ).toThrow(/unreadable/);
  });
});
