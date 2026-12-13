import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  type TenantRole,
} from "@sancho/core";
import { createReceipt, generateSigningKeyPair } from "@sancho/governance";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditLedgerFor, createApp, platformAuditEventsFor } from "../src/app.js";
import {
  AUDIT_LEDGER_GENESIS_HASH,
  InMemoryAuditLedgerStore,
  JsonFileAuditLedgerStore,
  UNAUTHENTICATED_TENANT_ID,
  caseAuditEventToLedgerDraft,
  hashAuditLedgerEntry,
  verifyAuditLedger,
  verifyAuditLedgerEntries,
  type AuditLedgerDraft,
  type AuditLedgerEntry,
} from "../src/audit/audit-ledger.js";
import type { PlatformAuditEvent } from "../src/audit/platform-audit.js";
import { signJwtForTests, type TestJwtOptions } from "../src/middleware/auth.js";
import { registerCaseRoutes } from "../src/routes/cases.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const SUBJECT = "synthetic-patient-subject";
const TRANSCRIPT_MARKER = "SYNTHETIC-TRANSCRIPT-MARKER";
const CONSENT_TEXT_MARKER = "SYNTHETIC-CONSENT-TEXT-MARKER";
const BEFORE_MARKER = "SYNTHETIC-BEFORE-MARKER";
const AFTER_MARKER = "SYNTHETIC-AFTER-MARKER";
const MEDICINE_MARKER = "Synthetic Medicine";

function draft(overrides: Partial<AuditLedgerDraft> = {}): AuditLedgerDraft {
  return {
    eventId: createAuditId(),
    atISO: NOW_ISO,
    actorType: "patient",
    actorId: SUBJECT,
    action: "case_created",
    organizationId: "org-a",
    metadata: { created: true },
    ...overrides,
  };
}

async function seededStore(count = 3): Promise<{ store: InMemoryAuditLedgerStore; drafts: AuditLedgerDraft[] }> {
  const store = new InMemoryAuditLedgerStore();
  const drafts = Array.from({ length: count }, () => draft());
  for (const item of drafts) await store.append(item);
  return { store, drafts };
}

describe("hash chain linkage", () => {
  it("assigns per-tenant seq from 1 and links prevHash to the previous hash from genesis", async () => {
    const { store, drafts } = await seededStore();
    const entries = await store.entriesFor("org-a");

    expect(entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(entries.map((entry) => entry.eventId)).toEqual(drafts.map((item) => item.eventId));
    expect(entries[0]?.prevHash).toBe(AUDIT_LEDGER_GENESIS_HASH);
    expect(entries[1]?.prevHash).toBe(entries[0]?.hash);
    expect(entries[2]?.prevHash).toBe(entries[1]?.hash);
    for (const entry of entries) {
      expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.hash).toBe(hashAuditLedgerEntry(entry));
      expect(entry.organizationId).toBe("org-a");
      expect(entry.atISO).toBe(NOW_ISO);
    }
    await expect(verifyAuditLedger(store, "org-a")).resolves.toEqual({
      ok: true,
      organizationId: "org-a",
      count: 3,
      headHash: entries[2]?.hash,
    });
  });

  it("verifies an empty chain against the genesis hash", async () => {
    const store = new InMemoryAuditLedgerStore();
    await expect(store.verify("org-a")).resolves.toEqual({
      ok: true,
      organizationId: "org-a",
      count: 0,
      headHash: AUDIT_LEDGER_GENESIS_HASH,
    });
  });

  it("chains tenants independently and keeps the pre-auth sentinel chain separate", async () => {
    const store = new InMemoryAuditLedgerStore();
    const a1 = await store.append(draft({ organizationId: "org-a" }));
    const b1 = await store.append(draft({ organizationId: "org-b", actorId: "synthetic-b-subject" }));
    const a2 = await store.append(draft({ organizationId: "org-a" }));
    const preAuth = await store.append(
      draft({
        organizationId: undefined,
        actorType: "system",
        actorId: "unauthenticated",
        action: "authn_failed",
        metadata: { malformed: true },
      }),
    );

    expect([a1.seq, a2.seq]).toEqual([1, 2]);
    expect(a2.prevHash).toBe(a1.hash);
    expect(b1.seq).toBe(1);
    expect(b1.prevHash).toBe(AUDIT_LEDGER_GENESIS_HASH);
    expect(preAuth.organizationId).toBe(UNAUTHENTICATED_TENANT_ID);
    expect(preAuth.seq).toBe(1);

    expect((await store.entriesFor("org-b")).map((entry) => entry.eventId)).toEqual([b1.eventId]);
    expect((await store.entriesFor(UNAUTHENTICATED_TENANT_ID)).map((entry) => entry.action)).toEqual([
      "authn_failed",
    ]);
    for (const org of ["org-a", "org-b", UNAUTHENTICATED_TENANT_ID]) {
      expect((await store.verify(org)).ok).toBe(true);
    }
  });
});

describe("tamper and gap detection", () => {
  it("detects a mutated metadata value as hash_mismatch at that seq", async () => {
    const { store } = await seededStore();
    const tampered = (await store.entriesFor("org-a")).map((entry) => structuredClone(entry));
    (tampered[1] as { metadata: Record<string, unknown> }).metadata = { created: false };

    expect(verifyAuditLedgerEntries(tampered, "org-a")).toEqual(
      expect.objectContaining({ ok: false, reason: "hash_mismatch", atSeq: 2 }),
    );
    // entriesFor hands out copies: the store itself is untouched by copy mutation.
    expect((await store.verify("org-a")).ok).toBe(true);
  });

  it("detects a replaced link as prev_hash_mismatch", async () => {
    const { store } = await seededStore();
    const tampered = (await store.entriesFor("org-a")).map((entry) => structuredClone(entry));
    (tampered[1] as { prevHash: string }).prevHash = "f".repeat(64);

    expect(verifyAuditLedgerEntries(tampered, "org-a")).toEqual(
      expect.objectContaining({ ok: false, reason: "prev_hash_mismatch", atSeq: 2 }),
    );
  });

  it("detects a deleted middle row as sequence_gap", async () => {
    const { store } = await seededStore();
    const entries = await store.entriesFor("org-a");

    expect(verifyAuditLedgerEntries([entries[0] as AuditLedgerEntry, entries[2] as AuditLedgerEntry], "org-a")).toEqual(
      expect.objectContaining({ ok: false, reason: "sequence_gap" }),
    );
  });

  it("detects a spliced duplicate event id", async () => {
    const { store } = await seededStore();
    const entries = await store.entriesFor("org-a");
    const spliced = [entries[0] as AuditLedgerEntry, structuredClone(entries[0] as AuditLedgerEntry), ...entries.slice(1)];

    expect(verifyAuditLedgerEntries(spliced, "org-a")).toEqual(
      expect.objectContaining({ ok: false, reason: "duplicate_event_id", atSeq: 1 }),
    );
  });

  it("detects an entry presented under the wrong tenant as invalid_entry", async () => {
    const { store } = await seededStore(1);
    const entries = await store.entriesFor("org-a");

    expect(verifyAuditLedgerEntries(entries, "org-b")).toEqual(
      expect.objectContaining({ ok: false, reason: "invalid_entry" }),
    );
  });
});

describe("append validation", () => {
  it("rejects duplicate event ids, string metadata and non-token actions", async () => {
    const store = new InMemoryAuditLedgerStore();
    const item = draft();
    await store.append(item);

    await expect(store.append(item)).rejects.toThrowError(/^audit ledger entry is invalid$/);
    await expect(
      store.append({ ...draft(), metadata: { note: "SYNTHETIC-MARKER" } } as unknown as AuditLedgerDraft),
    ).rejects.toThrowError(/^audit ledger entry is invalid$/);
    await expect(store.append(draft({ action: "Export.Fhir" }))).rejects.toThrowError(
      /^audit ledger entry is invalid$/,
    );
    expect((await store.entriesFor("org-a")).length).toBe(1);
  });
});

describe("JSON file backend", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "vc-audit-ledger-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const fileUrl = (): URL => pathToFileURL(join(dir, "audit-ledger.json"));

  async function seedFile(count = 3): Promise<{ file: URL; drafts: AuditLedgerDraft[] }> {
    const file = fileUrl();
    const store = new JsonFileAuditLedgerStore(file);
    const drafts = Array.from({ length: count }, () => draft());
    for (const item of drafts) await store.append(item);
    return { file, drafts };
  }

  async function rewriteFile(file: URL, mutate: (entries: Record<string, unknown>[]) => void): Promise<void> {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { version: number; entries: Record<string, unknown>[] };
    mutate(parsed.entries);
    await writeFile(file, JSON.stringify(parsed), "utf8");
  }

  it("survives a reopen and still verifies", async () => {
    const { file, drafts } = await seedFile();
    const reopened = new JsonFileAuditLedgerStore(file);

    expect((await reopened.entriesFor("org-a")).map((entry) => entry.eventId)).toEqual(
      drafts.map((item) => item.eventId),
    );
    expect((await reopened.verify("org-a")).ok).toBe(true);
  });

  it("detects an on-disk metadata flip after reload and refuses to extend the broken chain", async () => {
    const { file } = await seedFile();
    await rewriteFile(file, (entries) => {
      (entries[1] as { metadata: Record<string, unknown> }).metadata = { created: false };
    });

    const reopened = new JsonFileAuditLedgerStore(file);
    expect(await reopened.verify("org-a")).toEqual(
      expect.objectContaining({ ok: false, reason: "hash_mismatch", atSeq: 2 }),
    );
    await expect(reopened.append(draft())).rejects.toThrowError(/^audit ledger chain is broken$/);
  });

  it("detects an on-disk deleted row as a gap after reload", async () => {
    const { file } = await seedFile();
    await rewriteFile(file, (entries) => {
      entries.splice(1, 1);
    });

    const reopened = new JsonFileAuditLedgerStore(file);
    expect(await reopened.verify("org-a")).toEqual(expect.objectContaining({ ok: false, reason: "sequence_gap" }));
  });

  it("refuses a structurally unreadable file with a message that holds no contents", async () => {
    const file = fileUrl();
    await writeFile(file, '{"version":1,"entries":[{"eventId":"SYNTHETIC-MARKER"}]}', "utf8");

    expect(() => new JsonFileAuditLedgerStore(file)).toThrowError(/^audit ledger file is unreadable$/);
  });
});

describe("case-event mirroring conversion", () => {
  it("mirrors by reference only: before/after/factKey never reach the ledger entry", async () => {
    const event: AuditEvent = {
      id: createAuditId(),
      atISO: NOW_ISO,
      actorType: "clinician",
      actorId: SUBJECT,
      action: "export_fhir",
      caseId: createCaseId(),
      factKey: "SYNTHETIC-FACT-KEY",
      before: BEFORE_MARKER,
      after: AFTER_MARKER,
      metadata: { export_fhir: true },
    };
    const ledger = new InMemoryAuditLedgerStore();
    const entry = await ledger.append(caseAuditEventToLedgerDraft(event, "org-a"));

    expect(entry.eventId).toBe(event.id);
    expect(entry.caseId).toBe(event.caseId);
    expect(entry.metadata).toEqual({ export_fhir: true });
    const text = JSON.stringify(entry);
    expect(text).not.toContain(BEFORE_MARKER);
    expect(text).not.toContain(AFTER_MARKER);
    expect(text).not.toContain("SYNTHETIC-FACT-KEY");
    expect((await ledger.verify("org-a")).ok).toBe(true);
  });
});

// --- App integration (PR1 emission sites + PR2 ledger) -----------------------

const consent = (kind: "microphone" | "camera" | "cloud_processing", granted: boolean, id = createConsentId()) => ({
  id,
  kind,
  granted,
  recordedAtISO: "2026-11-18T10:00:00.000Z",
  language: "en",
  textVersion: CONSENT_TEXT_MARKER,
});

function makeCase(
  consents: CaseRecord["consents"] = [consent("microphone", true), consent("cloud_processing", true)],
): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents,
    answers: [],
    transcriptOriginal: TRANSCRIPT_MARKER,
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

function token(roles: readonly TenantRole[] = ["patient"], overrides: Partial<TestJwtOptions> = {}): string {
  return signJwtForTests({
    secret: SECRET,
    organizationId: "org-a",
    subjectId: SUBJECT,
    roles,
    expiresAt: Math.floor(NOW_MS / 1000) + 300,
    ...overrides,
  });
}

const headers = (roles: readonly TenantRole[] = ["patient"], overrides: Partial<TestJwtOptions> = {}): HeadersInit => ({
  "content-type": "application/json",
  authorization: `Bearer ${token(roles, overrides)}`,
});

const post = (body: unknown, roles: readonly TenantRole[] = ["patient"]): RequestInit => ({
  method: "POST",
  headers: headers(roles),
  body: JSON.stringify(body),
});

function prescriptionInput(): Record<string, unknown> {
  return {
    id: createUuidV4(),
    clinicianId: "synthetic-clinician",
    approvedAtISO: "2026-11-18T10:05:00.000Z",
    medicineName: MEDICINE_MARKER,
    strength: "10 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "7 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 7 },
    patientLanguage: "en",
    instructionText: "Take one tablet each morning.",
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
  };
}

// R3: live approvals must be signed — pin one synthetic clinician key for this harness.
const CLINICIAN_KEYS = generateSigningKeyPair();

function signApproval(caseId: string, prescription: Record<string, unknown>) {
  return createReceipt(
    {
      receiptId: createUuidV4(),
      timestamp: NOW_ISO,
      actor: { type: "clinician", id: "synthetic-clinician" },
      action: "approve_instruction",
      payload: { caseId, prescription },
      policy: { name: "lokahi", version: 1, rule: "14" },
      verdict: "ALLOW",
    },
    CLINICIAN_KEYS,
  );
}

function setup(ledger: InMemoryAuditLedgerStore = new InMemoryAuditLedgerStore()) {
  const store = new MemoryCaseStore();
  const platform: PlatformAuditEvent[] = [];
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET, trustedClinicianKeys: [CLINICIAN_KEYS.publicKeyPem] },
    {
      store,
      now: () => NOW_MS,
      auditLedger: ledger,
      platformAudit: (event: PlatformAuditEvent) => {
        platform.push(event);
      },
    },
  );
  return { app, store, platform, ledger };
}

describe("app integration: PR1 events reach the ledger exactly once", () => {
  it("mirrors case_created/consent_granted/export_fhir/approve_instruction by eventId, then case_deleted once", async () => {
    const { app, store, platform, ledger } = setup();
    const record = makeCase();

    expect((await app.request("/v1/cases", post(record))).status).toBe(201);
    expect((await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(["clinician"]) })).status).toBe(200);
    const prescription = prescriptionInput();
    expect(
      (
        await app.request(
          `/v1/cases/${record.id}/approve`,
          post({ prescription, signature: signApproval(record.id, prescription) }, ["clinician"]),
        )
      ).status,
    ).toBe(200);

    const storedActions = (await store.get(record.id))?.auditEvents.map((event) => event.action);
    const entries = await ledger.entriesFor("org-a");
    expect(entries.map((entry) => entry.action)).toEqual([
      "case_created",
      "consent_granted",
      "export_fhir",
      "approve_instruction",
    ]);
    expect(entries.map((entry) => entry.action)).toEqual(storedActions);
    expect(entries.map((entry) => entry.eventId)).toEqual(
      (await store.get(record.id))?.auditEvents.map((event) => event.id),
    );
    expect(entries.every((entry) => entry.caseId === record.id)).toBe(true);
    expect(entries[0]?.metadata).toEqual({ created: true });
    expect(entries[1]?.metadata).toEqual({ microphone: true, cloud_processing: true });
    expect(platform).toEqual([]);
    expect(JSON.stringify(entries)).not.toContain(TRANSCRIPT_MARKER);
    expect(JSON.stringify(entries)).not.toContain(CONSENT_TEXT_MARKER);
    expect(JSON.stringify(entries)).not.toContain(MEDICINE_MARKER);

    expect((await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers() })).status).toBe(204);

    const afterDelete = await ledger.entriesFor("org-a");
    expect(afterDelete.map((entry) => entry.action)).toEqual([
      "case_created",
      "consent_granted",
      "export_fhir",
      "approve_instruction",
      "case_deleted",
    ]);
    expect(afterDelete.filter((entry) => entry.action === "case_deleted")).toHaveLength(1);
    expect(afterDelete[4]).toEqual(
      expect.objectContaining({
        eventId: platform[0]?.id,
        caseId: record.id,
        route: "DELETE /v1/cases/{id}",
        metadata: { case_deleted: true },
      }),
    );
    expect(platform.map((event) => event.action)).toEqual(["case_deleted"]);
    expect(await store.get(record.id)).toBeUndefined();
    expect((await ledger.verify("org-a")).ok).toBe(true);
  });

  it("writes authn_failed to the pre-auth chain exactly once per rejected request, response unchanged", async () => {
    const { app, platform, ledger } = setup();

    const first = await app.request("/v1/cases");
    const second = await app.request("/v1/cases");

    for (const response of [first, second]) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: "unauthenticated", message: "A verified bearer token is required for this request." },
      });
    }
    const entries = await ledger.entriesFor(UNAUTHENTICATED_TENANT_ID);
    expect(entries.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(entries.map((entry) => entry.eventId)).toEqual(platform.map((event) => event.id));
    expect(entries[0]).toEqual(
      expect.objectContaining({
        actorType: "system",
        actorId: "unauthenticated",
        action: "authn_failed",
        route: "GET /v1/cases",
        metadata: { expired: false, bad_signature: false, wrong_issuer: false, malformed: true },
      }),
    );
    expect(entries[0]?.caseId).toBeUndefined();
    expect((await ledger.entriesFor("org-a"))).toEqual([]);
    expect((await ledger.verify(UNAUTHENTICATED_TENANT_ID)).ok).toBe(true);
  });

  it("wires a default in-memory ledger when no ledger dep is supplied", async () => {
    const store = new MemoryCaseStore();
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS });
    const ledger = auditLedgerFor(app);
    expect(ledger).toBeDefined();

    const record = makeCase();
    expect((await app.request("/v1/cases", post(record))).status).toBe(201);
    expect((await ledger?.entriesFor("org-a"))?.map((entry) => entry.action)).toEqual([
      "case_created",
      "consent_granted",
    ]);
    // PR1 default collector is unaffected by the ledger wiring.
    expect(platformAuditEventsFor(app)).toEqual([]);
  });

  it("fails the FHIR disclosure closed when the ledger mirror throws", async () => {
    class ThrowingLedger extends InMemoryAuditLedgerStore {
      async append(): Promise<AuditLedgerEntry> {
        throw new Error("synthetic ledger failure");
      }
    }
    const { app, store } = setup(new ThrowingLedger());
    const record = makeCase();
    await store.upsert(record, "org-a");

    const response = await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(["clinician"]) });

    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("Bundle");
    expect(text).not.toContain(TRANSCRIPT_MARKER);
  });

  it("leaves no ledger row for a cross-tenant probe and keeps the victim chain untouched", async () => {
    const { app, store, ledger } = setup();
    const record = makeCase();
    expect((await app.request("/v1/cases", post(record))).status).toBe(201);
    const before = (await ledger.entriesFor("org-a")).length;

    const otherTenant = { organizationId: "org-b" };
    expect(
      (await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(["clinician"], otherTenant) })).status,
    ).toBe(403);
    expect(
      (await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers(["patient"], otherTenant) }))
        .status,
    ).toBe(403);

    expect(await ledger.entriesFor("org-b")).toEqual([]);
    expect((await ledger.entriesFor("org-a")).length).toBe(before);
    expect((await ledger.verify("org-a")).ok).toBe(true);
    expect(await store.get(record.id)).toBeDefined();
  });

  it("writes case_deleted directly to the ledger when routes are wired without a platform sink", async () => {
    const store = new MemoryCaseStore();
    const ledger = new InMemoryAuditLedgerStore();
    const app = new Hono();
    registerCaseRoutes(app, store, true, { jwtSecret: "", jwtIssuer: "sancho" }, [], undefined, undefined, ledger);
    const record = makeCase([]);
    await store.upsert(record, "demo-synthetic-tenant");

    const response = await app.request(`/v1/cases/${record.id}`, { method: "DELETE" });

    expect(response.status).toBe(204);
    const entries = await ledger.entriesFor("demo-synthetic-tenant");
    expect(entries.map((entry) => entry.action)).toEqual(["case_deleted"]);
    expect(entries[0]?.caseId).toBe(record.id);
    expect((await ledger.verify("demo-synthetic-tenant")).ok).toBe(true);
  });
});
