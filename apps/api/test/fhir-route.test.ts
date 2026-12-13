import { createUuidV4, type CaseRecord, type FhirR4Bundle, type TenantRole } from "@sancho/core";
import { createReceipt, generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const clinicianId = "3f2b8c1e-6a4d-4e2b-9c7f-1a2b3c4d5e6f";

function authorization(roles: readonly TenantRole[] = ["patient"]): string {
  return `Bearer ${signJwtForTests({ secret: SECRET, roles })}`;
}

function resources(bundle: FhirR4Bundle, type: string) {
  return bundle.entry.map((entry) => entry.resource).filter((resource) => resource.resourceType === type);
}

async function exportedCase(record: CaseRecord): Promise<FhirR4Bundle> {
  const store = new MemoryCaseStore();
  await store.upsert(record, "org-a");
  const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store });
  const response = await app.request(`/v1/cases/${record.id}/fhir`, {
    headers: { authorization: authorization(["clinician"]) },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/fhir+json");
  return (await response.json()) as FhirR4Bundle;
}

describe("GET /v1/cases/:id/fhir", () => {
  it("exports an authorized case as a FHIR R4 document bundle", async () => {
    const record = makeSyntheticCase();
    const bundle = await exportedCase(record);

    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("document");
    expect(bundle.entry[0]?.resource.resourceType).toBe("Composition");
    expect(resources(bundle, "Patient")).toHaveLength(1);
    expect(resources(bundle, "MedicationRequest")).toHaveLength(0);
    expect(JSON.stringify(bundle)).not.toContain(clinicianId);
  });

  it("requires the export role and never leaks an unapproved draft medication", async () => {
    const store = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await store.upsert(record, "org-a");
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store });

    const denied = await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: { authorization: authorization(["support_readonly"]) },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "tenant_access_denied" } });

    const unapproved = await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: { authorization: authorization(["clinician"]) },
    });
    expect(resources((await unapproved.json()) as FhirR4Bundle, "MedicationRequest")).toEqual([]);
  });

  it("adds medication only after the clinician approval endpoint records a matching audit event", async () => {
    const store = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await store.upsert(record, "org-a");
    // R3: live approvals must be signed — pin a synthetic clinician key.
    const clinicianKeys = generateSigningKeyPair();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, trustedClinicianKeys: [clinicianKeys.publicKeyPem] },
      { store },
    );
    const prescription = {
      id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      clinicianId,
      approvedAtISO: "2026-11-18T10:05:00.000Z",
      medicineName: "Synthetic Medicine",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "once a day",
      duration: "5 days",
      schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 5 },
      patientLanguage: "en",
      instructionText: "Take one tablet every morning after food.",
      instructionReview: "reviewed",
      acknowledgedUnreviewed: false,
    };
    const signature = createReceipt(
      {
        receiptId: createUuidV4(),
        timestamp: prescription.approvedAtISO,
        actor: { type: "clinician", id: clinicianId },
        action: "approve_instruction",
        payload: { caseId: record.id, prescription },
        policy: { name: "lokahi", version: 1, rule: "14" },
        verdict: "ALLOW",
      },
      clinicianKeys,
    );
    const approval = await app.request(`/v1/cases/${record.id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: authorization(["clinician"]) },
      body: JSON.stringify({ clinicianId, prescription, signature }),
    });
    expect(approval.status).toBe(200);

    const response = await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: { authorization: authorization(["clinician"]) },
    });
    const bundle = (await response.json()) as FhirR4Bundle;
    expect(resources(bundle, "MedicationRequest")).toEqual([
      expect.objectContaining({
        resourceType: "MedicationRequest",
        medicationCodeableConcept: expect.objectContaining({ text: "Synthetic Medicine 500 mg" }),
        dosageInstruction: [
          expect.objectContaining({
            patientInstruction: "Take one tablet every morning after food.",
            timing: {
              repeat: {
                boundsDuration: { value: 5, unit: "d", system: "http://unitsofmeasure.org", code: "d" },
              },
            },
          }),
        ],
      }),
    ]);
  });
});
