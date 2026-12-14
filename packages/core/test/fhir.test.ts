import { describe, expect, it } from "vitest";
import {
  AppointmentRecordV1,
  CaseRecord,
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  toFhirAppointment,
  toFhirR4Bundle,
  validateFhirR4Bundle,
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
    expect("total" in bundle).toBe(false);
    expect(resources(bundle, "Patient")).toEqual([
      expect.objectContaining({ id: record.id, identifier: [{ system: "urn:sancho:pseudonymous-case", value: record.id }] }),
    ]);
    expect(JSON.stringify(resources(bundle, "Patient"))).not.toContain("telecom");
    const fullUrls = new Set(bundle.entry.map((entry) => entry.fullUrl));
    const urnUuid = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    for (const entry of bundle.entry) {
      expect(entry.fullUrl).toMatch(urnUuid);
      expect(fullUrls.has(entry.fullUrl)).toBe(true);
    }
    // The Patient keeps the case UUID; derived resources get their own UUIDs.
    expect(resources(bundle, "Patient")[0]?.id).toBe(record.id);
    expect(bundle.entry.find((entry) => entry.resource.resourceType === "Patient")?.fullUrl).toBe(
      `urn:uuid:${record.id}`,
    );
    const composition = resources(bundle, "Composition")[0];
    for (const section of (composition?.section ?? []) as { entry: { reference: string }[] }[]) {
      for (const item of section.entry) expect(fullUrls.has(item.reference)).toBe(true);
    }
    expect(composition?.subject).toEqual({ reference: `urn:uuid:${record.id}` });
  });

  it("preserves original-language evidence beside the English translation", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const document = resources(bundle, "DocumentReference")[0];
    const content = document?.content as {
      attachment: { language: string; title: string; data: string; contentType: string };
    }[];
    const attachments = content.map((item) => item.attachment);
    const original = attachments.find((item) => item.title === "Original-language evidence");
    const translation = attachments.find((item) => item.title === "English translation");

    expect(original?.contentType).toBe("text/plain; charset=utf-8");
    expect(original?.language).toBe("hi");
    expect(Buffer.from(original?.data ?? "", "base64").toString("utf8")).toBe(ORIGINAL);
    expect(translation?.language).toBe("en");
    expect(Buffer.from(translation?.data ?? "", "base64").toString("utf8")).toBe(ENGLISH);
    const observation = resources(bundle, "Observation")[0];
    expect(observation?.valueString).toBe("chest pain");
    // No undeclared extension: R4 Annotation.text has no language element and
    // strict validators reject custom extensions not defined in a loaded IG.
    expect(observation?.note).toEqual([{ text: "सीने में दर्द" }]);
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
    const provenance = resources(bundle, "Provenance")[0];
    const entity = provenance?.entity as { role: unknown; what: { reference?: string } }[];
    const medicationFullUrl = bundle.entry.find((entry) => entry.resource.resourceType === "MedicationRequest")?.fullUrl;
    expect(entity).toContainEqual({ role: "source", what: { reference: medicationFullUrl } });
  });

  it("records processing provenance and targets the evidence resources", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const provenance = resources(bundle, "Provenance")[0];
    expect(provenance?.agent).toEqual([
      {
        type: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
              code: "assembler",
            },
          ],
          text: "asr",
        },
        who: { display: "synthetic-provider synthetic-model" },
      },
    ]);
    const fullUrlOf = (type: string) =>
      bundle.entry.find((entry) => entry.resource.resourceType === type)?.fullUrl;
    expect(provenance?.target).toEqual(
      expect.arrayContaining([
        { reference: fullUrlOf("DocumentReference") },
        { reference: fullUrlOf("Observation") },
      ]),
    );
    const entity = provenance?.entity as { role: unknown; what: unknown }[];
    for (const item of entity) {
      expect(item.role).toBe("derivation");
      expect(item.what).toEqual({ reference: expect.stringMatching(/^urn:uuid:/) });
    }
  });
});

describe("validateFhirR4Bundle", () => {
  it("accepts the bundle the builder produces", () => {
    expect(validateFhirR4Bundle(toFhirR4Bundle(makeRecord()))).toEqual([]);
  });

  it("flags the wrong R4 element name for Provenance.recorded", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const index = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Provenance");
    const resource = bundle.entry[index]?.resource as Record<string, unknown> | undefined;
    if (resource !== undefined) {
      const recorded = resource["recorded"];
      delete resource["recorded"];
      resource["recordedAt"] = recorded;
    }
    const problems = validateFhirR4Bundle(bundle);
    expect(problems.map((problem) => problem.path)).toContain(`entry[${index}].resource.recordedAt`);
  });

  it("requires a document bundle to start with a Composition", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const reordered = { ...bundle, entry: [...bundle.entry].reverse() };
    expect(validateFhirR4Bundle(reordered).map((problem) => problem.path)).toContain("entry[0].resource");
  });

  it("flags the base-R4 defects the HL7 validator rejects", () => {
    const bundle = toFhirR4Bundle(makeRecord());
    const damaged = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown> & {
      entry: { fullUrl: string; resource: Record<string, unknown> }[];
    };
    damaged["total"] = damaged.entry.length;
    damaged.entry[2]!.fullUrl = "urn:uuid:observation-not-a-uuid";
    const document = damaged.entry.find((entry) => entry.resource["resourceType"] === "DocumentReference");
    document!.resource["content"] = [{ contentType: "text/plain", data: "eA==" }];
    const provenance = damaged.entry.find((entry) => entry.resource["resourceType"] === "Provenance");
    provenance!.resource["entity"] = [{ role: { coding: [] }, what: [{ reference: "urn:uuid:x" }] }];
    const observation = damaged.entry.find((entry) => entry.resource["resourceType"] === "Observation");
    observation!.resource["note"] = [{ text: "x", extension: [{ url: "urn:sancho:annotation-language" }] }];

    const paths = validateFhirR4Bundle(damaged).map((problem) => problem.path);
    expect(paths).toContain("total");
    expect(paths).toContain("entry[2].fullUrl");
    const documentIndex = damaged.entry.indexOf(document!);
    expect(paths).toContain(`entry[${documentIndex}].resource.content[0].attachment`);
    const provenanceIndex = damaged.entry.indexOf(provenance!);
    expect(paths).toContain(`entry[${provenanceIndex}].resource.entity[0].role`);
    expect(paths).toContain(`entry[${provenanceIndex}].resource.entity[0].what`);
    const observationIndex = damaged.entry.indexOf(observation!);
    expect(paths).toContain(`entry[${observationIndex}].resource.note[0].extension`);
  });

  it("rejects a non-document bundle and a non-object", () => {
    expect(validateFhirR4Bundle({ resourceType: "Bundle", type: "collection", entry: [] }).length).toBeGreaterThan(0);
    expect(validateFhirR4Bundle(null)).toEqual([{ path: "bundle", message: "not an object" }]);
  });

  // The Appointment serializer (appointments/fhir.ts) is library-only in this PR:
  // it is not added to toFhirR4Bundle output, so wrap it behind a Composition here
  // to exercise the validator's Appointment case.
  function bundleWithAppointment(appointment: Record<string, unknown>) {
    const bundle = toFhirR4Bundle(makeRecord());
    const entry = [...bundle.entry, { fullUrl: `urn:uuid:${String(appointment.id)}`, resource: appointment as FhirResource }];
    return { ...bundle, entry };
  }

  function validAppointment(): Record<string, unknown> {
    const record = AppointmentRecordV1.parse({
      id: createUuidV4(),
      tenantId: "org-a",
      patientSubjectId: "synthetic-patient",
      clinicianSubjectId: "synthetic-clinician",
      startsAt: "2026-12-20T10:00:00.000Z",
      endsAt: "2026-12-20T10:30:00.000Z",
      status: "confirmed",
      source: "api",
      createdBy: "synthetic-patient",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    return { ...toFhirAppointment(record) };
  }

  it("accepts a serialized Appointment with a valid status, interval and actor references", () => {
    const bundle = bundleWithAppointment(validAppointment());
    expect(bundle.entry.some((entry) => entry.resource.resourceType === "Appointment")).toBe(true);
    expect(validateFhirR4Bundle(bundle)).toEqual([]);
  });

  it("rejects an Appointment with a bad status", () => {
    const bundle = bundleWithAppointment({ ...validAppointment(), status: "confirmed" });
    const appointmentIndex = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Appointment");
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain(`entry[${appointmentIndex}].resource.status`);
  });

  it("rejects an Appointment whose end is not after its start", () => {
    const bundle = bundleWithAppointment({ ...validAppointment(), end: "2026-12-20T10:00:00.000Z" });
    const appointmentIndex = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Appointment");
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain(`entry[${appointmentIndex}].resource.end`);
  });

  it("rejects an Appointment missing a participant actor reference", () => {
    const bundle = bundleWithAppointment({ ...validAppointment(), participant: [{ status: "accepted" }] });
    const appointmentIndex = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Appointment");
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain(`entry[${appointmentIndex}].resource.participant[0].actor`);
  });

  it("rejects an Appointment with no participants", () => {
    const bundle = bundleWithAppointment({ ...validAppointment(), participant: [] });
    const appointmentIndex = bundle.entry.findIndex((entry) => entry.resource.resourceType === "Appointment");
    const paths = validateFhirR4Bundle(bundle).map((problem) => problem.path);
    expect(paths).toContain(`entry[${appointmentIndex}].resource.participant`);
  });
});
