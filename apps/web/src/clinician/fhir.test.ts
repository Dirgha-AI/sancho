import { describe, expect, it, vi } from "vitest";
import type { CaseRecord } from "@sancho/core";
import { DEMO_CASE } from "./screens/ClinicianScreens";
import { exportCaseFhirJson, fetchCaseFhir } from "./fhir";
import { validateFhirR4Bundle } from "@sancho/core";

const prescription = {
  id: "30000000-0000-4000-8000-000000000001",
  clinicianId: "40000000-0000-4000-8000-000000000001",
  approvedAtISO: "2026-11-25T12:00:00.000Z",
  medicineName: "Test Medicine A",
  strength: "10 mg",
  dose: "1 tablet",
  frequency: "twice a day",
  duration: "7 days",
  schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-25", durationDays: 7 },
  patientLanguage: "en",
  instructionText: "Take with water",
  instructionReview: "reviewed" as const,
  acknowledgedUnreviewed: false,
};

function approvedCase(): CaseRecord {
  return {
    ...DEMO_CASE,
    clinicianStatus: "approved",
    prescriptions: [prescription],
    auditEvents: [{ id: "50000000-0000-4000-8000-000000000001", atISO: prescription.approvedAtISO, actorType: "clinician", actorId: prescription.clinicianId, action: "approve_instruction", caseId: DEMO_CASE.id }],
  };
}

describe("clinician FHIR export", () => {
  it("includes MedicationRequest only with matching clinician approval", () => {
    const resources = JSON.parse(exportCaseFhirJson(approvedCase())).entry.map((item: { resource: { resourceType: string } }) => item.resource);
    expect(resources.filter((resource: { resourceType: string }) => resource.resourceType === "MedicationRequest")).toHaveLength(1);
    expect(JSON.parse(exportCaseFhirJson(DEMO_CASE)).entry.some((item: { resource: { resourceType: string } }) => item.resource.resourceType === "MedicationRequest")).toBe(false);
  });

  it("uses an authenticated header without putting credentials or case content in the URL", async () => {
    const bundle = JSON.parse(exportCaseFhirJson(approvedCase()));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(bundle), { status: 200, headers: { "content-type": "application/fhir+json" } })) as unknown as typeof fetch;
    await expect(fetchCaseFhir(fetchFn, { caseId: DEMO_CASE.id, accessToken: "private-test-token" })).resolves.toMatchObject({ resourceType: "Bundle", type: "document" });
    const [url, init] = vi.mocked(fetchFn).mock.calls[0] ?? [];
    expect(url).toBe(`/v1/cases/${DEMO_CASE.id}/fhir`);
    expect(String(url)).not.toContain("private-test-token");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer private-test-token");
    await expect(fetchCaseFhir(fetchFn, { caseId: DEMO_CASE.id, accessToken: "" })).rejects.toThrow("authentication_required");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("exports IPS and profile-shaped bundles offline with no network call", () => {
    const ips = JSON.parse(exportCaseFhirJson(approvedCase(), "ips"));
    expect(ips.meta.profile).toContain("http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips");
    expect(validateFhirR4Bundle(ips)).toEqual([]);
    const prescription = JSON.parse(exportCaseFhirJson(approvedCase(), "prescription"));
    expect(prescription.meta.profile).toContain("https://nrces.in/ndhm/fhir/r4/StructureDefinition/DocumentBundle");
    expect(validateFhirR4Bundle(prescription)).toEqual([]);
    const resources = prescription.entry.map((item: { resource: { resourceType: string } }) => item.resource);
    expect(resources.filter((resource: { resourceType: string }) => resource.resourceType === "MedicationRequest")).toHaveLength(1);
  });

  it("sends an optional profile as a query parameter while keeping credentials in the header", async () => {
    const bundle = JSON.parse(exportCaseFhirJson(approvedCase(), "ips"));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(bundle), { status: 200 })) as unknown as typeof fetch;
    await fetchCaseFhir(fetchFn, { caseId: DEMO_CASE.id, accessToken: "private-test-token", profile: "ips" });
    const [url, init] = vi.mocked(fetchFn).mock.calls[0] ?? [];
    expect(url).toBe(`/v1/cases/${DEMO_CASE.id}/fhir?profile=ips`);
    expect(String(url)).not.toContain("private-test-token");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer private-test-token");
  });
});
