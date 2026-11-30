import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const at = (minute: number): string => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();

function makeCase(minute = 0): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: at(minute),
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      {
        id: createConsentId(),
        kind: "cloud_processing",
        granted: true,
        recordedAtISO: at(0),
        language: "en",
      },
    ],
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

function prescriptionInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    clinicianId: "synthetic-clinician",
    approvedAtISO: at(5),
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
    ...overrides,
  };
}

function setup(): { app: ReturnType<typeof createApp>; store: MemoryCaseStore } {
  const store = new MemoryCaseStore();
  return {
    app: createApp({ demoMode: true }, { store, now: () => Date.parse("2026-11-30T12:00:00.000Z") }),
    store,
  };
}

function post(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

describe("POST /v1/cases", () => {
  it("returns 201 for a new case and 200 when the same ID is posted again", async () => {
    const { app } = setup();
    const record = makeCase();

    expect((await app.request("/v1/cases", post(record))).status).toBe(201);
    expect((await app.request("/v1/cases", post(record))).status).toBe(200);
  });

  it("accepts the case ID as the idempotency key and rejects a different key", async () => {
    const { app } = setup();
    const record = makeCase();
    expect((await app.request("/v1/cases", { ...post(record), headers: { "content-type": "application/json", "Idempotency-Key": record.id } })).status).toBe(201);
    const mismatch = await app.request("/v1/cases", { ...post(record), headers: { "content-type": "application/json", "Idempotency-Key": createCaseId() } });
    expect(mismatch.status).toBe(400);
  });

  it("refuses an invalid case with schema paths only, never the values", async () => {
    const { app, store } = setup();
    const response = await app.request(
      "/v1/cases",
      post({ ...makeCase(), clinicianStatus: "SYNTHETIC-MARKER-VALUE" }),
    );

    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain('"fields":["clinicianStatus"]');
    expect(text).not.toContain("SYNTHETIC-MARKER-VALUE");
    await expect(store.list({ limit: 20 })).resolves.toEqual({ items: [] });
  });

  it("refuses a body that is not JSON", async () => {
    const { app } = setup();
    const response = await app.request("/v1/cases", { method: "POST", body: "{not json" });

    expect(response.status).toBe(400);
  });
});

describe("GET /v1/cases", () => {
  it("returns a stored case, 404 for an unknown ID, and 400 for a path ID that is not a UUID", async () => {
    const { app } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));

    expect(await (await app.request(`/v1/cases/${record.id}`)).json()).toEqual(record);
    expect((await app.request(`/v1/cases/${createCaseId()}`)).status).toBe(404);
    expect((await app.request("/v1/cases/not-a-uuid")).status).toBe(400);
  });

  it("returns a review queue filtered by status and rejects unknown query keys and values", async () => {
    const { app } = setup();
    await app.request("/v1/cases", post(makeCase(1)));
    await app.request("/v1/cases", post({ ...makeCase(2), clinicianStatus: "approved" }));

    const queue = await (await app.request("/v1/cases?status=needs_review")).json();
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0].clinicianStatus).toBe("needs_review");

    const unknownKey = await app.request("/v1/cases?owner=someone");
    expect(unknownKey.status).toBe(400);
    expect(await unknownKey.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request", fields: ["query"] }) }),
    );

    const unknownStatus = await app.request("/v1/cases?status=routine");
    expect(unknownStatus.status).toBe(400);
  });
});

describe("POST /v1/cases/:id/approve", () => {
  it("creates the approved instruction, stores the prescription and records one audit event", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));
    const input = prescriptionInput();

    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: input }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.objectContaining({ prescriptionId: input.id, medicineName: "Synthetic Medicine" }));
    const stored = await store.get(record.id);
    expect(stored?.prescriptions).toHaveLength(1);
    expect(stored?.clinicianStatus).toBe("approved");
    expect(stored?.auditEvents).toEqual([
      expect.objectContaining({
        actorType: "clinician",
        actorId: "demo-synthetic-subject",
        action: "approve_instruction",
        atISO: "2026-11-30T12:00:00.000Z",
      }),
    ]);
  });

  it("returns 422 with the missing field names and appends nothing when the prescription is incomplete", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));
    const input = prescriptionInput();
    delete input.dose;

    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: input }));

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: {
        code: "incomplete_approval",
        message: "The prescription is missing fields needed for approval.",
        fields: ["dose"],
      },
    });
    const stored = await store.get(record.id);
    expect(stored?.prescriptions).toEqual([]);
    expect(stored?.auditEvents).toEqual([]);
  });

  it("refuses a machine draft that a clinician has not acknowledged", async () => {
    const { app } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));

    const response = await app.request(
      `/v1/cases/${record.id}/approve`,
      post({ prescription: prescriptionInput({ instructionReview: "machine_draft" }) }),
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ fields: ["instructionReview"] }) }),
    );
  });

  it("returns 404 for an unknown case and 400 when the prescription is missing", async () => {
    const { app } = setup();

    expect((await app.request(`/v1/cases/${createCaseId()}/approve`, post({ prescription: prescriptionInput() }))).status).toBe(404);

    const record = makeCase();
    await app.request("/v1/cases", post(record));
    const missing = await app.request(`/v1/cases/${record.id}/approve`, post({}));
    expect(missing.status).toBe(400);
  });
});
