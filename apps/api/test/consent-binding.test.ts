import { createCaseId, createConsentId, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { SERVER_CONSENT_TTL_MS } from "../src/routes/cases.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const EXPIRES_ISO = new Date(NOW + SERVER_CONSENT_TTL_MS).toISOString();

function headers(subjectId = "patient-a"): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId: "org-a", subjectId, roles: ["patient"] })}`,
  };
}

function consent(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    id: createConsentId(),
    kind: "cloud_processing",
    granted: true,
    recordedAtISO: "2026-11-18T10:00:00.000Z",
    language: "en",
    ...overrides,
  };
}

function makeCase(consents: readonly ConsentRecord[], id: string = createCaseId()): CaseRecord {
  return {
    id,
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [...consents],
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

function liveSetup(): { app: ReturnType<typeof createApp>; store: MemoryCaseStore } {
  const store = new MemoryCaseStore();
  // R2: a synthetic chat provider is configured so the own-subject chat below
  // exercises consent binding, not the provider_unconfigured fail-closed path
  // (covered in chat-guardrail.test.ts). The guard degrades this case to the
  // labelled scripted reply, so the fetch stub is not expected to be called.
  const fetchStub = vi.fn<typeof fetch>(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: "SYNTHETIC-LIVE-REPLY" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  return {
    app: createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store, now: () => NOW, openrouterKey: "synthetic-openrouter-key", fetch: fetchStub },
    ),
    store,
  };
}

async function postCase(
  app: ReturnType<typeof createApp>,
  record: CaseRecord,
  subjectId?: string,
): Promise<Response> {
  return app.request("/v1/cases", { method: "POST", headers: headers(subjectId), body: JSON.stringify(record) });
}

async function chat(
  app: ReturnType<typeof createApp>,
  body: Record<string, unknown>,
  subjectId?: string,
): Promise<Response> {
  return app.request("/v1/chat", { method: "POST", headers: headers(subjectId), body: JSON.stringify(body) });
}

describe("F-02 live case upsert: server-bound consent fields", () => {
  it("rejects a forged cloud provider and stores nothing", async () => {
    const { app, store } = liveSetup();
    for (const cloudProvider of ["DEMO_MODE", "evil-provider"]) {
      const record = makeCase([consent({ cloudProvider })]);
      const response = await postCase(app, record);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request", fields: ["consents"] }) }),
      );
      expect(await store.get(record.id)).toBeUndefined();
    }
  });

  it("rejects a consent claiming another subject and stores nothing", async () => {
    const { app, store } = liveSetup();
    const record = makeCase([consent({ subjectId: "patient-b" })]);
    const response = await postCase(app, record, "patient-a");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request", fields: ["consents"] }) }),
    );
    expect(await store.get(record.id)).toBeUndefined();
  });

  it("overwrites a forged expiry and backdated timestamp with server-derived values", async () => {
    const { app, store } = liveSetup();
    const record = makeCase([
      consent({
        recordedAtISO: "2020-01-01T00:00:00.000Z",
        expiresAtISO: "2999-01-01T00:00:00.000Z",
        withdrawnAtISO: "2021-01-01T00:00:00.000Z",
      }),
    ]);
    const response = await postCase(app, record, "patient-a");
    expect(response.status).toBe(201);
    const body = (await response.json()) as CaseRecord;
    expect(body.consents[0]).toEqual({
      id: record.consents[0]?.id,
      kind: "cloud_processing",
      granted: true,
      language: "en",
      recordedAtISO: NOW_ISO,
      cloudProvider: "sarvam",
      subjectId: "patient-a",
      expiresAtISO: EXPIRES_ISO,
    });
    expect((await store.get(record.id))?.consents).toEqual(body.consents);
  });

  it("stamps a declined consent with the server withdrawal time", async () => {
    const { app, store } = liveSetup();
    const record = makeCase([consent({ granted: false, withdrawnAtISO: "2999-01-01T00:00:00.000Z" })]);
    expect((await postCase(app, record)).status).toBe(201);
    const stored = (await store.get(record.id))?.consents[0];
    expect(stored?.granted).toBe(false);
    expect(stored?.withdrawnAtISO).toBe(NOW_ISO);
  });

  it("preserves server-bound fields on a legitimate re-post and refuses to flip a stored consent", async () => {
    const { app, store } = liveSetup();
    const declined = consent({ granted: false });
    const record = makeCase([declined]);
    expect((await postCase(app, record)).status).toBe(201);
    const firstStored = (await store.get(record.id))?.consents[0];

    // Re-posting the client's original (unstamped) copy is idempotent: server-bound fields stay as first stamped.
    expect((await postCase(app, record)).status).toBe(200);
    expect((await store.get(record.id))?.consents[0]).toEqual(firstStored);

    const flipped = makeCase([{ ...declined, granted: true }], record.id);
    const response = await postCase(app, flipped);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "conflict" }) }),
    );
    expect((await store.get(record.id))?.consents[0]?.granted).toBe(false);
  });
});

describe("F-02 consent use: case and subject binding", () => {
  it("refuses another subject's consent on /v1/chat and allows the stamped subject", async () => {
    const { app, store } = liveSetup();
    const record = makeCase([consent()]);
    const consentId = record.consents[0]?.id ?? "";
    expect((await postCase(app, record, "patient-a")).status).toBe(201);

    const crossSubject = await chat(
      app,
      { consentId, caseId: record.id, languageTag: "en", messages: [{ role: "user", content: "Synthetic" }] },
      "patient-b",
    );
    expect(crossSubject.status).toBe(403);
    expect(await crossSubject.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(await store.provenanceFor(record.id)).toEqual([]);

    const own = await chat(
      app,
      { consentId, caseId: record.id, languageTag: "en", messages: [{ role: "user", content: "Synthetic" }] },
      "patient-a",
    );
    expect(own.status).toBe(200);
    expect(await store.provenanceFor(record.id)).toHaveLength(1);
  });

  it("refuses a consent recorded on case A when the chat names case B", async () => {
    const { app, store } = liveSetup();
    const caseA = makeCase([consent()]);
    const caseB = makeCase([]);
    expect((await postCase(app, caseA, "patient-a")).status).toBe(201);
    expect((await postCase(app, caseB, "patient-a")).status).toBe(201);

    const response = await chat(
      app,
      {
        consentId: caseA.consents[0]?.id,
        caseId: caseB.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Synthetic" }],
      },
      "patient-a",
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(await store.provenanceFor(caseB.id)).toEqual([]);
  });

  it("refuses an expired, withdrawn or future-dated consent at the store boundary", async () => {
    const store = new MemoryCaseStore();
    const cases: readonly (readonly [ConsentRecord, boolean])[] = [
      [consent({ expiresAtISO: "2026-01-01T00:00:00.000Z", recordedAtISO: "2025-12-01T00:00:00.000Z" }), false],
      [consent({ withdrawnAtISO: "2026-11-19T00:00:00.000Z" }), false],
      [consent({ recordedAtISO: "2027-01-01T00:00:00.000Z" }), false],
      [consent({ expiresAtISO: EXPIRES_ISO }), true],
    ];
    for (const [recordConsent, expected] of cases) {
      await store.upsert(makeCase([recordConsent]));
      expect(await store.hasCloudConsent(recordConsent.id, undefined, { now: NOW })).toBe(expected);
    }
  });
});

describe("F-02 demo flow unchanged", () => {
  it("passes demo consents through unstamped and still serves chat", async () => {
    const store = new MemoryCaseStore();
    const app = createApp({ demoMode: true }, { store, now: () => NOW });
    const record = makeCase([consent({ cloudProvider: "DEMO_MODE" })]);
    const created = await app.request("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
    });
    expect(created.status).toBe(201);
    // P0-2 integration: the server still derives redFlagState in demo mode (`not_screened` -> `unclear` with no
    // answers); only the consent passthrough is unchanged from F-02.
    const expected = { ...record, redFlagState: "unclear" };
    // E5 audit emission appends case_created/consent_granted on create; the record otherwise echoes expected.
    const createdBody = await created.json();
    expect(createdBody.auditEvents.map((event: { action: string }) => event.action)).toEqual([
      "case_created",
      "consent_granted",
    ]);
    expect({ ...createdBody, auditEvents: [] }).toEqual({ ...expected, auditEvents: [] });
    const fetched = await (await app.request(`/v1/cases/${record.id}`)).json();
    expect({ ...fetched, auditEvents: [] }).toEqual({ ...expected, auditEvents: [] });

    const response = await app.request("/v1/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        consentId: record.consents[0]?.id,
        caseId: record.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Synthetic" }],
      }),
    });
    expect(response.status).toBe(200);
  });
});
