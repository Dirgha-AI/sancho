import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  evaluateRules,
  validateFhirAuditExportBundle,
  type CaseRecord,
  type FhirAuditExportBundle,
  type Prescription,
  type TenantRole,
} from "@sancho/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, platformAuditEventsFor, type AppDeps } from "../src/app.js";
import { JsonFileAuditLedgerStore, InMemoryAuditLedgerStore, verifyAuditLedger, type AuditLedgerStore } from "../src/audit/audit-ledger.js";
import {
  JsonFileRuleOverrideLogStore,
  MemoryRuleOverrideLogStore,
  type RuleOverrideLogStore,
} from "../src/cds/override-log.js";
import { patientViewSignalsForRecord } from "../src/cds/signals.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const TEST_SIGNING_VALUE = "synthetic-test-signing-value";
const NOW_ISO = "2026-12-19T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const ORG = "org-a";
const PATIENT_SUBJECT = "synthetic-patient-subject";
const CLINICIAN_SUBJECT = "synthetic-clinician-subject";
const TRANSCRIPT_SENTINEL = "SYNTHETIC-TRANSCRIPT-SENTINEL";
const MEDICINE_SENTINEL = "Synthetic Medicine Sentinel";
const OCR_SENTINEL = "Synthetic OCR Sentinel";
const NOTE_SENTINEL = "SYNTHETIC-OVERRIDE-NOTE-SENTINEL";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function token(roles: readonly TenantRole[] = ["clinician"], subjectId = CLINICIAN_SUBJECT): string {
  return signJwtForTests({
    secret: TEST_SIGNING_VALUE,
    organizationId: ORG,
    subjectId,
    roles,
    expiresAt: Math.floor(NOW_MS / 1000) + 300,
  });
}

function authHeaders(roles: readonly TenantRole[] = ["clinician"], subjectId = CLINICIAN_SUBJECT): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token(roles, subjectId)}`,
  };
}

function makeCase(overrides: Partial<CaseRecord> = {}): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: NOW_ISO,
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      { id: createConsentId(), kind: "cloud_processing", granted: true, recordedAtISO: NOW_ISO, language: "en" },
    ],
    answers: [{ questionId: "q_breathing", answer: "yes", transcriptStatus: "none" }],
    transcriptOriginal: TRANSCRIPT_SENTINEL,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "triggered",
    redFlagEvidence: [{ kind: "question", questionId: "q_breathing" }],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
    ...overrides,
  };
}

function approvedPrescription(medicineName = MEDICINE_SENTINEL): Prescription {
  return {
    id: createUuidV4(),
    clinicianId: CLINICIAN_SUBJECT,
    approvedAtISO: NOW_ISO,
    medicineName,
    strength: "500 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "5 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-12-19", durationDays: 5 },
    patientLanguage: "en",
    instructionText: "Take one tablet each morning.",
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
  };
}

function withApproval(record: CaseRecord, prescription: Prescription): CaseRecord {
  return {
    ...record,
    clinicianStatus: "approved",
    prescriptions: [prescription],
    auditEvents: [
      {
        id: createAuditId(),
        atISO: prescription.approvedAtISO,
        actorType: "clinician",
        actorId: prescription.clinicianId,
        action: "approve_instruction",
        caseId: record.id,
        metadata: { receipt_issued: true },
      },
    ],
  };
}

function hookRequest(hook: "patient-view" | "order-select", caseId: string, extraContext: Record<string, unknown> = {}) {
  return {
    hook,
    hookInstance: createUuidV4(),
    context: { userId: "Practitioner/synthetic", patientId: caseId, ...extraContext },
  };
}

function draftOrders(resources: Record<string, unknown>[]) {
  return {
    resourceType: "Bundle",
    type: "collection",
    entry: resources.map((resource) => ({
      fullUrl: `urn:uuid:${createUuidV4()}`,
      resource,
    })),
  };
}

function medicationRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    resourceType: "MedicationRequest",
    id: "draft-med-1",
    status: "draft",
    intent: "order",
    medicationCodeableConcept: { text: `${MEDICINE_SENTINEL} 500 mg` },
    dosageInstruction: [
      {
        patientInstruction: "Take one tablet each morning.",
        timing: {
          repeat: {
            boundsDuration: { value: 5, unit: "d", system: "http://unitsofmeasure.org", code: "d" },
          },
        },
      },
    ],
    ...overrides,
  };
}

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: MemoryCaseStore;
  readonly ledger: AuditLedgerStore;
  readonly overrideLog: RuleOverrideLogStore;
  readonly logs: string[];
}

function setup(options: { store?: MemoryCaseStore; ledger?: AuditLedgerStore; overrideLog?: RuleOverrideLogStore } = {}): Harness {
  const store = options.store ?? new MemoryCaseStore();
  const ledger = options.ledger ?? new InMemoryAuditLedgerStore();
  const overrideLog = options.overrideLog ?? new MemoryRuleOverrideLogStore();
  const logs: string[] = [];
  const deps: AppDeps = {
    store,
    auditLedger: ledger,
    overrideLogStore: overrideLog,
    now: () => NOW_MS,
    logSink: (line) => logs.push(line),
  };
  const app = createApp({ demoMode: false, jwtSecret: TEST_SIGNING_VALUE }, deps);
  return { app, store, ledger, overrideLog, logs };
}

function expectNoPhi(text: string): void {
  for (const sentinel of [TRANSCRIPT_SENTINEL, MEDICINE_SENTINEL, OCR_SENTINEL, NOTE_SENTINEL, TEST_SIGNING_VALUE]) {
    expect(text).not.toContain(sentinel);
  }
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sancho-cds-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("CDS Hooks discovery and negative auth", () => {
  it("requires authentication for discovery, card hooks, overrides and audit export", async () => {
    const { app } = setup();
    const caseId = createCaseId();
    const checks: [string, RequestInit][] = [
      ["/v1/cds-services", { method: "GET" }],
      ["/v1/cds-services/patient-view", { method: "POST", body: JSON.stringify(hookRequest("patient-view", caseId)) }],
      ["/v1/cds-services/order-select", { method: "POST", body: JSON.stringify(hookRequest("order-select", caseId)) }],
      ["/v1/cds/overrides", { method: "POST", body: JSON.stringify({}) }],
      ["/v1/cds/overrides", { method: "GET" }],
      ["/v1/audit/export", { method: "GET" }],
    ];
    for (const [path, init] of checks) {
      const response = await app.request(path, {
        ...init,
        headers: { "content-type": "application/json" },
      });
      expect(response.status, path).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
    }
  });

  it("rejects a bad bearer token with the generic 401", async () => {
    const { app } = setup();
    const response = await app.request("/v1/cds-services", {
      headers: { authorization: "Bearer synthetic.invalid.token" },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });

  it("returns the discovery document with both services when authenticated", async () => {
    const { app } = setup();
    const response = await app.request("/v1/cds-services", { headers: authHeaders() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      services: [
        expect.objectContaining({ id: "patient-view", hook: "patient-view", title: expect.any(String) }),
        expect.objectContaining({ id: "order-select", hook: "order-select", title: expect.any(String) }),
      ],
    });
  });
});

describe("CDS Hooks patient-view contract", () => {
  it("returns a critical emergency card with deterministic uuid, citations and no PHI", async () => {
    const { app, store, ledger, logs } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const body = hookRequest("patient-view", record.id);
    const first = await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    expect(first.status).toBe(200);
    const payload = (await first.json()) as { cards: Record<string, unknown>[] };
    expect(payload.cards).toHaveLength(1);
    const [card] = payload.cards;
    expect(card).toMatchObject({
      uuid: expect.stringMatching(UUID_RE),
      summary: "Emergency red flag reported",
      indicator: "critical",
      source: { label: "Sancho" },
    });
    expect(card?.detail).toContain("rf.explicit_yes.emergency@1.0.0");
    expect(card?.detail).toContain("urn:sancho:guideline:danger-signs-routing:v1");
    expect(JSON.stringify(payload)).not.toContain(record.id);
    expectNoPhi(JSON.stringify(payload));

    const second = await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", record.id)),
    });
    const secondPayload = (await second.json()) as { cards: Record<string, unknown>[] };
    expect(secondPayload.cards[0]?.uuid).toBe(card?.uuid);

    const entries = await ledger.entriesFor(ORG);
    expect(entries.map((entry) => entry.action)).toEqual(["cds_hook_invoked", "cds_hook_invoked"]);
    expect(entries[0]?.metadata).toEqual({
      hook_patient_view: true,
      hook_order_select: false,
      orders_evaluated: 0,
      rules_evaluated: 3,
      rules_fired: 1,
      cards_emitted: 1,
    });
    expectNoPhi(JSON.stringify(entries));
    expectNoPhi(JSON.stringify(platformAuditEventsFor(app)));
    expect(logs.join("\n")).toBe("");
  });

  it("returns a warning review card for an unclear screen and never an emergency card", async () => {
    const { app, store } = setup();
    const record = makeCase({
      answers: [],
      redFlagState: "not_screened",
      redFlagEvidence: [],
      transcriptOriginal: undefined,
    });
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const response = await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", record.id)),
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { cards: Record<string, unknown>[] };
    expect(payload.cards).toHaveLength(1);
    expect(payload.cards[0]).toMatchObject({
      summary: "Red-flag screen needs clinician review",
      indicator: "warning",
    });
  });

  it("rejects an unknown or malformed patientId", async () => {
    const { app } = setup();
    const malformed = await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", "not-a-uuid")),
    });
    expect(malformed.status).toBe(400);
    const unknown = await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", createCaseId())),
    });
    expect(unknown.status).toBe(404);
  });
});

describe("CDS Hooks order-select contract", () => {
  it("emits no cards for a complete, approved, reviewed, confirmed order", async () => {
    const { app, store, ledger } = setup();
    const record = makeCase();
    const approved = withApproval(record, approvedPrescription());
    await store.upsert(approved, ORG, PATIENT_SUBJECT);
    const response = await app.request("/v1/cds-services/order-select", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(
        hookRequest("order-select", approved.id, {
          draftOrders: draftOrders([medicationRequest()]),
          selections: ["MedicationRequest/draft-med-1"],
        }),
      ),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cards: [] });
    const entries = await ledger.entriesFor(ORG);
    expect(entries[0]?.metadata).toEqual({
      hook_patient_view: false,
      hook_order_select: true,
      orders_evaluated: 1,
      rules_evaluated: 4,
      rules_fired: 0,
      cards_emitted: 0,
    });
  });

  it("flags an unapproved, incomplete, unreviewed order with explainable warning cards and no PHI", async () => {
    const { app, store, ledger } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const response = await app.request("/v1/cds-services/order-select", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(
        hookRequest("order-select", record.id, {
          draftOrders: draftOrders([
            medicationRequest({
              dosageInstruction: [{ patientInstruction: "Take one tablet each morning." }],
            }),
          ]),
        }),
      ),
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { cards: { summary: string; indicator: string; uuid: string }[] };
    expect(payload.cards.map((card) => card.summary)).toEqual([
      "Medication order has no clinician approval",
      "Medication order is incomplete",
      "Medication instruction not reviewed",
    ]);
    expect(payload.cards.every((card) => card.indicator === "warning")).toBe(true);
    expect(payload.cards.every((card) => UUID_RE.test(card.uuid))).toBe(true);
    expectNoPhi(JSON.stringify(payload));
    expect(JSON.stringify(payload)).not.toContain(record.id);
    expectNoPhi(JSON.stringify(await ledger.entriesFor(ORG)));
  });

  it("emits a critical card when a draft order matches an unconfirmed photo candidate", async () => {
    const { app, store } = setup();
    const record = makeCase({
      ocrCandidates: [
        {
          id: createUuidV4(),
          sourcePhotoBlobId: createUuidV4(),
          text: OCR_SENTINEL,
          originalLanguage: "en",
          confirmed: false,
        },
      ],
    });
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const response = await app.request("/v1/cds-services/order-select", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(
        hookRequest("order-select", record.id, {
          draftOrders: draftOrders([
            medicationRequest({ medicationCodeableConcept: { text: OCR_SENTINEL } }),
          ]),
        }),
      ),
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { cards: { summary: string; indicator: string }[] };
    expect(payload.cards).toContainEqual(
      expect.objectContaining({
        summary: "Order matches an unconfirmed photo candidate",
        indicator: "critical",
      }),
    );
    expectNoPhi(JSON.stringify(payload));
  });

  it("rejects a bundle without a MedicationRequest or an unknown selection", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const noMed = await app.request("/v1/cds-services/order-select", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(
        hookRequest("order-select", record.id, {
          draftOrders: draftOrders([{ resourceType: "Observation", id: "obs-1", status: "final" }]),
        }),
      ),
    });
    expect(noMed.status).toBe(400);
    const badSelection = await app.request("/v1/cds-services/order-select", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(
        hookRequest("order-select", record.id, {
          draftOrders: draftOrders([medicationRequest()]),
          selections: ["MedicationRequest/unknown"],
        }),
      ),
    });
    expect(badSelection.status).toBe(400);
  });
});

describe("clinician override log and audit", () => {
  it("records a clinician override with reason code, hashes the free-text note, audits it and refuses non-clinicians", async () => {
    const { app, store, ledger, overrideLog, logs } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const signals = patientViewSignalsForRecord(record);
    const evaluation = evaluateRules({ hook: "patient-view", signals });
    const emergency = evaluation.traces.find((trace) => trace.ruleId === "rf.explicit_yes.emergency")!;
    const body = {
      caseId: record.id,
      hook: "patient-view",
      ruleId: emergency.ruleId,
      ruleVersion: emergency.ruleVersion,
      ruleFingerprint: emergency.ruleFingerprint,
      traceFingerprint: emergency.traceFingerprint,
      reasonCode: "clinically_not_applicable",
      reasonNote: NOTE_SENTINEL,
    };

    const refused = await app.request("/v1/cds/overrides", {
      method: "POST",
      headers: authHeaders(["patient"], PATIENT_SUBJECT),
      body: JSON.stringify(body),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "tenant_access_denied" } });

    const created = await app.request("/v1/cds/overrides", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    expect(created.status).toBe(201);
    const payload = (await created.json()) as { override: Record<string, unknown> };
    expect(payload.override).toMatchObject({
      caseId: record.id,
      hook: "patient-view",
      ruleId: emergency.ruleId,
      ruleFingerprint: emergency.ruleFingerprint,
      traceFingerprint: emergency.traceFingerprint,
      reasonCode: "clinically_not_applicable",
      hasReasonNote: true,
      reasonNoteDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      actorId: CLINICIAN_SUBJECT,
      actorType: "clinician",
    });
    expectNoPhi(JSON.stringify(payload));
    expectNoPhi(JSON.stringify(await overrideLog.entriesFor(ORG)));
    expect((await overrideLog.entriesFor(ORG))[0]?.reasonNoteDigest).not.toBe(NOTE_SENTINEL);

    const entries = await ledger.entriesFor(ORG);
    expect(entries.map((entry) => entry.action)).toEqual(["cds_override_recorded"]);
    expect(entries[0]?.metadata).toEqual({
      hook_patient_view: true,
      hook_order_select: false,
      reason_clinically_not_applicable: true,
      reason_already_addressed: false,
      reason_data_entry_error: false,
      reason_patient_preference: false,
      reason_other: false,
      has_reason_note: true,
    });
    expectNoPhi(JSON.stringify(entries));
    expectNoPhi(JSON.stringify(platformAuditEventsFor(app)));
    expect(logs.join("\n")).toBe("");

    const listed = await app.request(`/v1/cds/overrides?caseId=${record.id}`, {
      headers: authHeaders(),
    });
    expect(listed.status).toBe(200);
    const listPayload = (await listed.json()) as { overrides: Record<string, unknown>[] };
    expect(listPayload.overrides).toHaveLength(1);
    expectNoPhi(JSON.stringify(listPayload));

    const patientList = await app.request("/v1/cds/overrides", {
      headers: authHeaders(["patient"], PATIENT_SUBJECT),
    });
    expect(patientList.status).toBe(403);
  });

  it("rejects a forged rule fingerprint or mismatched trace fingerprint", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const emergency = evaluateRules({ hook: "patient-view", signals: patientViewSignalsForRecord(record) }).traces.find(
      (trace) => trace.ruleId === "rf.explicit_yes.emergency",
    )!;
    const badRule = await app.request("/v1/cds/overrides", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        caseId: record.id,
        hook: "patient-view",
        ruleId: emergency.ruleId,
        ruleVersion: emergency.ruleVersion,
        ruleFingerprint: `sha256:${"0".repeat(64)}`,
        traceFingerprint: emergency.traceFingerprint,
        reasonCode: "other",
      }),
    });
    expect(badRule.status).toBe(400);
    const badTrace = await app.request("/v1/cds/overrides", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        caseId: record.id,
        hook: "patient-view",
        ruleId: emergency.ruleId,
        ruleVersion: emergency.ruleVersion,
        ruleFingerprint: emergency.ruleFingerprint,
        traceFingerprint: `sha256:${"f".repeat(64)}`,
        reasonCode: "other",
      }),
    });
    expect(badTrace.status).toBe(400);
  });

  it("persists overrides in the JSON file store across a reopen without the raw note", async () => {
    const file = pathToFileURL(join(dir, "cds-overrides.json"));
    const overrideLog = new JsonFileRuleOverrideLogStore(file);
    const { app, store } = setup({ overrideLog });
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    const emergency = evaluateRules({ hook: "patient-view", signals: patientViewSignalsForRecord(record) }).traces.find(
      (trace) => trace.ruleId === "rf.explicit_yes.emergency",
    )!;
    const response = await app.request("/v1/cds/overrides", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        caseId: record.id,
        hook: "patient-view",
        ruleId: emergency.ruleId,
        ruleVersion: emergency.ruleVersion,
        ruleFingerprint: emergency.ruleFingerprint,
        traceFingerprint: emergency.traceFingerprint,
        reasonCode: "already_addressed",
        reasonNote: NOTE_SENTINEL,
      }),
    });
    expect(response.status).toBe(201);
    const rawFile = await readFile(join(dir, "cds-overrides.json"), "utf8");
    expect(rawFile).not.toContain(NOTE_SENTINEL);
    const reopened = new JsonFileRuleOverrideLogStore(file);
    const entries = await reopened.entriesFor(ORG);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reasonCode: "already_addressed", hasReasonNote: true });
  });
});

describe("FHIR audit export and durable ledger restart/tamper", () => {
  it("exports tenant ledger entries as FHIR AuditEvent + Provenance with auth/role gates", async () => {
    const { app, store, ledger } = setup();
    const record = makeCase();
    await store.upsert(record, ORG, PATIENT_SUBJECT);
    await app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", record.id)),
    });
    const beforeExport = await ledger.entriesFor(ORG);
    expect(beforeExport).toHaveLength(1);

    const denied = await app.request("/v1/audit/export", {
      headers: authHeaders(["patient"], PATIENT_SUBJECT),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "tenant_access_denied" } });

    const response = await app.request("/v1/audit/export", { headers: authHeaders() });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/fhir+json");
    const bundle = (await response.json()) as FhirAuditExportBundle;
    expect(validateFhirAuditExportBundle(bundle)).toEqual([]);
    expect(bundle.type).toBe("collection");
    const resources = bundle.entry.map((entry) => entry.resource);
    expect(resources.filter((resource) => resource.resourceType === "AuditEvent")).toHaveLength(1);
    expect(resources.filter((resource) => resource.resourceType === "Provenance")).toHaveLength(1);
    const provenance = resources.find((resource) => resource.resourceType === "Provenance");
    expect(provenance?.target).toEqual([{ reference: `AuditEvent/${beforeExport[0]?.eventId}` }]);
    expect(JSON.stringify(provenance)).toContain(beforeExport[0]!.hash);
    expectNoPhi(JSON.stringify(bundle));
    expectNoPhi(JSON.stringify(await ledger.entriesFor(ORG)));

    const afterExport = await ledger.entriesFor(ORG);
    expect(afterExport.map((entry) => entry.action)).toEqual(["cds_hook_invoked", "audit_exported"]);
    expect(afterExport[1]?.metadata).toEqual({ fhir: true, count: 1, case_filter: false });

    const filtered = await app.request(`/v1/audit/export?caseId=${record.id}`, { headers: authHeaders() });
    expect(filtered.status).toBe(200);
    const filteredBundle = (await filtered.json()) as FhirAuditExportBundle;
    expect(filteredBundle.entry.filter((entry) => entry.resource.resourceType === "AuditEvent")).toHaveLength(1);
  });

  it("survives a restart with a JSON file ledger and refuses export after on-disk tamper", async () => {
    const ledgerFile = join(dir, "audit-ledger.json");
    const fileUrl = pathToFileURL(ledgerFile);
    const record = makeCase();
    const first = setup({ ledger: new JsonFileAuditLedgerStore(fileUrl) });
    await first.store.upsert(record, ORG, PATIENT_SUBJECT);
    const hook = await first.app.request("/v1/cds-services/patient-view", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(hookRequest("patient-view", record.id)),
    });
    expect(hook.status).toBe(200);

    // Restart: new app + new store reading the same ledger file.
    const reopenedLedger = new JsonFileAuditLedgerStore(fileUrl);
    const restarted = setup({ store: first.store, ledger: reopenedLedger });
    expect((await verifyAuditLedger(reopenedLedger, ORG)).ok).toBe(true);
    const exported = await restarted.app.request("/v1/audit/export", { headers: authHeaders() });
    expect(exported.status).toBe(200);
    const bundle = (await exported.json()) as FhirAuditExportBundle;
    expect(bundle.entry.filter((entry) => entry.resource.resourceType === "AuditEvent")).toHaveLength(1);

    // Tamper: flip a stored metadata value on disk, reopen, verify fails and export refuses.
    const parsed = JSON.parse(await readFile(ledgerFile, "utf8")) as {
      version: number;
      entries: { metadata: Record<string, unknown> }[];
    };
    parsed.entries[0]!.metadata = { tampered: true };
    await writeFile(ledgerFile, JSON.stringify(parsed), "utf8");
    const tamperedLedger = new JsonFileAuditLedgerStore(fileUrl);
    expect(await tamperedLedger.verify(ORG)).toEqual(
      expect.objectContaining({ ok: false, reason: "hash_mismatch", atSeq: 1 }),
    );
    const tampered = setup({ store: first.store, ledger: tamperedLedger });
    const refused = await tampered.app.request("/v1/audit/export", { headers: authHeaders() });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: { code: "conflict", fields: ["ledger"] },
    });
  });
});
