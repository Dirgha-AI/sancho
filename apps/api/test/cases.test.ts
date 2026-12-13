import { generateKeyPairSync } from "node:crypto";
import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { createReceipt, generateSigningKeyPair, verifyReceipt, verifyReceiptBinding } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  APPROVAL_RECEIPT_POLICY,
  approvalReceiptPayload,
  issueApprovalReceipt,
  signingKeyPairFromPrivateKeyPem,
} from "../src/governance/receipt-issuance.js";
import { signJwtForTests } from "../src/middleware/auth.js";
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

    // P0-2: `not_screened` is a placeholder, not a claim; the server stores its derived state (`unclear`
    // for a case with no answers) instead of the client-sent value. The server also appends its own audit
    // events on create (E5 PR1); everything else echoes the record.
    const received = await (await app.request(`/v1/cases/${record.id}`)).json();
    expect(received.auditEvents.map((event: { action: string }) => event.action)).toEqual([
      "case_created",
      "consent_granted",
    ]);
    expect({ ...received, auditEvents: [] }).toEqual({ ...record, redFlagState: "unclear", auditEvents: [] });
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
    expect(stored?.auditEvents).toHaveLength(3);
    expect(stored?.auditEvents).toContainEqual(
      expect.objectContaining({
        actorType: "clinician",
        actorId: "demo-synthetic-subject",
        action: "approve_instruction",
        atISO: "2026-11-30T12:00:00.000Z",
      }),
    );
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
    // Create/consent emission already happened; a refused approval now adds
    // an `approval_refused` row (E5 PR3) but stores no prescription.
    expect(stored?.auditEvents.map((event) => event.action)).toEqual([
      "case_created",
      "consent_granted",
      "approval_refused",
    ]);
    expect(stored?.auditEvents.at(-1)?.metadata).toEqual({ incomplete: true });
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

describe("receipt signing key derivation", () => {
  it("derives the matching public key from a private key, including the literal-newline form", () => {
    const pair = generateSigningKeyPair();

    const derived = signingKeyPairFromPrivateKeyPem(pair.privateKeyPem);
    expect(derived.publicKeyPem).toBe(pair.publicKeyPem);

    const escaped = signingKeyPairFromPrivateKeyPem(pair.privateKeyPem.replaceAll("\n", "\\n"));
    expect(escaped.publicKeyPem).toBe(pair.publicKeyPem);

    const prescription = {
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
      instructionReview: "reviewed" as const,
      acknowledgedUnreviewed: false,
    };
    const signed = issueApprovalReceipt({
      receiptId: createUuidV4(),
      caseId: createCaseId(),
      prescription,
      keys: derived,
    });
    expect(verifyReceipt(signed)).toBe(true);
  });

  it("refuses a non-Ed25519 key instead of issuing receipts that cannot verify", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    expect(() => signingKeyPairFromPrivateKeyPem(privateKey)).toThrowError("receipt signing key must be Ed25519");
  });
});

describe("approval receipts", () => {
  it("returns a verifiable SignedReceipt on approve and serves the same receipt from GET", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));

    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: prescriptionInput() }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(Object.keys(body.receipt.receipt).sort()).toEqual(
      ["action", "actor", "payloadHash", "policyDigest", "receiptId", "timestamp", "verdict"].sort(),
    );
    expect(body.receipt.receipt).toEqual(
      expect.objectContaining({
        action: "approve_instruction",
        verdict: "ALLOW",
        timestamp: body.approvedAtISO,
        actor: { type: "clinician", id: "demo-synthetic-subject" },
      }),
    );
    expect(verifyReceipt(body.receipt)).toBe(true);

    const stored = await store.get(record.id);
    expect(stored?.prescriptions).toHaveLength(1);
    const prescription = stored?.prescriptions[0];
    if (prescription === undefined) throw new Error("stored prescription is missing");
    expect(body.receipt.receipt.receiptId).toBe(
      stored?.auditEvents.find((event) => event.action === "approve_instruction")?.id,
    );
    expect(
      verifyReceiptBinding(body.receipt, approvalReceiptPayload(record.id, prescription), APPROVAL_RECEIPT_POLICY),
    ).toBe(true);
    await expect(store.receiptFor(record.id)).resolves.toEqual(body.receipt);

    const fetched = await app.request(`/v1/cases/${record.id}/receipt`);
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toEqual(body.receipt);
  });

  it("returns 404 before approval and for an unknown case, and 400 for a non-UUID id", async () => {
    const { app } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));

    const unapproved = await app.request(`/v1/cases/${record.id}/receipt`);
    expect(unapproved.status).toBe(404);
    expect(await unapproved.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "not_found" }) }),
    );
    expect((await app.request(`/v1/cases/${createCaseId()}/receipt`)).status).toBe(404);
    expect((await app.request("/v1/cases/not-a-uuid/receipt")).status).toBe(400);
  });

  it("serves the receipt of the latest approval after a second approval", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));
    const input = prescriptionInput();

    const first = await (await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: input }))).json();
    const second = await (await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: input }))).json();

    expect(second.receipt.receipt.receiptId).not.toBe(first.receipt.receipt.receiptId);
    const storedEvents = (await store.get(record.id))?.auditEvents ?? [];
    expect(second.receipt.receipt.receiptId).toBe(
      [...storedEvents].reverse().find((event) => event.action === "approve_instruction")?.id,
    );
    expect(verifyReceipt(second.receipt)).toBe(true);
    expect(await (await app.request(`/v1/cases/${record.id}/receipt`)).json()).toEqual(second.receipt);
  });

  it("issues no receipt when the approval is incomplete", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await app.request("/v1/cases", post(record));
    const input = prescriptionInput();
    delete input.dose;

    expect((await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: input }))).status).toBe(422);
    await expect(store.receiptFor(record.id)).resolves.toBeUndefined();
    expect((await app.request(`/v1/cases/${record.id}/receipt`)).status).toBe(404);
  });

  it("isolates receipts by tenant in live mode", async () => {
    const secret = "synthetic-jwt-secret-0123456789abcdef";
    const token = (organizationId: string): string =>
      signJwtForTests({ secret, organizationId, roles: ["clinician"] });
    const headers = (organizationId: string): HeadersInit => ({
      "content-type": "application/json",
      authorization: `Bearer ${token(organizationId)}`,
    });
    const store = new MemoryCaseStore();
    // R3: live approvals must be signed — pin a synthetic clinician key and sign the payload.
    const clinicianKeys = generateSigningKeyPair();
    const app = createApp(
      { demoMode: false, jwtSecret: secret, trustedClinicianKeys: [clinicianKeys.publicKeyPem] },
      { store, now: () => Date.parse("2026-11-30T12:00:00.000Z") },
    );
    const record = makeCase();
    expect((await app.request("/v1/cases", { method: "POST", headers: headers("org-a"), body: JSON.stringify(record) })).status).toBe(201);
    const prescription = prescriptionInput();
    const signature = createReceipt(
      {
        receiptId: createUuidV4(),
        timestamp: "2026-11-30T12:00:00.000Z",
        actor: { type: "clinician", id: "synthetic-clinician" },
        action: "approve_instruction",
        payload: { caseId: record.id, prescription },
        policy: { name: "lokahi", version: 1, rule: "14" },
        verdict: "ALLOW",
      },
      clinicianKeys,
    );
    const approved = await app.request(`/v1/cases/${record.id}/approve`, {
      method: "POST",
      headers: headers("org-a"),
      body: JSON.stringify({ prescription, signature }),
    });
    expect(approved.status).toBe(200);
    const receipt = (await approved.json()).receipt;

    const own = await app.request(`/v1/cases/${record.id}/receipt`, { headers: headers("org-a") });
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual(receipt);

    const cross = await app.request(`/v1/cases/${record.id}/receipt`, { headers: headers("org-b") });
    expect(cross.status).toBe(403);
    expect(await cross.text()).not.toContain(receipt.signature);
  });
});
