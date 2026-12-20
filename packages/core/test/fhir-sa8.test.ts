import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CaseRecord,
  NDHM_PROFILES,
  NDHM_PROFILE_KEYS,
  NRCES_DOCUMENT_BUNDLE_PROFILE,
  IPS_BUNDLE_PROFILE,
  IPS_COMPOSITION_PROFILE,
  adaptR5BundleToR4,
  adaptR5ResourceToR4,
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  fromFhirAllergyIntolerance,
  fromFhirCondition,
  fromFhirDiagnosticReport,
  fromFhirEncounter,
  fromFhirImmunization,
  toFhirAllergyIntolerance,
  toFhirCondition,
  toFhirDiagnosticReport,
  toFhirEncounter,
  toFhirImmunization,
  toIpsR4Bundle,
  toIpsR4BundleFromCase,
  toNdhmProfileBundleFromCase,
  validateFhirR4Bundle,
  type AllergyIntoleranceInput,
  type ConditionInput,
  type DiagnosticReportInput,
  type EncounterInput,
  type FhirR4Bundle,
  type FhirResource,
  type ImmunizationInput,
} from "../src/index.js";

const FIXTURE_DIR = fileURLToPath(new URL("../../../fixtures/fhir/", import.meta.url));
const AT = "2026-11-18T10:00:00.000Z";

function fixture(name: string): FhirR4Bundle {
  return JSON.parse(readFileSync(`${FIXTURE_DIR}${name}`, "utf8")) as FhirR4Bundle;
}

function resources(bundle: FhirR4Bundle, type: string): readonly FhirResource[] {
  return bundle.entry.map((entry) => entry.resource).filter((resource) => resource.resourceType === type);
}

function urnRefsResolve(bundle: FhirR4Bundle): boolean {
  const fullUrls = new Set(bundle.entry.map((entry) => entry.fullUrl));
  const json = JSON.stringify(bundle);
  const refs = [...json.matchAll(/"reference":"(urn:uuid:[^"]+)"/g)].map((match) => match[1] ?? "");
  return refs.every((ref) => fullUrls.has(ref));
}

const ENCOUNTER: EncounterInput = {
  id: "90000000-0000-4000-8000-000000000101",
  status: "finished",
  classCode: "AMB",
  classDisplay: "ambulatory",
  typeText: "Synthetic outpatient visit",
  subjectReference: "urn:uuid:90000000-0000-4000-8000-000000000001",
  periodStart: "2026-12-02T09:30:00.000Z",
  periodEnd: "2026-12-02T10:00:00.000Z",
  reasonText: "Synthetic reason",
  participantDisplay: "Synthetic Clinician",
  serviceProviderDisplay: "Synthetic Clinic",
};

const CONDITION: ConditionInput = {
  id: "90000000-0000-4000-8000-000000000201",
  subjectReference: "urn:uuid:90000000-0000-4000-8000-000000000001",
  codeText: "Synthetic condition",
  code: { system: "urn:sancho:condition-code", code: "synthetic-condition", display: "Synthetic condition" },
  clinicalStatus: "active",
  verificationStatus: "confirmed",
  categoryText: "Problem list item",
  onsetDateTime: "2026-11-01",
  recordedDate: "2026-11-18",
  encounterReference: "urn:uuid:90000000-0000-4000-8000-000000000101",
  note: "Synthetic clinical note.",
};

const ALLERGY: AllergyIntoleranceInput = {
  id: "90000000-0000-4000-8000-000000000301",
  patientReference: "urn:uuid:90000000-0000-4000-8000-000000000001",
  codeText: "Synthetic allergen",
  code: { system: "urn:sancho:allergy-code", code: "synthetic-allergen", display: "Synthetic allergen" },
  clinicalStatus: "active",
  verificationStatus: "confirmed",
  type: "allergy",
  category: ["medication"],
  criticality: "high",
  onsetDateTime: "2020-01-01",
  recordedDate: "2026-11-18",
  note: "Synthetic allergy note.",
  reaction: [{ manifestationText: "Synthetic mild rash", severity: "mild", description: "Synthetic reaction." }],
};

const IMMUNIZATION: ImmunizationInput = {
  id: "90000000-0000-4000-8000-000000000401",
  patientReference: "urn:uuid:90000000-0000-4000-8000-000000000001",
  status: "completed",
  vaccineCodeText: "Synthetic vaccine",
  vaccineCode: { system: "urn:sancho:vaccine-code", code: "synthetic-vaccine", display: "Synthetic vaccine" },
  occurrenceDateTime: "2026-11-20",
  encounterReference: "urn:uuid:90000000-0000-4000-8000-000000000101",
  lotNumber: "SYNTHETIC-LOT-001",
  expirationDate: "2027-01-01",
  siteText: "Left arm",
  routeText: "Intramuscular",
  doseQuantity: { value: 0.5, unit: "mL", code: "mL" },
  performerDisplay: "Synthetic Clinician",
  note: "Synthetic immunization note.",
  protocolApplied: [{ series: "Primary", doseNumberPositiveInt: 1, targetDiseaseText: "Synthetic target" }],
};

const DIAGNOSTIC: DiagnosticReportInput = {
  id: "90000000-0000-4000-8000-000000000601",
  subjectReference: "urn:uuid:90000000-0000-4000-8000-000000000001",
  status: "final",
  codeText: "Synthetic lab panel",
  code: { system: "urn:sancho:diagnostic-code", code: "synthetic-lab-panel", display: "Synthetic lab panel" },
  categoryText: "Laboratory",
  effectiveDateTime: AT,
  issued: AT,
  encounterReference: "urn:uuid:90000000-0000-4000-8000-000000000101",
  performerDisplay: "Synthetic Lab",
  resultReferences: ["urn:uuid:90000000-0000-4000-8000-000000000501"],
  conclusion: "Synthetic within-range result.",
  conclusionCodeText: "Synthetic conclusion",
};

describe("clinical resource builders and mappers", () => {
  it("round-trips Encounter", () => {
    expect(fromFhirEncounter(toFhirEncounter(ENCOUNTER))).toEqual(ENCOUNTER);
  });

  it("round-trips Condition", () => {
    expect(fromFhirCondition(toFhirCondition(CONDITION))).toEqual(CONDITION);
  });

  it("round-trips AllergyIntolerance", () => {
    expect(fromFhirAllergyIntolerance(toFhirAllergyIntolerance(ALLERGY))).toEqual(ALLERGY);
  });

  it("round-trips Immunization", () => {
    expect(fromFhirImmunization(toFhirImmunization(IMMUNIZATION))).toEqual(IMMUNIZATION);
  });

  it("round-trips DiagnosticReport", () => {
    expect(fromFhirDiagnosticReport(toFhirDiagnosticReport(DIAGNOSTIC))).toEqual(DIAGNOSTIC);
  });

  it("rejects a resource of the wrong type", () => {
    expect(() => fromFhirEncounter({ resourceType: "Condition", id: "x" })).toThrow("invalid_fhir_resource:Encounter");
    expect(() => fromFhirCondition({ resourceType: "Encounter", id: "x" })).toThrow("invalid_fhir_resource:Condition");
  });
});

describe("NRCeS profile-shaped document bundles", () => {
  it("validates every committed synthetic profile fixture with resolvable references", () => {
    for (const profile of NDHM_PROFILE_KEYS) {
      const bundle = fixture(`ndhm-${profile}.json`);
      expect(validateFhirR4Bundle(bundle), profile).toEqual([]);
      expect(bundle.meta?.profile).toEqual([NRCES_DOCUMENT_BUNDLE_PROFILE]);
      const composition = resources(bundle, "Composition")[0];
      expect(composition?.meta).toMatchObject({ profile: [NDHM_PROFILES[profile].recordProfile] });
      expect(urnRefsResolve(bundle), profile).toBe(true);
      expect(JSON.stringify(bundle)).not.toContain("@");
      expect(JSON.stringify(bundle)).not.toContain("+91");
    }
  });

  it("includes the clinical resources expected for representative profiles", () => {
    const opconsult = fixture("ndhm-opconsult.json");
    for (const type of [
      "Composition",
      "Patient",
      "Encounter",
      "Condition",
      "AllergyIntolerance",
      "Observation",
      "MedicationRequest",
      "DocumentReference",
    ]) {
      expect(resources(opconsult, type).length, type).toBeGreaterThan(0);
    }
    const diagnostic = fixture("ndhm-diagnosticreport.json");
    expect(resources(diagnostic, "DiagnosticReport")).toHaveLength(1);
    expect(resources(diagnostic, "DiagnosticReport")[0]?.result).toEqual([
      { reference: expect.stringMatching(/^urn:uuid:/) },
    ]);
    expect(resources(fixture("ndhm-immunization.json"), "Immunization")).toHaveLength(1);
    expect(resources(fixture("ndhm-invoice.json"), "Invoice")).toHaveLength(1);
    expect(resources(fixture("ndhm-healthdocument.json"), "DocumentReference")).toHaveLength(1);
  });

  it("does not emit unlicensed terminology systems in any profile fixture", () => {
    for (const file of readdirSync(FIXTURE_DIR).filter((name) => name.startsWith("ndhm-"))) {
      const json = JSON.stringify(fixture(file));
      expect(json, file).not.toContain("snomed.info");
      expect(json, file).not.toContain("icd-10");
      expect(json, file).not.toContain("icd-11");
    }
  });

  it("keeps all eight NRCeS profile keys mapped to official record profile URLs", () => {
    expect(NDHM_PROFILE_KEYS).toHaveLength(8);
    for (const profile of Object.values(NDHM_PROFILES)) {
      expect(profile.recordProfile).toMatch(/^https:\/\/nrces\.in\/ndhm\/fhir\/r4\/StructureDefinition\//);
    }
  });
});

describe("IPS R4 patient summary", () => {
  it("validates the committed IPS fixture and includes all required sections", () => {
    const bundle = fixture("ips-summary.json");
    expect(validateFhirR4Bundle(bundle)).toEqual([]);
    expect(bundle.meta?.profile).toEqual([IPS_BUNDLE_PROFILE]);
    const composition = resources(bundle, "Composition")[0];
    expect(composition?.meta).toMatchObject({ profile: [IPS_COMPOSITION_PROFILE] });
    const sections = composition?.section as { code: { coding: { system: string; code: string }[] }; entry?: unknown[] }[];
    const codes = sections.flatMap((section) => section.code.coding.map((coding) => coding.code));
    expect(codes).toEqual(expect.arrayContaining(["11450-4", "48765-2", "10160-0", "11369-6", "30954-2"]));
    expect(urnRefsResolve(bundle)).toBe(true);
  });

  it("emits required sections with emptyReason when a section has no entries", () => {
    const bundle = toIpsR4Bundle({
      documentId: "93000000-0000-4000-8000-000000000001",
      date: AT,
      patient: { id: "93000000-0000-4000-8000-000000000002" },
    });
    expect(validateFhirR4Bundle(bundle)).toEqual([]);
    const composition = resources(bundle, "Composition")[0];
    const sections = composition?.section as { code: { coding: { code: string }[] }; emptyReason?: unknown; text?: string }[];
    const codes = sections.map((section) => section.code.coding[0]?.code);
    expect(codes).toEqual(["11450-4", "48765-2", "10160-0", "11369-6"]);
    for (const section of sections) {
      expect(section.emptyReason).toBeDefined();
      expect(section.text).toBeTruthy();
    }
  });
});

describe("offline structural validator", () => {
  it("flags an unknown profile URL", () => {
    const bundle = fixture("ndhm-opconsult.json");
    const composition = resources(bundle, "Composition")[0] as Record<string, unknown>;
    (composition["meta"] as { profile: string[] }).profile = ["https://example.invalid/StructureDefinition/Unknown"];
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain("entry[0].resource.meta.profile[0]");
  });

  it("flags unregistered, non-bundled and non-minimal code systems without echoing values", () => {
    const bundle = fixture("ndhm-wellness.json");
    const observation = resources(bundle, "Observation")[0] as Record<string, unknown>;
    const code = observation["code"] as { coding: { system: string; code: string }[] };
    code.coding = [{ system: "urn:unknown:terminology", code: "x" }];
    expect(validateFhirR4Bundle(bundle).map((problem) => problem.message)).toContain(
      "unregistered code system (see the FHIR code-system licence register)",
    );
    expect(JSON.stringify(validateFhirR4Bundle(bundle))).not.toContain("urn:unknown:terminology");

    code.coding = [{ system: "http://snomed.info/sct", code: "123" }];
    expect(validateFhirR4Bundle(bundle).map((problem) => problem.message).join(" ")).toContain(
      "code system not bundled",
    );

    code.coding = [{ system: "http://loinc.org", code: "99999-9" }];
    expect(validateFhirR4Bundle(bundle).map((problem) => problem.message)).toContain(
      "code not in the minimal permitted set (see the FHIR code-system licence register)",
    );
  });

  it("flags an unresolved urn:uuid reference", () => {
    const bundle = fixture("ndhm-opconsult.json");
    const condition = resources(bundle, "Condition")[0] as Record<string, unknown>;
    condition["subject"] = { reference: "urn:uuid:00000000-0000-4000-8000-000000000000" };
    const problems = validateFhirR4Bundle(bundle);
    expect(problems.map((problem) => problem.message)).toContain("unresolved urn:uuid reference");
  });

  it("flags missing required fields on new clinical resources", () => {
    const bundle = fixture("ndhm-immunization.json");
    const index = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Immunization");
    const immunization = bundle.entry[index]!.resource as Record<string, unknown>;
    delete immunization["vaccineCode"];
    delete immunization["patient"];
    immunization["status"] = "bogus";
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain(`entry[${index}].resource.vaccineCode`);
    expect(paths).toContain(`entry[${index}].resource.patient`);
    expect(paths).toContain(`entry[${index}].resource.status`);
  });

  it("flags an R5-shaped Condition.verificationStatus object that was not adapted", () => {
    const bundle = fixture("ndhm-opconsult.json");
    const condition = resources(bundle, "Condition")[0] as Record<string, unknown>;
    condition["verificationStatus"] = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] };
    expect(validateFhirR4Bundle(bundle).map((problem) => problem.message)).toContain(
      "R4 verificationStatus must be a code string (adapt R5 input first)",
    );
  });

  it("rejects a DocumentBundle profile without a known NRCeS record profile on the Composition", () => {
    const bundle = fixture("ndhm-opconsult.json");
    const composition = resources(bundle, "Composition")[0] as Record<string, unknown>;
    (composition["meta"] as { profile: string[] }).profile = [];
    expect(validateFhirR4Bundle(bundle).map((problem) => problem.message)).toContain(
      "DocumentBundle profile requires a known NRCeS record profile on the Composition",
    );
  });
});

describe("R5 read/adapt path", () => {
  it("adapts the R5-shaped synthetic bundle to a structurally valid R4 document", () => {
    const r5 = JSON.parse(readFileSync(`${FIXTURE_DIR}r5-input.json`, "utf8")) as unknown;
    const r4 = adaptR5BundleToR4(r5);
    expect(validateFhirR4Bundle(r4)).toEqual([]);
    const medication = resources(r4, "MedicationRequest")[0];
    expect(medication?.medicationCodeableConcept).toMatchObject({ text: "Synthetic Medicine 10 mg" });
    expect(medication?.dosageInstruction).toEqual([{ patientInstruction: "Take one tablet each morning." }]);
    expect(medication?.["medication"]).toBeUndefined();
    expect(medication?.["dosage"]).toBeUndefined();
  });

  it("translates R5 Encounter, Condition, AllergyIntolerance and Immunization shapes", () => {
    const encounter = adaptR5ResourceToR4({
      resourceType: "Encounter",
      id: "e1",
      status: "completed",
      class: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "AMB" }] }],
      subject: { reference: "Patient/1" },
      reason: [{ concept: { text: "Synthetic reason" } }],
      diagnosis: [{ condition: { reference: { reference: "Condition/1" } } }],
      admission: { text: "Synthetic admission" },
    });
    expect(encounter.status).toBe("finished");
    expect(encounter.class).toEqual({ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "AMB" });
    expect(encounter.reasonCode).toEqual([{ text: "Synthetic reason" }]);
    expect(encounter.diagnosis).toEqual([{ condition: { reference: "Condition/1" } }]);
    expect(encounter.hospitalization).toEqual({ text: "Synthetic admission" });
    expect(encounter["admission"]).toBeUndefined();

    const condition = adaptR5ResourceToR4({
      resourceType: "Condition",
      id: "c1",
      subject: { reference: "Patient/1" },
      code: { text: "Synthetic condition" },
      verificationStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
      },
    });
    expect(condition.verificationStatus).toBe("confirmed");

    const allergy = adaptR5ResourceToR4({
      resourceType: "AllergyIntolerance",
      id: "a1",
      patient: { reference: "Patient/1" },
      code: { text: "Synthetic allergen" },
      type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-type", code: "allergy" }] },
    });
    expect(allergy.type).toBe("allergy");

    const immunization = adaptR5ResourceToR4({
      resourceType: "Immunization",
      id: "i1",
      patient: { reference: "Patient/1" },
      status: "completed",
      occurrenceDateTime: AT,
      administeredProduct: {
        concept: { coding: [{ system: "urn:sancho:vaccine-code", code: "synthetic-vaccine" }], text: "Synthetic vaccine" },
      },
      reason: [{ concept: { text: "Synthetic reason" } }],
      protocolApplied: [{ series: "Primary", doseNumber: 1, targetDisease: [{ text: "Synthetic target" }] }],
    });
    expect(immunization.vaccineCode).toMatchObject({ text: "Synthetic vaccine" });
    expect(immunization.reasonCode).toEqual([{ text: "Synthetic reason" }]);
    expect(immunization.protocolApplied).toEqual([
      { series: "Primary", doseNumberPositiveInt: 1, targetDisease: [{ text: "Synthetic target" }] },
    ]);
  });

  it("rejects malformed R5 input", () => {
    expect(() => adaptR5BundleToR4({ resourceType: "Patient" })).toThrow("invalid_fhir_resource");
    expect(() => adaptR5ResourceToR4(null)).toThrow("invalid_fhir_resource");
  });
});

describe("case-derived profile and IPS export", () => {
  function caseRecord() {
    const record = CaseRecord.parse({
      id: createCaseId(),
      createdAtISO: AT,
      languagesSpoken: ["en"],
      scriptsObserved: ["Latn"],
      capabilityAtCapture: "full_voice",
      facts: [],
      consents: [
        { id: createConsentId(), kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "en" },
      ],
      answers: [],
      translationStatus: "not_requested",
      ocrCandidates: [],
      redFlagState: "not_screened",
      redFlagEvidence: [],
      clinicianStatus: "needs_review",
      prescriptions: [
        {
          id: createUuidV4(),
          clinicianId: "synthetic-clinician",
          approvedAtISO: "2026-11-18T10:05:00.000Z",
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
        },
      ],
      provenance: [],
      auditEvents: [],
    });
    const prescription = record.prescriptions[0]!;
    return {
      ...record,
      auditEvents: [
        {
          id: createAuditId(),
          atISO: prescription.approvedAtISO,
          actorType: "clinician" as const,
          actorId: prescription.clinicianId,
          action: "approve_instruction",
          caseId: record.id,
        },
      ],
    };
  }

  it("builds a valid profile-shaped prescription bundle only with approved medication", () => {
    const record = caseRecord();
    const bundle = toNdhmProfileBundleFromCase(record, "prescription");
    expect(validateFhirR4Bundle(bundle)).toEqual([]);
    expect(resources(bundle, "MedicationRequest")).toHaveLength(1);
    expect(resources(bundle, "MedicationRequest")[0]?.medicationCodeableConcept).toMatchObject({
      text: "Synthetic Medicine 10 mg",
    });

    const unapproved = toNdhmProfileBundleFromCase({ ...record, auditEvents: [] }, "prescription");
    expect(resources(unapproved, "MedicationRequest")).toEqual([]);
  });

  it("builds a valid IPS summary from a case with required sections", () => {
    const bundle = toIpsR4BundleFromCase(caseRecord());
    expect(validateFhirR4Bundle(bundle)).toEqual([]);
    const composition = resources(bundle, "Composition")[0];
    const sections = composition?.section as { code: { coding: { code: string }[] } }[];
    expect(sections.map((section) => section.code.coding[0]?.code)).toEqual(
      expect.arrayContaining(["11450-4", "48765-2", "10160-0", "11369-6"]),
    );
    expect(resources(bundle, "MedicationRequest")).toHaveLength(1);
  });
});
