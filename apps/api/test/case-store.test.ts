import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
} from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/errors.js";
import { issueApprovalReceipt } from "../src/governance/receipt-issuance.js";
import type { Provenance } from "../src/provenance.js";
import { type CaseStore, JsonFileCaseStore, MemoryCaseStore } from "../src/store/case-store.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";

// Every value here is synthetic. No real patient data is used.
const at = (minute: number): string => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();

function makeCase(options: { readonly minute?: number; readonly consentId?: string } = {}): CaseRecord {
  const consents =
    options.consentId === undefined
      ? []
      : [
          {
            id: options.consentId,
            kind: "cloud_processing" as const,
            granted: true,
            recordedAtISO: at(0),
            language: "en",
          },
        ];
  return {
    id: createCaseId(),
    createdAtISO: at(options.minute ?? 0),
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents,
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

const RECEIPT_KEYS = generateSigningKeyPair();

function receiptForApproval(caseId: string, prescription: Prescription, receiptId = createAuditId()) {
  return issueApprovalReceipt({ receiptId, caseId, prescription, keys: RECEIPT_KEYS });
}

function makeProvenance(consentId: string): Provenance {
  return {
    provider: "demo-fixture",
    model: "fixture-v1",
    language: "en",
    consentId,
    timestamp: at(7),
    retentionNote: "Synthetic demo: nothing is stored by the provider.",
  };
}

interface Harness {
  readonly store: CaseStore;
  readonly cleanup: () => Promise<void>;
}

const harnesses: readonly [string, () => Promise<Harness>][] = [
  ["memory", async () => ({ store: new MemoryCaseStore(), cleanup: async () => undefined })],
  [
    "json",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "vc-case-store-"));
      const file = pathToFileURL(join(dir, "cases.json"));
      return {
        store: new JsonFileCaseStore(file),
        cleanup: () => rm(dir, { recursive: true, force: true }),
      };
    },
  ],
  [
    "sqlite",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "vc-case-store-"));
      const store = new SqliteCaseStore(join(dir, "cases.db"));
      return {
        store,
        cleanup: async () => {
          store.close();
          await rm(dir, { recursive: true, force: true });
        },
      };
    },
  ],
];

describe.each(harnesses)("%s case store", (_name, open) => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await open();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("returns undefined for an unknown case", async () => {
    expect(await harness.store.get(createCaseId())).toBeUndefined();
  });

  it("creates a case once and treats a second post with the same ID as an update", async () => {
    const record = makeCase();

    expect(await harness.store.upsert(record)).toEqual({ created: true });
    expect(await harness.store.upsert({ ...record, transcriptEnglish: "Synthetic text" })).toEqual({
      created: false,
    });
    expect(await harness.store.get(record.id)).toEqual({ ...record, transcriptEnglish: "Synthetic text" });
  });

  it("returns copies, so a caller cannot change the stored case", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const first = await harness.store.get(record.id);
    if (first !== undefined) {
      first.clinicianStatus = "approved";
    }

    expect((await harness.store.get(record.id))?.clinicianStatus).toBe("needs_review");
  });

  it("refuses an upsert that drops a stored prescription", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    await harness.store.approve(record.id, prescription, makeAudit(record.id));

    await expect(harness.store.upsert({ ...record, prescriptions: [] })).rejects.toMatchObject({ code: "conflict" });
    expect((await harness.store.get(record.id))?.prescriptions).toEqual([prescription]);
  });

  it("refuses an upsert that edits a stored prescription or audit event", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    await harness.store.approve(record.id, prescription, event);

    await expect(
      harness.store.upsert({ ...record, prescriptions: [{ ...prescription, dose: "2 tablets" }], auditEvents: [event] }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      harness.store.upsert({ ...record, prescriptions: [prescription], auditEvents: [{ ...event, actorId: "other" }] }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("preserves stored audit events across an upsert that carries none (server-owned)", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const event = makeAudit(record.id);
    await harness.store.appendAudit(record.id, event);

    // Legitimate re-POSTs carry `auditEvents: []` (the HTTP layer rejects client events);
    // the server-emitted trail must survive instead of conflicting.
    await harness.store.upsert({ ...record, auditEvents: [] });
    expect((await harness.store.get(record.id))?.auditEvents).toEqual([event]);
  });

  it("approves once per call and appends an audit event each time", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();

    await harness.store.approve(record.id, prescription, makeAudit(record.id));
    await harness.store.approve(record.id, prescription, makeAudit(record.id));

    const stored = await harness.store.get(record.id);
    expect(stored?.prescriptions).toEqual([prescription]);
    expect(stored?.auditEvents).toHaveLength(2);
  });

  it("stores a receipt with the approval and returns a copy", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const receipt = receiptForApproval(record.id, prescription, event.id);

    await harness.store.approve(record.id, prescription, event, receipt);

    const stored = await harness.store.receiptFor(record.id);
    expect(stored).toEqual(receipt);
    if (stored !== undefined) {
      stored.receipt.verdict = "DENY";
    }
    expect(await harness.store.receiptFor(record.id)).toEqual(receipt);
  });

  it("returns no receipt when the approval carried none, and keeps a stored one when a later approval carries none", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    await harness.store.approve(record.id, prescription, makeAudit(record.id));
    expect(await harness.store.receiptFor(record.id)).toBeUndefined();

    const event = makeAudit(record.id);
    const receipt = receiptForApproval(record.id, prescription, event.id);
    await harness.store.approve(record.id, prescription, event, receipt);
    await harness.store.approve(record.id, prescription, makeAudit(record.id));
    expect(await harness.store.receiptFor(record.id)).toEqual(receipt);
  });

  it("refuses a receipt that does not verify and rolls back the approval", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const valid = receiptForApproval(record.id, prescription, event.id);
    const flipped = valid.signature.startsWith("00") ? "01" : "00";
    const tampered = { ...valid, signature: `${flipped}${valid.signature.slice(2)}` };

    await expect(harness.store.approve(record.id, prescription, event, tampered)).rejects.toMatchObject({
      code: "conflict",
      fields: ["receipt"],
    });
    expect((await harness.store.get(record.id))?.prescriptions).toEqual([]);
    expect(await harness.store.receiptFor(record.id)).toBeUndefined();
  });

  it("refuses a receipt bound to a different prescription", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const other = receiptForApproval(record.id, { ...prescription, clinicianId: "synthetic-other-clinician" }, event.id);

    await expect(harness.store.approve(record.id, prescription, event, other)).rejects.toMatchObject({
      code: "conflict",
      fields: ["receipt"],
    });
    expect((await harness.store.get(record.id))?.prescriptions).toEqual([]);
  });

  it("removes the receipt with the case", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    await harness.store.approve(record.id, prescription, event, receiptForApproval(record.id, prescription, event.id));

    await harness.store.delete(record.id);

    expect(await harness.store.receiptFor(record.id)).toBeUndefined();
  });

  it("refuses to approve a case that does not exist", async () => {
    const id = createCaseId();

    await expect(harness.store.approve(id, makePrescription(), makeAudit(id))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("refuses an audit event whose ID is already stored", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const event = makeAudit(record.id);
    await harness.store.appendAudit(record.id, event);

    await expect(harness.store.appendAudit(record.id, event)).rejects.toBeInstanceOf(ApiError);
  });

  it("appendAudit preserves clinicianStatus (only approve() may set approved)", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    await harness.store.appendAudit(record.id, makeAudit(record.id));
    expect((await harness.store.get(record.id))?.clinicianStatus).toBe("needs_review");
  });

  it("rolls back an approval when its audit event conflicts", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const event = makeAudit(record.id);
    await harness.store.appendAudit(record.id, event);
    const prescription = makePrescription();

    await expect(harness.store.approve(record.id, prescription, event)).rejects.toMatchObject({ code: "conflict" });
    expect((await harness.store.get(record.id))?.prescriptions).toEqual([]);
    expect((await harness.store.get(record.id))?.auditEvents).toEqual([event]);
  });

  it("lists newest first, pages with a cursor and filters by status", async () => {
    const oldest = makeCase({ minute: 1 });
    const middle = makeCase({ minute: 2 });
    const newest = makeCase({ minute: 3 });
    const approved = { ...makeCase({ minute: 4 }), clinicianStatus: "approved" as const };
    for (const record of [oldest, middle, newest, approved]) {
      await harness.store.upsert(record);
    }

    const firstPage = await harness.store.list({ limit: 2 });
    expect(firstPage.items.map((item) => item.id)).toEqual([approved.id, newest.id]);
    expect(firstPage.nextCursor).toBe(newest.id);

    const secondPage = await harness.store.list({ limit: 2, cursor: firstPage.nextCursor });
    expect(secondPage.items.map((item) => item.id)).toEqual([middle.id, oldest.id]);
    expect(secondPage.nextCursor).toBeUndefined();

    const drafts = await harness.store.list({ limit: 20, status: "needs_review" });
    expect(drafts.items.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
  });

  it("rejects an unknown cursor", async () => {
    await expect(harness.store.list({ limit: 20, cursor: createCaseId() })).rejects.toMatchObject({
      code: "invalid_request",
      fields: ["cursor"],
    });
  });

  it("stores provenance beside the case and returns it in call order", async () => {
    const record = makeCase();
    await harness.store.upsert(record);
    const consentId = createConsentId();

    await harness.store.appendProvenance(record.id, makeProvenance(consentId));

    expect(await harness.store.provenanceFor(record.id)).toEqual([makeProvenance(consentId)]);
  });

  it("refuses provenance for a case that does not exist", async () => {
    await expect(harness.store.appendProvenance(createCaseId(), makeProvenance(createConsentId()))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("binds a case and its consent to one organization", async () => {
    const consentId = createConsentId();
    const record = makeCase({ consentId });
    await harness.store.upsert(record, "org-a");

    expect(await harness.store.organizationFor(record.id)).toBe("org-a");
    await expect(harness.store.upsert(record, "org-b")).rejects.toMatchObject({ code: "tenant_access_denied" });
    expect(await harness.store.hasCloudConsent(consentId, "org-a")).toBe(true);
    expect(await harness.store.hasCloudConsent(consentId, "org-b")).toBe(false);
    expect(await harness.store.list({ limit: 20, organizationId: "org-b" })).toEqual({ items: [] });
  });

  it("binds a case to the subject stamped at creation and never rebinds it", async () => {
    const record = makeCase();
    await harness.store.upsert(record, "org-a", "patient-a");

    expect(await harness.store.subjectFor(record.id)).toBe("patient-a");
    // A later upsert carrying a different subject does not rebind the case.
    await harness.store.upsert({ ...record, transcriptEnglish: "Synthetic text" }, "org-a", "patient-b");
    expect(await harness.store.subjectFor(record.id)).toBe("patient-a");

    // Approval (a clinician write in the same stores) preserves the binding as well.
    await harness.store.approve(record.id, makePrescription(), makeAudit(record.id));
    expect(await harness.store.subjectFor(record.id)).toBe("patient-a");

    const owned = await harness.store.list({ limit: 20, organizationId: "org-a", subjectId: "patient-a" });
    expect(owned.items.map((item) => item.id)).toEqual([record.id]);
    await expect(
      harness.store.list({ limit: 20, organizationId: "org-a", subjectId: "patient-b" }),
    ).resolves.toEqual({ items: [] });
    // Without a subject filter the tenant-wide list is unchanged.
    const tenantWide = await harness.store.list({ limit: 20, organizationId: "org-a" });
    expect(tenantWide.items.map((item) => item.id)).toEqual([record.id]);

    // A case written without a subject stays unbound and matches no subject filter.
    const legacy = makeCase();
    await harness.store.upsert(legacy, "org-a");
    expect(await harness.store.subjectFor(legacy.id)).toBeUndefined();
    const ownedAfterLegacy = await harness.store.list({
      limit: 20,
      organizationId: "org-a",
      subjectId: "patient-a",
    });
    expect(ownedAfterLegacy.items.map((item) => item.id)).toEqual([record.id]);
  });

  it("finds only granted cloud-processing consents", async () => {
    const consentId = createConsentId();
    const record = makeCase({ consentId });
    await harness.store.upsert(record);

    expect(await harness.store.hasCloudConsent(consentId)).toBe(true);
    expect(await harness.store.hasCloudConsent(createConsentId())).toBe(false);

    const refusedId = createConsentId();
    await harness.store.upsert({
      ...makeCase(),
      consents: [{ id: refusedId, kind: "cloud_processing", granted: false, recordedAtISO: at(0), language: "en" }],
    });
    expect(await harness.store.hasCloudConsent(refusedId)).toBe(false);
  });
});

describe("SqliteCaseStore persistence", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "vc-case-sqlite-"));
    file = join(dir, "cases.db");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the case, approval, provenance, consent and tenant across close and reopen", async () => {
    const consentId = createConsentId();
    const record = makeCase({ consentId });
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const provenance = makeProvenance(consentId);
    const first = new SqliteCaseStore(file);
    await first.upsert(record, "org-a");
    await first.approve(record.id, prescription, event);
    await first.appendProvenance(record.id, provenance);
    first.close();

    const reopened = new SqliteCaseStore(file);
    expect(await reopened.get(record.id)).toEqual({
      ...record,
      clinicianStatus: "approved",
      prescriptions: [prescription],
      auditEvents: [event],
    });
    expect(await reopened.organizationFor(record.id)).toBe("org-a");
    expect(await reopened.provenanceFor(record.id)).toEqual([provenance]);
    expect(await reopened.hasCloudConsent(consentId, "org-a")).toBe(true);
    reopened.close();
  });

  it("keeps the receipt across close and reopen", async () => {
    const record = makeCase();
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const receipt = receiptForApproval(record.id, prescription, event.id);
    const first = new SqliteCaseStore(file);
    await first.upsert(record, "org-a");
    await first.approve(record.id, prescription, event, receipt);
    first.close();

    const reopened = new SqliteCaseStore(file);
    expect(await reopened.receiptFor(record.id)).toEqual(receipt);
    reopened.close();
  });

  it("keeps a deletion after close and reopen", async () => {
    const record = makeCase({ consentId: createConsentId() });
    const first = new SqliteCaseStore(file);
    await first.upsert(record, "org-a");
    await first.appendProvenance(record.id, makeProvenance(record.consents[0]?.id ?? createConsentId()));
    await first.delete(record.id);
    first.close();

    const reopened = new SqliteCaseStore(file);
    expect(await reopened.get(record.id)).toBeUndefined();
    expect(await reopened.organizationFor(record.id)).toBeUndefined();
    expect(await reopened.hasCloudConsent(record.consents[0]?.id ?? "")).toBe(false);
    await expect(reopened.provenanceFor(record.id)).rejects.toMatchObject({ code: "not_found" });
    reopened.close();
  });
});

describe("JsonFileCaseStore persistence", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "vc-case-file-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads back what an earlier instance saved", async () => {
    const file = pathToFileURL(join(dir, "cases.json"));
    const record = makeCase();
    await new JsonFileCaseStore(file).upsert(record);

    expect(await new JsonFileCaseStore(file).get(record.id)).toEqual(record);
  });

  it("reads back a stored receipt in a new instance", async () => {
    const file = pathToFileURL(join(dir, "cases.json"));
    const record = makeCase();
    const prescription = makePrescription();
    const event = makeAudit(record.id);
    const receipt = receiptForApproval(record.id, prescription, event.id);
    const first = new JsonFileCaseStore(file);
    await first.upsert(record);
    await first.approve(record.id, prescription, event, receipt);

    expect(await new JsonFileCaseStore(file).receiptFor(record.id)).toEqual(receipt);
  });

  it("refuses an unreadable file with a message that holds no file contents", async () => {
    const file = pathToFileURL(join(dir, "cases.json"));
    await writeFile(file, '{"version":1,"cases":[{"record":"SYNTHETIC-MARKER"}]}', "utf8");

    expect(() => new JsonFileCaseStore(file)).toThrowError(/^case store file is unreadable$/);
  });
});
