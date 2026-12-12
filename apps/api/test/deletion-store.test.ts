import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  canTransitionDeletionRequest,
  createCaseId,
  deletionRemainingMs,
  effectiveDeletionDeadlineAtISO,
  type DeletionRequestState,
} from "@sancho/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type CreateDeletionRequestInput,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";

// Every value is synthetic. No real patient data is used.
const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";
const T0 = "2026-12-12T00:00:00.000Z";
const RAW_SUBJECT = "synthetic-raw-subject-id";
const subjectRef = pseudonymisedSubjectRef(RAW_SUBJECT);
const verifiedByRef = pseudonymisedSubjectRef("synthetic-verifier-id");
const CERT_DIGEST = "a".repeat(64);
const MANIFEST_DIGEST = "b".repeat(64);

function createInput(overrides: Partial<CreateDeletionRequestInput> = {}): CreateDeletionRequestInput {
  return {
    organizationId: TENANT_A,
    caseId: createCaseId(),
    subjectRef,
    reasonCode: "subject_request",
    requestedAtISO: T0,
    ...overrides,
  };
}

async function seeded(store: DeletionRequestStore = new MemoryDeletionRequestStore()) {
  const record = await store.create(createInput());
  return { store, record };
}

async function verified(store: DeletionRequestStore) {
  const { record } = await seeded(store);
  const done = await store.verify(TENANT_A, record.id, {
    atISO: "2026-12-12T02:00:00.000Z",
    verifiedByRef,
  });
  return { record: done };
}

describe("deletion register: creation and pseudonymisation", () => {
  it("creates a requested record with the 72h deadline and 30d backup bound [OWNER-SET defaults]", async () => {
    const { record } = await seeded();

    expect(record.state).toBe("requested");
    expect(record.requestedAtISO).toBe(T0);
    expect(record.deadlineAtISO).toBe("2026-12-15T00:00:00.000Z");
    expect(record.backupExpiresAtISO).toBe("2027-01-11T00:00:00.000Z");
    expect(record.legalHold).toBe(false);
    expect(record.accumulatedHoldMs).toBe(0);
    expect(record.certificateDigest).toBeUndefined();
  });

  it("uses the injected clock when requestedAtISO is omitted", async () => {
    const store = new MemoryDeletionRequestStore({ now: () => new Date(T0) });
    const record = await store.create({
      organizationId: TENANT_A,
      caseId: createCaseId(),
      subjectRef,
      reasonCode: "consent_withdrawn",
    });

    expect(record.requestedAtISO).toBe(T0);
  });

  it("refuses raw identifiers as subjectRef and verifiedByRef", async () => {
    const store = new MemoryDeletionRequestStore();

    for (const raw of [RAW_SUBJECT, "patient@example.test", createCaseId()]) {
      await expect(store.create(createInput({ subjectRef: raw }))).rejects.toMatchObject({
        code: "invalid_request",
        fields: ["subjectRef"],
      });
    }
    const { record } = await seeded(store);
    await expect(
      store.verify(TENANT_A, record.id, { atISO: T0, verifiedByRef: "raw-verifier@example.test" }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["verifiedByRef"] });
  });

  it("pseudonymisedSubjectRef is deterministic, digest-shaped and contains no raw value", () => {
    expect(subjectRef).toMatch(/^digest:sha256:[0-9a-f]{64}$/);
    expect(subjectRef).not.toContain(RAW_SUBJECT);
    expect(pseudonymisedSubjectRef(RAW_SUBJECT)).toBe(subjectRef);
    expect(pseudonymisedSubjectRef("synthetic-other-subject")).not.toBe(subjectRef);
    expect(() => pseudonymisedSubjectRef("  ")).toThrow();
  });

  it("returns copies, so mutating a returned record does not change the register", async () => {
    const { store, record } = await seeded();
    const leaked = await store.get(TENANT_A, record.id);
    expect(leaked).toBeDefined();
    (leaked as { state: string }).state = "purged";

    expect((await store.get(TENANT_A, record.id))?.state).toBe("requested");
  });
});

describe("deletion register: idempotency", () => {
  it("a duplicate request for the same tenant and case returns the first record unchanged", async () => {
    const store = new MemoryDeletionRequestStore();
    const input = createInput();
    const first = await store.create(input);
    await store.verify(TENANT_A, first.id, { atISO: "2026-12-12T02:00:00.000Z", verifiedByRef });

    const duplicate = await store.create({ ...input, requestedAtISO: "2026-12-20T00:00:00.000Z" });

    expect(duplicate.id).toBe(first.id);
    expect(duplicate.state).toBe("verified");
    expect(duplicate.requestedAtISO).toBe(T0);
    expect(await store.listForTenant(TENANT_A)).toHaveLength(1);
  });

  it("the same case id under another tenant is a separate register entry", async () => {
    const store = new MemoryDeletionRequestStore();
    const input = createInput();
    const first = await store.create(input);
    const other = await store.create({ ...input, organizationId: TENANT_B });

    expect(other.id).not.toBe(first.id);
    expect(other.organizationId).toBe(TENANT_B);
  });
});

describe("deletion register: state machine", () => {
  it("walks requested -> verified -> purging -> purged and stamps each stage", async () => {
    const store = new MemoryDeletionRequestStore();
    const { record } = await seeded(store);

    const done = await store.verify(TENANT_A, record.id, {
      atISO: "2026-12-12T02:00:00.000Z",
      verifiedByRef,
    });
    expect(done.state).toBe("verified");
    expect(done.verifiedAtISO).toBe("2026-12-12T02:00:00.000Z");
    expect(done.verifiedByRef).toBe(verifiedByRef);

    const purging = await store.beginPurging(TENANT_A, record.id, { atISO: "2026-12-12T03:00:00.000Z" });
    expect(purging.state).toBe("purging");
    expect(purging.purgingStartedAtISO).toBe("2026-12-12T03:00:00.000Z");

    const purged = await store.completePurge(TENANT_A, record.id, {
      atISO: "2026-12-12T04:00:00.000Z",
      certificateDigest: CERT_DIGEST,
      manifestDigest: MANIFEST_DIGEST,
    });
    expect(purged.state).toBe("purged");
    expect(purged.purgedAtISO).toBe("2026-12-12T04:00:00.000Z");
    expect(purged.certificateDigest).toBe(CERT_DIGEST);
    expect(purged.manifestDigest).toBe(MANIFEST_DIGEST);
    // The certificate-facing case reference is a digest, never the raw case id.
    expect(purged.caseIdDigest).toBe(deletionCaseIdDigest(TENANT_A, record.caseId));
    expect(purged.caseIdDigest).not.toBe(record.caseId);
  });

  it("refuses every skipped stage (purge step cannot be jumped over)", async () => {
    const requestedStore = new MemoryDeletionRequestStore();
    const { record: requested } = await seeded(requestedStore);
    await expect(
      requestedStore.beginPurging(TENANT_A, requested.id, { atISO: "2026-12-12T01:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });
    await expect(
      requestedStore.completePurge(TENANT_A, requested.id, { atISO: "2026-12-12T01:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });

    const verifiedStore = new MemoryDeletionRequestStore();
    const { record: verifiedRecord } = await verified(verifiedStore);
    await expect(
      verifiedStore.completePurge(TENANT_A, verifiedRecord.id, { atISO: "2026-12-12T05:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });

    // A paused record cannot be purged underneath the hold either.
    const paused = await verifiedStore.placeLegalHold(TENANT_A, verifiedRecord.id, {
      atISO: "2026-12-12T06:00:00.000Z",
      reasonCode: "litigation",
    });
    expect(paused.state).toBe("legal_hold_paused");
    await expect(
      verifiedStore.completePurge(TENANT_A, verifiedRecord.id, { atISO: "2026-12-12T07:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });
  });

  it("purged and rejected are terminal: no reopen by any transition", async () => {
    const store = new MemoryDeletionRequestStore();
    const { record } = await verified(store);
    await store.beginPurging(TENANT_A, record.id, { atISO: "2026-12-12T03:00:00.000Z" });
    await store.completePurge(TENANT_A, record.id, { atISO: "2026-12-12T04:00:00.000Z" });

    await expect(
      store.verify(TENANT_A, record.id, { atISO: "2026-12-12T05:00:00.000Z", verifiedByRef }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(store.beginPurging(TENANT_A, record.id, { atISO: "2026-12-12T05:00:00.000Z" })).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(store.reject(TENANT_A, record.id, { atISO: "2026-12-12T05:00:00.000Z" })).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      store.placeLegalHold(TENANT_A, record.id, { atISO: "2026-12-12T05:00:00.000Z", reasonCode: "litigation" }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(store.releaseLegalHold(TENANT_A, record.id, { atISO: "2026-12-12T05:00:00.000Z" })).rejects.toMatchObject({
      code: "conflict",
    });

    const rejectedStore = new MemoryDeletionRequestStore();
    const { record: rejected } = await seeded(rejectedStore);
    await rejectedStore.reject(TENANT_A, rejected.id, { atISO: "2026-12-12T01:00:00.000Z" });
    await expect(
      rejectedStore.verify(TENANT_A, rejected.id, { atISO: "2026-12-12T02:00:00.000Z", verifiedByRef }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      rejectedStore.placeLegalHold(TENANT_A, rejected.id, {
        atISO: "2026-12-12T02:00:00.000Z",
        reasonCode: "other",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("rejects from requested and verified only, never from purging", async () => {
    const store = new MemoryDeletionRequestStore();
    const { record } = await verified(store);
    const rejected = await store.reject(TENANT_A, record.id, {
      atISO: "2026-12-12T03:00:00.000Z",
      reasonCode: "wrong_patient_record",
    });
    expect(rejected.state).toBe("rejected");
    expect(rejected.rejectedAtISO).toBe("2026-12-12T03:00:00.000Z");
    expect(rejected.reasonCode).toBe("wrong_patient_record");

    const purgingStore = new MemoryDeletionRequestStore();
    const { record: purgingRecord } = await verified(purgingStore);
    await purgingStore.beginPurging(TENANT_A, purgingRecord.id, { atISO: "2026-12-12T03:00:00.000Z" });
    await expect(
      purgingStore.reject(TENANT_A, purgingRecord.id, { atISO: "2026-12-12T04:00:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });
  });

  it("refuses a transition timestamp before the previous stage", async () => {
    const { store, record } = await seeded();
    await expect(
      store.verify(TENANT_A, record.id, { atISO: "2026-12-11T23:00:00.000Z", verifiedByRef }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["atISO"] });
  });

  it("canTransitionDeletionRequest matches the register table exhaustively", () => {
    const legal: Readonly<Record<DeletionRequestState, readonly DeletionRequestState[]>> = {
      requested: ["verified", "rejected", "legal_hold_paused"],
      verified: ["purging", "rejected", "legal_hold_paused"],
      purging: ["purged", "legal_hold_paused"],
      legal_hold_paused: ["requested", "verified", "purging"],
      purged: [],
      rejected: [],
    };
    for (const from of Object.keys(legal) as DeletionRequestState[]) {
      for (const to of Object.keys(legal) as DeletionRequestState[]) {
        expect(canTransitionDeletionRequest(from, to), `${from} -> ${to}`).toBe(legal[from]?.includes(to) ?? false);
      }
    }
  });
});

describe("deletion register: legal hold pauses the clock", () => {
  it("freezes the remaining budget while held and materialises it on release", async () => {
    const store = new MemoryDeletionRequestStore();
    const { record } = await verified(store);

    const paused = await store.placeLegalHold(TENANT_A, record.id, {
      atISO: "2026-12-12T10:00:00.000Z",
      reasonCode: "litigation",
    });
    expect(paused.state).toBe("legal_hold_paused");
    expect(paused.legalHold).toBe(true);
    expect(paused.legalHoldReasonCode).toBe("litigation");
    expect(paused.preHoldState).toBe("verified");

    // T+10h hold, read at T+34h: 24h held, remaining budget unchanged at 62h.
    const during = await store.get(TENANT_A, record.id);
    expect(during).toBeDefined();
    expect(effectiveDeletionDeadlineAtISO(during!, "2026-12-13T10:00:00.000Z")).toBe("2026-12-16T00:00:00.000Z");
    expect(deletionRemainingMs(during!, "2026-12-13T10:00:00.000Z")).toBe(62 * 3_600_000);
    // The stored deadline only moves on release; the backup bound never moves.
    expect(during!.deadlineAtISO).toBe("2026-12-15T00:00:00.000Z");
    expect(during!.backupExpiresAtISO).toBe("2027-01-11T00:00:00.000Z");

    const released = await store.releaseLegalHold(TENANT_A, record.id, { atISO: "2026-12-13T10:00:00.000Z" });
    expect(released.state).toBe("verified");
    expect(released.legalHold).toBe(false);
    expect(released.legalHoldReleasedAtISO).toBe("2026-12-13T10:00:00.000Z");
    expect(released.preHoldState).toBeUndefined();
    expect(released.deadlineAtISO).toBe("2026-12-16T00:00:00.000Z");
    expect(released.accumulatedHoldMs).toBe(24 * 3_600_000);
    expect(deletionRemainingMs(released, "2026-12-13T10:00:00.000Z")).toBe(62 * 3_600_000);
  });

  it("a release reopens exactly the pre-hold state, and holds accumulate", async () => {
    const store = new MemoryDeletionRequestStore();
    const { record } = await verified(store);
    await store.placeLegalHold(TENANT_A, record.id, {
      atISO: "2026-12-12T10:00:00.000Z",
      reasonCode: "litigation",
    });
    await store.releaseLegalHold(TENANT_A, record.id, { atISO: "2026-12-13T10:00:00.000Z" });
    await store.beginPurging(TENANT_A, record.id, { atISO: "2026-12-13T11:00:00.000Z" });

    const pausedAgain = await store.placeLegalHold(TENANT_A, record.id, {
      atISO: "2026-12-13T12:00:00.000Z",
      reasonCode: "safety_review",
    });
    expect(pausedAgain.preHoldState).toBe("purging");

    const resumed = await store.releaseLegalHold(TENANT_A, record.id, { atISO: "2026-12-14T12:00:00.000Z" });
    expect(resumed.state).toBe("purging");
    expect(resumed.deadlineAtISO).toBe("2026-12-17T00:00:00.000Z");
    expect(resumed.accumulatedHoldMs).toBe(48 * 3_600_000);
  });

  it("refuses a second hold while paused, and a release when not held", async () => {
    const { store, record } = await seeded();
    await expect(store.releaseLegalHold(TENANT_A, record.id, { atISO: T0 })).rejects.toMatchObject({
      code: "conflict",
      fields: ["state"],
    });
    await store.placeLegalHold(TENANT_A, record.id, { atISO: "2026-12-12T01:00:00.000Z", reasonCode: "other" });
    await expect(
      store.placeLegalHold(TENANT_A, record.id, { atISO: "2026-12-12T02:00:00.000Z", reasonCode: "litigation" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["state"] });
  });
});

describe("deletion register: tenant isolation", () => {
  it("another tenant cannot read, list, or transition an entry (absent, not forbidden)", async () => {
    const { store, record } = await seeded();

    expect(await store.get(TENANT_B, record.id)).toBeUndefined();
    expect(await store.getForCase(TENANT_B, record.caseId)).toBeUndefined();
    expect(await store.listForTenant(TENANT_B)).toEqual([]);
    expect(await store.get(TENANT_A, record.id)).toBeDefined();
    expect((await store.getForCase(TENANT_A, record.caseId))?.id).toBe(record.id);

    await expect(
      store.verify(TENANT_B, record.id, { atISO: "2026-12-12T01:00:00.000Z", verifiedByRef }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      store.placeLegalHold(TENANT_B, record.id, { atISO: "2026-12-12T01:00:00.000Z", reasonCode: "litigation" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(store.beginPurging(TENANT_B, record.id, { atISO: "2026-12-12T01:00:00.000Z" })).rejects.toMatchObject({
      code: "not_found",
    });

    expect((await store.get(TENANT_A, record.id))?.state).toBe("requested");
  });

  it("lists only the caller's tenant entries, optionally filtered by state", async () => {
    const store = new MemoryDeletionRequestStore();
    const one = await store.create(createInput());
    await store.create(createInput({ organizationId: TENANT_B }));
    await store.verify(TENANT_A, one.id, { atISO: "2026-12-12T01:00:00.000Z", verifiedByRef });

    expect(await store.listForTenant(TENANT_A, "verified")).toHaveLength(1);
    expect(await store.listForTenant(TENANT_A, "purged")).toEqual([]);
    expect(await store.listForTenant(TENANT_B)).toHaveLength(1);
  });
});

describe("deletion register: JSON file store", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-deletion-"));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("persists across reopen, keeps the raw subject out of the file, and stays idempotent", async () => {
    const file = pathToFileURL(join(folder, "deletion-requests.json"));
    const store = new JsonFileDeletionRequestStore(file);
    const record = await store.create(createInput());
    await store.verify(TENANT_A, record.id, { atISO: "2026-12-12T02:00:00.000Z", verifiedByRef });

    const text = await readFile(join(folder, "deletion-requests.json"), "utf8");
    expect(text).not.toContain(RAW_SUBJECT);
    expect(text).not.toContain("synthetic-verifier-id");
    expect(text).toContain("digest:sha256:");

    const restarted = new JsonFileDeletionRequestStore(file);
    const loaded = await restarted.get(TENANT_A, record.id);
    expect(loaded?.state).toBe("verified");
    expect(loaded?.verifiedByRef).toBe(verifiedByRef);

    const duplicate = await restarted.create(createInput({ caseId: record.caseId }));
    expect(duplicate.id).toBe(record.id);
  });

  it("refuses a register file that does not validate", async () => {
    const file = pathToFileURL(join(folder, "deletion-requests.json"));
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, JSON.stringify({ version: 1, requests: [{ id: "not-a-register-entry" }] }), "utf8");

    expect(() => new JsonFileDeletionRequestStore(file)).toThrow("deletion request store file is unreadable");
  });
});
