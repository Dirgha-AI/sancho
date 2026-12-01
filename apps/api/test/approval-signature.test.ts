import { createUuidV4 } from "@sancho/core";
import { createReceipt, generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const AT = "2026-11-30T12:00:00.000Z";
const POLICY = { name: "lokahi", version: 1, rule: "14" };
const KEYS = generateSigningKeyPair();

function prescriptionInput(): Record<string, unknown> {
  return {
    id: createUuidV4(),
    clinicianId: "synthetic-clinician",
    approvedAtISO: AT,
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

function sign(caseId: string, prescription: Record<string, unknown>, keys = KEYS) {
  return createReceipt(
    {
      receiptId: createUuidV4(),
      timestamp: AT,
      actor: { type: "clinician", id: "synthetic-clinician" },
      action: "approve_instruction",
      payload: { caseId, prescription },
      policy: POLICY,
      verdict: "ALLOW",
    },
    keys,
  );
}

function post(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function setup(trustedClinicianKeys: readonly string[]) {
  const store = new MemoryCaseStore();
  const record = makeSyntheticCase();
  await store.upsert(record);
  const app = createApp({ demoMode: true, trustedClinicianKeys }, { store, now: () => Date.parse(AT) });
  return { app, record };
}

describe("POST /v1/cases/:id/approve — governed approval", () => {
  it("accepts an approval signed by a trusted clinician key", async () => {
    const { app, record } = await setup([KEYS.publicKeyPem]);
    const prescription = prescriptionInput();
    const response = await app.request(
      `/v1/cases/${record.id}/approve`,
      post({ prescription, signature: sign(record.id, prescription) }),
    );
    expect(response.status).toBe(200);
  });

  it("refuses an approval with the signature stripped", async () => {
    const { app, record } = await setup([KEYS.publicKeyPem]);
    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: prescriptionInput() }));
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("approval_signature_invalid");
  });

  it("refuses an approval whose payload changed after signing", async () => {
    const { app, record } = await setup([KEYS.publicKeyPem]);
    const signed = prescriptionInput();
    const signature = sign(record.id, signed);
    const changed = { ...signed, dose: "2 tablets" };
    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: changed, signature }));
    expect(response.status).toBe(403);
  });

  it("refuses an approval signed by an untrusted key", async () => {
    const { app, record } = await setup([KEYS.publicKeyPem]);
    const other = generateSigningKeyPair();
    const prescription = prescriptionInput();
    const response = await app.request(
      `/v1/cases/${record.id}/approve`,
      post({ prescription, signature: sign(record.id, prescription, other) }),
    );
    expect(response.status).toBe(403);
  });

  it("refuses an approval signed for a different case", async () => {
    const { app, record } = await setup([KEYS.publicKeyPem]);
    const prescription = prescriptionInput();
    const response = await app.request(
      `/v1/cases/${record.id}/approve`,
      post({ prescription, signature: sign(createUuidV4(), prescription) }),
    );
    expect(response.status).toBe(403);
  });

  it("still works without trusted keys configured (demo path)", async () => {
    const { app, record } = await setup([]);
    const response = await app.request(`/v1/cases/${record.id}/approve`, post({ prescription: prescriptionInput() }));
    expect(response.status).toBe(200);
  });
});
