import { describe, expect, it } from "vitest";
import {
  CaseRecord,
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  toFhirR4Bundle,
  type FhirR4Bundle,
  type FhirResource,
  type Prescription,
} from "../src/index.js";

const AT = "2026-11-18T10:00:00.000Z";
const ORIGINAL = "सीने में दर्द है";
const ENGLISH = "There is chest pain.";

function prescription(): Prescription {
  return {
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
  };
}

function approvalEvent(record: CaseRecord, value: Prescription) {
  return {
    id: createAuditId(),
    atISO: value.approvedAtISO,
    actorType: "clinician" as const,
    actorId: value.clinicianId,
    action: "approve_instruction",
    caseId: record.id,
  };
}

function makeRecord(): CaseRecord {
  return CaseRecord.parse({
    id: createCaseId(),
    createdAtISO: AT,
    languageDetected: "hi",
    languagesSpoken: ["hi", "en"],
    scriptsObserved: ["Deva", "Latn"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: createUuidV4(),
        key: "symptom",
        value: "chest pain",
        source: "patient_audio",
        confirmed: false,
        language: "hi",
        originalText: "सीने में दर्द",
        evidenceRef: {
          answerId: createUuidV4(),
          span: { start: 0, end: ORIGINAL.indexOf(" है"), text: "सीने में दर्द" },
        },
      },
    ],
    consents: [
      { id: createConsentId(), kind: "microphone", granted: true, recordedAtISO: AT, language: "hi" },
    ],
    answers: [],
    transcriptOriginal: ORIGINAL,
    transcriptEnglish: ENGLISH,
    translationStatus: "complete",
    ocrCandidates: [
      {
        id: createUuidV4(),
        sourcePhotoBlobId: createUuidV4(),
        text: "SYNTHETIC-UNAPPROVED-MEDICINE",
        originalLanguage: "en",
        confirmed: false,
      },
    ],
    redFlagState: "triggered",
    redFlagEvidence: [{ kind: "question", questionId: "q_chest_pain" }],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
    auditEvents: [],
  });
}

function resources(bundle: FhirR4Bundle, type: string): readonly FhirResource[] {
  return bundle.entry.map((entry) => entry.resource).filter((resource) => resource.resourceType === type);
}

describe("FHIR R4 export", () => {
  it("creates a document bundle with a pseudonymous patient and resolvable references", () => {
    const record = makeRecord();
    const bundle = toFhirR4Bundle(record);

    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("document");
    expect(bundle.entry[0]?.resource.resourceType).toBe("Composition");
    expect(bundle.total).toBe(bundle.entry.length);
    expect(resources(bundle, "Patient")).toEqual([
      expect.objectContaining({ id: record.id, identifier: [{ system: "urn:sancho:pseudonymous-case", value: record.id }] }),
    ]);
    expect(JSON.stringify(resources(bundle, "Patient"))).not.toContain("telecom");
    const fullUrls = new Set(bundle.entry.map((entry) => entry.fullUrl));
    for (const entry of bundle.entry) {
      expect(entry.fullUrl).toBe(`urn:uuid:${entry.resource.id}`);
      expect(fullUrls.has(entry.fullUrl)).toBe(true);
    }
    const composition = resources(bundle, "Composition")[0];
    for (const section of (composition?.section ?? []) as { entry: { reference: string }[] }[]) {
      for (const item of section.entry) expect(fullUrls.has(item.reference)).toBe(true);
    }
    expect(composition?.subject).toEqual({ reference: `urn:uuid:${record.id}` });
  });

  it("preserves original-language evidence beside the English translation", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const document = resources(bundle, "DocumentReference")[0];
    const content = document?.content as { language: string; title: string; data: string }[];
    const original = content.find((item) => item.title === "Original-language evidence");
    const translation = content.find((item) => item.title === "English translation");

    expect(original?.language).toBe("hi");
    expect(Buffer.from(original?.data ?? "", "base64").toString("utf8")).toBe(ORIGINAL);
    expect(translation?.language).toBe("en");
    expect(Buffer.from(translation?.data ?? "", "base64").toString("utf8")).toBe(ENGLISH);
    const observation = resources(bundle, "Observation")[0];
    expect(observation?.valueString).toBe("chest pain");
    expect(observation?.note).toEqual([
      {
        text: "सीने में दर्द",
        extension: [{ url: "urn:sancho:annotation-language", valueCode: "hi" }],
      },
    ]);
  });

  it("emits MedicationRequest only for a matching clinician approval audit event", () => {
    const record = makeRecord();
    const value = prescription();
    expect(resources(toFhirR4Bundle({ ...record, prescriptions: [value] }), "MedicationRequest")).toEqual([]);
    expect(
      resources(
        toFhirR4Bundle({ ...record, prescriptions: [value], auditEvents: [{ ...approvalEvent(record, value), atISO: "2026-11-18T11:00:00.000Z" }] }),
        "MedicationRequest",
      ),
    ).toEqual([]);

    const approved = { ...record, prescriptions: [value], auditEvents: [approvalEvent(record, value)] };
    const bundle = toFhirR4Bundle(approved);
    const medications = resources(bundle, "MedicationRequest");
    expect(medications).toHaveLength(1);
    expect(medications[0]).toMatchObject({
      status: "active",
      intent: "order",
      authoredOn: value.approvedAtISO,
      medicationCodeableConcept: { text: "Synthetic Medicine 10 mg" },
      dosageInstruction: [{ patientInstruction: value.instructionText }],
    });
    expect(JSON.stringify(bundle)).not.toContain("SYNTHETIC-UNAPPROVED-MEDICINE");
  });

  it("records processing provenance and targets the evidence resources", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const provenance = resources(bundle, "Provenance")[0];
    expect(provenance?.agent).toEqual([
      { type: { text: "asr" }, who: { display: "synthetic-provider synthetic-model" } },
    ]);
    expect(provenance?.target).toEqual(
      expect.arrayContaining([
        { reference: `urn:uuid:document-${bundle.identifier.value}` },
        { reference: `urn:uuid:${bundle.entry.find((entry) => entry.resource.resourceType === "Observation")?.resource.id}` },
      ]),
    );
  });
});
