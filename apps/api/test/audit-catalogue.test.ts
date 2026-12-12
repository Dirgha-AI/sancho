import { randomBytes } from "node:crypto";
import { createConsentId, createUuidV4, DEMO_ORGANIZATION_ID, type CaseRecord, type TenantRole } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it, vi } from "vitest";
import { auditLedgerFor, createApp, getCmekHelper, type AppDeps, type AppOptions } from "../src/app.js";
import { InMemoryAuditLedgerStore, UNAUTHENTICATED_TENANT_ID, type AuditLedgerStore } from "../src/audit/audit-ledger.js";
import {
  GUARDRAIL_REASON_METADATA_KEYS,
  guardrailReasonMetadata,
} from "../src/audit/catalogue-audit.js";
import type { PlatformAuditEvent } from "../src/audit/platform-audit.js";
import { bootRefusedLogLine, configAppliedMetadata, emitConfigApplied } from "../src/audit/startup-audit.js";
import { CmekManager, type KmsKeyProvider } from "../src/crypto/cmek-manager.js";
import { ApiError } from "../src/errors.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const SUBJECT = "synthetic-subject";
const TRANSCRIPT_MARKER = "SYNTHETIC-TRANSCRIPT-MARKER";
const CHAT_MARKER = "SYNTHETIC-CHAT-MARKER";
const UPSTREAM_MARKER = "SYNTHETIC-UPSTREAM-ERROR-BODY";
const AUDIO_BASE64 = "U1lOVEhFVElD"; // decodes to ASCII "SYNTHETIC"
const AT = "2026-11-18T10:00:00.000Z";

function token(roles: readonly TenantRole[] = ["patient"], organizationId = "org-a", subjectId = SUBJECT): string {
  return signJwtForTests({
    secret: SECRET,
    organizationId,
    subjectId,
    roles,
    expiresAt: Math.floor(NOW_MS / 1000) + 300,
  });
}

function authHeaders(roles?: readonly TenantRole[], organizationId?: string): HeadersInit {
  return { authorization: `Bearer ${token(roles, organizationId)}` };
}

function consentRecord(kind: "microphone" | "camera" | "cloud_processing", id = createConsentId()) {
  return { id, kind, granted: true, recordedAtISO: AT, language: "en" };
}

function makeCase(
  consents: CaseRecord["consents"],
  overrides: Partial<CaseRecord> = {},
): CaseRecord {
  return {
    id: createUuidV4(),
    createdAtISO: AT,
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
    ...overrides,
  };
}

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: MemoryCaseStore;
  readonly platform: PlatformAuditEvent[];
  readonly ledger: AuditLedgerStore;
}

/**
 * App wired with a collecting platform sink (optionally throwing per action)
 * and an explicit in-memory ledger, so PR2 mirroring can be asserted directly.
 */
function setup(
  options: {
    demoMode?: boolean;
    appOptions?: Partial<AppOptions>;
    deps?: Partial<AppDeps>;
    throwOnAction?: string;
    store?: MemoryCaseStore;
  } = {},
): Harness {
  const store = options.store ?? new MemoryCaseStore();
  const platform: PlatformAuditEvent[] = [];
  const ledger = new InMemoryAuditLedgerStore();
  const demoMode = options.demoMode ?? false;
  const app = createApp(
    { demoMode, jwtSecret: demoMode ? undefined : SECRET, ...options.appOptions },
    {
      store,
      now: () => NOW_MS,
      auditLedger: ledger,
      platformAudit: (event: PlatformAuditEvent) => {
        platform.push(event);
        if (event.action === options.throwOnAction) throw new Error("synthetic sink failure");
      },
      ...options.deps,
    },
  );
  return { app, store, platform, ledger };
}

async function storeCase(
  harness: Harness,
  record: CaseRecord,
  organizationId?: string,
): Promise<void> {
  await harness.store.upsert(record, organizationId);
}

async function postJson(
  app: Harness["app"],
  path: string,
  body: unknown,
  headers: HeadersInit = {},
): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/**
 * Payload allowlist (PR3 bullet 2/4): every emitted row is structural only —
 * snake-case action, sanitized route, number/boolean metadata with keys in
 * the core grammar, and none of the clinical/upstream sentinels anywhere.
 */
function expectPhiFreeRows(rows: readonly { action: string; metadata?: Readonly<Record<string, unknown>>; route?: string }[]): void {
  const text = JSON.stringify(rows);
  for (const sentinel of [TRANSCRIPT_MARKER, CHAT_MARKER, UPSTREAM_MARKER, SECRET]) {
    expect(text).not.toContain(sentinel);
  }
  for (const row of rows) {
    expect(row.action).toMatch(/^[a-z_]{1,64}$/);
    if (row.route !== undefined) expect(row.route).not.toContain("?");
    for (const [key, value] of Object.entries(row.metadata ?? {})) {
      expect(key).toMatch(/^[a-z_]{1,32}$/);
      expect(typeof value === "number" || typeof value === "boolean").toBe(true);
    }
  }
}

async function ledgerActions(ledger: AuditLedgerStore, organizationId: string): Promise<string[]> {
  return (await ledger.entriesFor(organizationId)).map((entry) => entry.action);
}

describe("provider egress: invoked rows (route + outcome only, fail-closed)", () => {
  it("emits asr_invoked for a demo provider call with a case, mirrored once in the ledger by eventId", async () => {
    const harness = setup({ demoMode: true });
    const cloud = consentRecord("cloud_processing");
    const record = makeCase([cloud]);
    await storeCase(harness, record);

    const response = await postJson(harness.app, "/v1/asr", {
      consentId: cloud.id,
      languageTag: "hi",
      caseId: record.id,
      fixtureId: "asr-hi-01",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(200);
    expect(harness.platform.map((event) => event.action)).toEqual(["asr_invoked"]);
    expect(harness.platform[0]).toEqual(
      expect.objectContaining({
        actorId: "demo-synthetic-subject",
        organizationId: DEMO_ORGANIZATION_ID,
        caseId: record.id,
        route: "POST /v1/asr",
        metadata: { provider_configured: true, success: true },
      }),
    );
    const entries = await harness.ledger.entriesFor(DEMO_ORGANIZATION_ID);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.eventId).toBe(harness.platform[0]?.id);
    expect(entries[0]?.action).toBe("asr_invoked");
    expectPhiFreeRows(harness.platform);
    expectPhiFreeRows(entries);
  });

  it("emits chat_invoked (demo fallback: provider_configured false) and never the chat text", async () => {
    const harness = setup({ demoMode: true });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]));

    const response = await postJson(harness.app, "/v1/chat", {
      consentId: cloud.id,
      languageTag: "en",
      messages: [{ role: "user", content: CHAT_MARKER }],
    });

    expect(response.status).toBe(200);
    expect(harness.platform).toEqual([
      expect.objectContaining({
        action: "chat_invoked",
        route: "POST /v1/chat",
        metadata: { provider_configured: false, success: true },
      }),
    ]);
    expect(harness.platform[0]?.caseId).toBeUndefined();
    expectPhiFreeRows(harness.platform);
    expectPhiFreeRows(await harness.ledger.entriesFor(DEMO_ORGANIZATION_ID));
  });

  it("emits crew_invoked for a sidecar call and keeps the forwarded transcript out of the audit row", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ findings: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const harness = setup({ demoMode: true, deps: { dirghaCrewUrl: "http://crew.internal", fetch: fetchSpy } });
    const cloud = consentRecord("cloud_processing");
    const record = makeCase([cloud]);
    await storeCase(harness, record);

    const response = await postJson(harness.app, "/v1/crew/run", {
      transcript: TRANSCRIPT_MARKER,
      languageTag: "en",
      consentId: cloud.id,
      caseId: record.id,
    });

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(harness.platform.map((event) => event.action)).toEqual(["crew_invoked"]);
    expect(harness.platform[0]).toEqual(
      expect.objectContaining({
        caseId: record.id,
        route: "POST /v1/crew/run",
        metadata: { provider_configured: true, success: true },
      }),
    );
    expectPhiFreeRows(harness.platform);
  });

  it("fails closed: a throwing sink on chat_invoked returns 500 and no reply text", async () => {
    const harness = setup({ demoMode: true, throwOnAction: "chat_invoked" });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]));

    const response = await postJson(harness.app, "/v1/chat", {
      consentId: cloud.id,
      languageTag: "en",
      messages: [{ role: "user", content: CHAT_MARKER }],
    });

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(CHAT_MARKER);
  });
});

describe("provider egress: failure and consent rows (fail-open, provider not called)", () => {
  it("emits ocr_failed/provider_unconfigured in live mode without a key and calls no provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = setup({ demoMode: false, deps: { fetch: fetchSpy } });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]), "org-a");

    const response = await postJson(
      harness.app,
      "/v1/ocr",
      { consentId: cloud.id, languageTag: "hi", imageBase64: AUDIO_BASE64 },
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.platform.map((event) => event.action)).toEqual(["ocr_failed"]);
    expect(harness.platform[0]?.metadata).toEqual({
      provider_configured: false,
      timeout: false,
      provider_error: false,
      provider_unconfigured: true,
      unsupported_language: false,
      rate_limited: false,
    });
    expect(await ledgerActions(harness.ledger, "org-a")).toEqual(["ocr_failed"]);
    expectPhiFreeRows(harness.platform);
  });

  it("emits asr_failed/unsupported_language before any provider call", async () => {
    const harness = setup({ demoMode: true });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]));

    const response = await postJson(harness.app, "/v1/asr", {
      consentId: cloud.id,
      languageTag: "xx-unknown",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(422);
    expect(harness.platform.map((event) => event.action)).toEqual(["asr_failed"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ unsupported_language: true, provider_error: false, timeout: false }),
    );
  });

  it("emits consent_refused and calls no provider (tts, live with fetch spy)", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = setup({ demoMode: false, deps: { sarvamKey: "synthetic-test-value", fetch: fetchSpy } });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]), "org-a");

    const response = await postJson(
      harness.app,
      "/v1/tts",
      { consentId: createConsentId(), languageTag: "hi", text: "Take one tablet." },
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.platform.map((event) => event.action)).toEqual(["consent_refused"]);
    expect(harness.platform[0]).toEqual(
      expect.objectContaining({
        actorId: SUBJECT,
        organizationId: "org-a",
        route: "POST /v1/tts",
        metadata: { cloud_processing: true },
      }),
    );
    expectPhiFreeRows(harness.platform);
  });

  it("emits consent_refused on /v1/chat without calling the provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = setup({ demoMode: false, deps: { sarvamKey: "synthetic-test-value", fetch: fetchSpy } });
    await storeCase(harness, makeCase([consentRecord("cloud_processing")]), "org-a");

    const response = await postJson(
      harness.app,
      "/v1/chat",
      { consentId: createConsentId(), languageTag: "en", messages: [{ role: "user", content: CHAT_MARKER }] },
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.platform.map((event) => event.action)).toEqual(["consent_refused"]);
    expect(JSON.stringify(harness.platform)).not.toContain(CHAT_MARKER);
  });

  it("emits crew_failed/provider_error on an upstream throw and keeps the upstream body out of the row", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      throw new Error(UPSTREAM_MARKER);
    });
    const harness = setup({ demoMode: true, deps: { dirghaCrewUrl: "http://crew.internal", fetch: fetchSpy } });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]));

    const response = await postJson(harness.app, "/v1/crew/run", {
      transcript: TRANSCRIPT_MARKER,
      languageTag: "en",
      consentId: cloud.id,
    });

    expect(response.status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(harness.platform.map((event) => event.action)).toEqual(["crew_failed"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ provider_error: true, provider_unconfigured: false }),
    );
    expectPhiFreeRows(harness.platform);
    expectPhiFreeRows(await harness.ledger.entriesFor(DEMO_ORGANIZATION_ID));
  });

  it("emits crew_failed/provider_unconfigured when no crew URL is configured, calling nothing", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = setup({ demoMode: true, deps: { fetch: fetchSpy } });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]));

    const response = await postJson(harness.app, "/v1/crew/run", {
      transcript: TRANSCRIPT_MARKER,
      languageTag: "en",
      consentId: cloud.id,
    });

    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.platform.map((event) => event.action)).toEqual(["crew_failed"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ provider_unconfigured: true, provider_configured: false }),
    );
  });

  it("is fail-open for failures: a throwing sink leaves the 503 refusal standing", async () => {
    const harness = setup({ demoMode: false, throwOnAction: "ocr_failed" });
    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud]), "org-a");

    const response = await postJson(
      harness.app,
      "/v1/ocr",
      { consentId: cloud.id, languageTag: "hi", imageBase64: AUDIO_BASE64 },
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );
  });
});

describe("voice provider egress", () => {
  const livekit = { url: "ws://127.0.0.1:1", apiKey: "synthetic-key", apiSecret: "synthetic-secret" };

  function voiceBody(caseId: string, cloudId: string, micId: string): unknown {
    return { caseId, languageTag: "en", consentId: cloudId, microphoneConsentId: micId };
  }

  it("emits voice_failed/provider_unconfigured when LiveKit is not configured", async () => {
    const harness = setup({ demoMode: false });
    const record = makeCase([consentRecord("cloud_processing"), consentRecord("microphone")]);
    await storeCase(harness, record, "org-a");

    const response = await postJson(
      harness.app,
      "/v1/voice/session",
      voiceBody(record.id, record.consents[0]?.id ?? "", record.consents[1]?.id ?? ""),
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(503);
    expect(harness.platform.map((event) => event.action)).toEqual(["voice_failed"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ provider_unconfigured: true, provider_configured: false }),
    );
  });

  it("emits consent_refused (cloud, then microphone) and issues no token", async () => {
    const harness = setup({ demoMode: false, appOptions: { livekit } });
    const mic = consentRecord("microphone");
    const record = makeCase([mic]);
    await storeCase(harness, record, "org-a");

    const cloudRefused = await postJson(
      harness.app,
      "/v1/voice/session",
      voiceBody(record.id, createConsentId(), mic.id),
      authHeaders(["patient"]),
    );
    expect(cloudRefused.status).toBe(403);
    expect(await cloudRefused.text()).not.toContain("token");

    const cloud = consentRecord("cloud_processing");
    await storeCase(harness, makeCase([cloud], { id: record.id }), "org-a");
    const micRefused = await postJson(
      harness.app,
      "/v1/voice/session",
      voiceBody(record.id, cloud.id, createConsentId()),
      authHeaders(["patient"]),
    );
    expect(micRefused.status).toBe(403);

    expect(harness.platform.map((event) => event.action)).toEqual(["consent_refused", "consent_refused"]);
    expect(harness.platform.map((event) => event.metadata)).toEqual([
      { cloud_processing: true },
      { microphone: true },
    ]);
    expect(await ledgerActions(harness.ledger, "org-a")).toEqual(["consent_refused", "consent_refused"]);
  });

  it("emits voice_session_issued on success (ttl metadata only, token never audited)", async () => {
    const harness = setup({ demoMode: false, appOptions: { livekit } });
    const cloud = consentRecord("cloud_processing");
    const mic = consentRecord("microphone");
    const record = makeCase([cloud, mic]);
    await storeCase(harness, record, "org-a");

    const response = await postJson(
      harness.app,
      "/v1/voice/session",
      voiceBody(record.id, cloud.id, mic.id),
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    expect(body.token.length).toBeGreaterThan(0);
    expect(harness.platform.map((event) => event.action)).toEqual(["voice_session_issued"]);
    expect(harness.platform[0]).toEqual(
      expect.objectContaining({
        caseId: record.id,
        route: "POST /v1/voice/session",
        metadata: { ttl_seconds: 600, provider_configured: true },
      }),
    );
    expect(JSON.stringify(harness.platform)).not.toContain(body.token);
    expectPhiFreeRows(await harness.ledger.entriesFor("org-a"));
  });

  it("fails closed on issuance: a throwing sink returns 500 and no token", async () => {
    const harness = setup({ demoMode: false, appOptions: { livekit }, throwOnAction: "voice_session_issued" });
    const cloud = consentRecord("cloud_processing");
    const mic = consentRecord("microphone");
    const record = makeCase([cloud, mic]);
    await storeCase(harness, record, "org-a");

    const response = await postJson(
      harness.app,
      "/v1/voice/session",
      voiceBody(record.id, cloud.id, mic.id),
      authHeaders(["patient"]),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("token");
  });
});

describe("approval refusals and receipt_issued metadata", () => {
  const KEYS = generateSigningKeyPair();

  function prescriptionInput(): Record<string, unknown> {
    return {
      id: createUuidV4(),
      clinicianId: "synthetic-clinician",
      approvedAtISO: NOW_ISO,
      medicineName: "Synthetic Medicine",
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

  it("stamps receipt_issued:true on approve_instruction and mirrors it by eventId", async () => {
    const harness = setup({ demoMode: true });
    const record = makeCase([]);
    await storeCase(harness, record);

    const response = await postJson(harness.app, `/v1/cases/${record.id}/approve`, { prescription: prescriptionInput() });

    expect(response.status).toBe(200);
    const stored = await harness.store.get(record.id);
    const event = stored?.auditEvents.find((item) => item.action === "approve_instruction");
    expect(event?.metadata).toEqual({ receipt_issued: true });
    const entries = await harness.ledger.entriesFor(DEMO_ORGANIZATION_ID);
    expect(entries).toEqual([
      expect.objectContaining({ action: "approve_instruction", eventId: event?.id, caseId: record.id }),
    ]);
    expect(entries[0]?.metadata).toEqual({ receipt_issued: true });
    expect(JSON.stringify(entries)).not.toContain("Synthetic Medicine");
    expect(JSON.stringify(entries)).not.toContain(TRANSCRIPT_MARKER);
  });

  it("emits approval_refused/bad_signature case-bound + mirrored, stores nothing, preserves status", async () => {
    const harness = setup({ demoMode: true, appOptions: { trustedClinicianKeys: [KEYS.publicKeyPem] } });
    const record = makeCase([]);
    await storeCase(harness, record);

    const response = await postJson(harness.app, `/v1/cases/${record.id}/approve`, { prescription: prescriptionInput() });

    expect(response.status).toBe(403);
    const stored = await harness.store.get(record.id);
    expect(stored?.clinicianStatus).toBe("needs_review");
    expect(stored?.prescriptions).toEqual([]);
    const event = stored?.auditEvents.find((item) => item.action === "approval_refused");
    expect(event).toEqual(
      expect.objectContaining({ actorId: "demo-synthetic-subject", caseId: record.id, metadata: { bad_signature: true } }),
    );
    const entries = await harness.ledger.entriesFor(DEMO_ORGANIZATION_ID);
    expect(entries.map((entry) => entry.action)).toEqual(["approval_refused"]);
    expect(entries[0]?.eventId).toBe(event?.id);
    expectPhiFreeRows(entries);
  });

  it("emits approval_refused/incomplete and stays fail-open when the append itself throws", async () => {
    class ThrowingAuditStore extends MemoryCaseStore {
      async appendAudit(): Promise<void> {
        throw new Error("synthetic audit failure");
      }
    }
    const harness = setup({ demoMode: true, store: new ThrowingAuditStore() });
    const record = makeCase([]);
    await harness.store.upsert(record);
    const incomplete = prescriptionInput();
    delete incomplete.dose;

    const response = await postJson(harness.app, `/v1/cases/${record.id}/approve`, { prescription: incomplete });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "incomplete_approval" }) }),
    );
  });
});

describe("research brief lifecycle behind the server guardrail", () => {
  async function researchSetup(
    redFlagState: CaseRecord["redFlagState"],
    options: { throwOnAction?: string } = {},
  ): Promise<{ harness: Harness; record: CaseRecord }> {
    const harness = setup({ demoMode: false, throwOnAction: options.throwOnAction });
    const record = makeCase([consentRecord("cloud_processing")], { redFlagState });
    await storeCase(harness, record, "org-a");
    return { harness, record };
  }

  const brief = (record: CaseRecord, researchConsent: boolean): unknown => ({ caseId: record.id, researchConsent });

  it("released: clinician + consent + cleared red flags compiles, emits created/exported, returns the brief", async () => {
    const { harness, record } = await researchSetup("negative_by_explicit_answer");

    const response = await postJson(harness.app, "/v1/research/briefs", brief(record, true), authHeaders(["clinician"]));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { brief: unknown; decision: string };
    expect(body.decision).toBe("allow");
    expect(body.brief).toBeDefined();
    expect(harness.platform.map((event) => event.action)).toEqual([
      "guardrail_allowed",
      "research_brief_created",
      "research_brief_exported",
    ]);
    expect(harness.platform[1]?.metadata).toEqual({
      research: true,
      clamped: false,
      clinician_review: false,
      withheld: false,
      released: true,
    });
    expect(harness.platform[2]?.metadata).toEqual({ research: true, exported: true, released: true });
    const entries = await harness.ledger.entriesFor("org-a");
    expect(entries.map((entry) => entry.eventId)).toEqual(harness.platform.map((event) => event.id));
    expect(entries.map((entry) => entry.action)).toEqual(harness.platform.map((event) => event.action));
    // The brief (with the transcript) is the response; audit rows never carry it.
    expectPhiFreeRows(harness.platform);
    expectPhiFreeRows(entries);
  });

  it("withheld: a patient caller is held at clinician_review — 202, no brief content, withheld rows", async () => {
    const { harness, record } = await researchSetup("negative_by_explicit_answer");

    const response = await postJson(harness.app, "/v1/research/briefs", brief(record, true), authHeaders(["patient"]));

    expect(response.status).toBe(202);
    const text = await response.text();
    expect(text).not.toContain(TRANSCRIPT_MARKER);
    expect(JSON.parse(text)).toEqual(
      expect.objectContaining({ status: "withheld", decision: "clinician_review" }),
    );
    expect(harness.platform.map((event) => event.action)).toEqual(["guardrail_clinician_review", "research_brief_created"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ clinician_review: true, withheld: true, reason_model_draft_review: true }),
    );
    expect(harness.platform[1]?.metadata).toEqual(
      expect.objectContaining({ clinician_review: true, withheld: true, released: false }),
    );
    // Full reason strings live only in the HTTP response, never in audit rows.
    expect(JSON.stringify(harness.platform)).not.toContain("model_draft_requires_clinician_review");
    expectPhiFreeRows(harness.platform);
    expect(await ledgerActions(harness.ledger, "org-a")).toEqual([
      "guardrail_clinician_review",
      "research_brief_created",
    ]);
  });

  it("withheld on unclear red flags too (reason encoded as a short boolean key)", async () => {
    const { harness, record } = await researchSetup("unclear");

    const response = await postJson(harness.app, "/v1/research/briefs", brief(record, true), authHeaders(["clinician"]));

    expect(response.status).toBe(202);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ clinician_review: true, reason_red_flag_unclear: true }),
    );
    expect(JSON.stringify(harness.platform)).not.toContain("red_flag_unclear_requires_clinician_review");
  });

  it("denied: missing research consent is a 403 guardrail_refused with reason codes in fields", async () => {
    const { harness, record } = await researchSetup("negative_by_explicit_answer");

    const response = await postJson(harness.app, "/v1/research/briefs", brief(record, false), authHeaders(["clinician"]));

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string; fields?: string[] } };
    expect(body.error.code).toBe("guardrail_refused");
    expect(body.error.fields).toContain("research_consent_missing_or_declined");
    expect(harness.platform.map((event) => event.action)).toEqual(["guardrail_refused", "research_brief_refused"]);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ refused: true, reason_research_consent: true }),
    );
    expect(harness.platform[1]?.metadata).toEqual(
      expect.objectContaining({ research: true, refused: true, reason_research_consent: true }),
    );
    expect(JSON.stringify(harness.platform)).not.toContain("research_consent_missing_or_declined");
    expectPhiFreeRows(await harness.ledger.entriesFor("org-a"));
  });

  it("denied on a triggered red flag even for a clinician with consent", async () => {
    const { harness, record } = await researchSetup("triggered");

    const response = await postJson(harness.app, "/v1/research/briefs", brief(record, true), authHeaders(["clinician"]));

    expect(response.status).toBe(403);
    expect(harness.platform[0]?.metadata).toEqual(
      expect.objectContaining({ refused: true, reason_red_flag_triggered: true }),
    );
  });

  it("leaves no audit row on a cross-tenant probe (victim chain untouched)", async () => {
    const { harness, record } = await researchSetup("negative_by_explicit_answer");

    const response = await postJson(
      harness.app,
      "/v1/research/briefs",
      brief(record, true),
      authHeaders(["clinician"], "org-b"),
    );

    expect(response.status).toBe(403);
    expect(harness.platform).toEqual([]);
    expect(await harness.ledger.entriesFor("org-a")).toEqual([]);
    expect(await harness.ledger.entriesFor("org-b")).toEqual([]);
  });

  it("is fail-open when denied (403 stands) and fail-closed when released (500, no brief)", async () => {
    const denied = await researchSetup("negative_by_explicit_answer", { throwOnAction: "guardrail_refused" });
    const deniedResponse = await postJson(
      denied.harness.app,
      "/v1/research/briefs",
      brief(denied.record, false),
      authHeaders(["clinician"]),
    );
    expect(deniedResponse.status).toBe(403);

    const released = await researchSetup("negative_by_explicit_answer", { throwOnAction: "guardrail_allowed" });
    const releasedResponse = await postJson(
      released.harness.app,
      "/v1/research/briefs",
      brief(released.record, true),
      authHeaders(["clinician"]),
    );
    expect(releasedResponse.status).toBe(500);
    expect(await releasedResponse.text()).not.toContain(TRANSCRIPT_MARKER);
  });

  it("rejects a malformed body with no audit row", async () => {
    const { harness, record } = await researchSetup("negative_by_explicit_answer");

    const response = await postJson(harness.app, "/v1/research/briefs", { caseId: record.id }, authHeaders(["clinician"]));

    expect(response.status).toBe(400);
    expect(harness.platform).toEqual([]);
  });
});

describe("guardrail reason vocabulary", () => {
  it("keeps every mapped metadata key inside the 32-char grammar", () => {
    for (const key of Object.values(GUARDRAIL_REASON_METADATA_KEYS)) {
      expect(key).toMatch(/^[a-z_]{1,32}$/);
    }
  });

  it("collapses unmapped reasons to reason_other plus the count", () => {
    expect(guardrailReasonMetadata(["some_future_reason"], { refused: true })).toEqual({
      refused: true,
      reason_count: 1,
      reason_other: true,
    });
  });
});

describe("KMS refusal rows", () => {
  class StubKms implements KmsKeyProvider {
    constructor(private readonly active: boolean) {}
    async isKeyActive(): Promise<boolean> {
      return this.active;
    }
    async encryptDataKey(_keyId: string, plaintextKey: Buffer): Promise<Buffer> {
      return plaintextKey;
    }
    async decryptDataKey(_keyId: string, encryptedKey: Buffer): Promise<Buffer> {
      return encryptedKey;
    }
  }

  it("reports encrypt_denied/decrypt_denied kinds only (never a key id) and stays fail-open", async () => {
    const kinds: string[] = [];
    const manager = new CmekManager(new StubKms(false), (kind) => {
      kinds.push(kind);
    });
    await expect(manager.encrypt("synthetic-key-id", "synthetic")).rejects.toBeInstanceOf(ApiError);
    await expect(
      manager.decrypt({
        keyId: "synthetic-key-id",
        encryptedDataKey: "eA",
        iv: "eA",
        ciphertext: "eA",
        tag: "eA",
        algorithm: "AES-256-GCM",
      }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(kinds).toEqual(["encrypt_denied", "decrypt_denied"]);
    expect(JSON.stringify(kinds)).not.toContain("synthetic-key-id");

    const throwing = new CmekManager(new StubKms(false), () => {
      throw new Error("synthetic sink failure");
    });
    await expect(throwing.encrypt("synthetic-key-id", "synthetic")).rejects.toBeInstanceOf(ApiError);
  });

  it("wires CMEK refusals into the platform sink + sentinel ledger partition via createApp", async () => {
    const harness = setup({
      demoMode: false,
      deps: { kms: new StubKms(false), cmekKeyId: "key-primary" },
    });
    const helper = getCmekHelper(harness.app);
    expect(helper).toBeDefined();
    await expect(helper?.encrypt(randomBytes(8))).rejects.toBeInstanceOf(ApiError);

    expect(harness.platform.map((event) => event.action)).toEqual(["kms_key_unavailable"]);
    expect(harness.platform[0]).toEqual(
      expect.objectContaining({
        actorType: "system",
        actorId: "sancho-cmek",
        metadata: { encrypt_denied: true, decrypt_denied: false },
      }),
    );
    expect(harness.platform[0]?.organizationId).toBeUndefined();
    const entries = await harness.ledger.entriesFor(UNAUTHENTICATED_TENANT_ID);
    expect(entries.map((entry) => entry.action)).toEqual(["kms_key_unavailable"]);
    expect(auditLedgerFor(harness.app)).toBe(harness.ledger);
    expect(JSON.stringify(entries)).not.toContain("key-primary");
  });
});

describe("config/KMS startup rows", () => {
  const posture = {
    demoMode: false,
    cmekEnabled: true,
    caseStore: "postgres" as const,
    databaseUrlPresent: true,
    sarvamKeyPresent: false,
    whisperKeyPresent: false,
    wisprflowKeyPresent: true,
    geminiKeyPresent: false,
    authJwtSecretPresent: true,
    dirghaCrewUrlPresent: false,
  };

  it("boot_refused lines carry only the fixed field allowlist and boolean metadata", () => {
    const line = bootRefusedLogLine("cmek_provider_missing", { cmek_enabled: true, kms_unavailable: true });
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      "action",
      "actor_id",
      "actor_type",
      "metadata",
      "outcome",
      "reason_code",
    ]);
    expect(parsed).toEqual(
      expect.objectContaining({ action: "boot_refused", outcome: "refused", reason_code: "cmek_provider_missing" }),
    );
    expect(parsed.metadata).toEqual({ cmek_enabled: true, kms_unavailable: true });
  });

  it("config_applied metadata is the exhaustive boolean posture vocabulary", () => {
    expect(configAppliedMetadata(posture)).toEqual({
      demo_mode: false,
      cmek_enabled: true,
      json_store: false,
      memory_store: false,
      sqlite_store: false,
      postgres_store: true,
      database_url_present: true,
      sarvam_key_present: false,
      whisper_key_present: false,
      wisprflow_key_present: true,
      gemini_key_present: false,
      auth_secret_present: true,
      crew_url_present: false,
    });
  });

  it("emitConfigApplied appends to the sentinel partition and fails open on a throwing ledger", async () => {
    const ledger = new InMemoryAuditLedgerStore();
    await expect(emitConfigApplied(ledger, () => NOW_MS, posture)).resolves.toBe(true);
    const entries = await ledger.entriesFor(UNAUTHENTICATED_TENANT_ID);
    expect(entries).toEqual([
      expect.objectContaining({
        action: "config_applied",
        actorType: "system",
        actorId: "sancho-server",
        atISO: NOW_ISO,
      }),
    ]);

    const throwing: AuditLedgerStore = {
      append: async () => {
        throw new Error("synthetic ledger failure");
      },
      entriesFor: async () => [],
      verify: async () => ({ ok: true, organizationId: UNAUTHENTICATED_TENANT_ID, count: 0, headHash: "0".repeat(64) }),
    };
    await expect(emitConfigApplied(throwing, () => NOW_MS, posture)).resolves.toBe(false);
  });
});

describe("SCIM is descoped (step 11): provisioning routes gone, no catalogue rows", () => {
  it("answers 404 for provisioning writes and emits no scim_* audit row", async () => {
    const harness = setup({ demoMode: false });

    const response = await postJson(
      harness.app,
      "/v1/scim/v2/Users",
      {
        userName: "dr.synthetic@hospital.org",
        emails: [{ value: "dr.synthetic@hospital.org", primary: true, type: "work" }],
        roles: [{ value: "clinician", primary: true }],
        active: true,
      },
      authHeaders(["org_admin"]),
    );

    expect(response.status).toBe(404);
    expect(harness.platform.filter((event) => event.action.startsWith("scim"))).toEqual([]);
    expect((await harness.ledger.entriesFor("org-a")).filter((entry) => entry.action.startsWith("scim"))).toEqual([]);
    expect(JSON.stringify(harness.platform)).not.toContain("dr.synthetic@hospital.org");
  });
});
