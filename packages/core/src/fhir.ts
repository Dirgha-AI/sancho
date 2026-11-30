import { CaseRecord, type AuditEvent, type Prescription, type ReportedFact } from "./case/schemas.js";

export interface FhirResource {
  readonly resourceType: string;
  readonly id: string;
  readonly [key: string]: unknown;
}

export interface FhirBundleEntry {
  readonly fullUrl: string;
  readonly resource: FhirResource;
}

export interface FhirR4Bundle {
  readonly resourceType: "Bundle";
  readonly type: "document";
  readonly identifier: { readonly system: string; readonly value: string };
  readonly timestamp: string;
  readonly total: number;
  readonly entry: readonly FhirBundleEntry[];
}

const UCUM = "http://unitsofmeasure.org";

function reference(resource: FhirResource): { readonly reference: string } {
  return { reference: `urn:uuid:${resource.id}` };
}

function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const value24 = (first << 16) | (second << 8) | third;
    output += alphabet[(value24 >>> 18) & 63];
    output += alphabet[(value24 >>> 12) & 63];
    output += index + 1 < bytes.length ? alphabet[(value24 >>> 6) & 63] : "=";
    output += index + 2 < bytes.length ? alphabet[value24 & 63] : "=";
  }
  return output;
}

function hasClinicianApproval(record: CaseRecord, prescription: Prescription): boolean {
  return record.auditEvents.some(
    (event: AuditEvent) =>
      event.action === "approve_instruction" &&
      event.actorType === "clinician" &&
      event.actorId === prescription.clinicianId &&
      event.atISO === prescription.approvedAtISO &&
      event.caseId === record.id,
  );
}

function observationFor(record: CaseRecord, fact: ReportedFact): FhirResource {
  const reviewed = fact.reviewStatus === "confirmed" || fact.reviewStatus === "edited";
  return {
    resourceType: "Observation",
    id: `observation-${fact.id}`,
    status: reviewed ? "final" : "preliminary",
    code: {
      coding: [{ system: "urn:sancho:reported-fact", code: fact.id, display: fact.key }],
      text: fact.key,
    },
    subject: reference({ resourceType: "Patient", id: record.id }),
    effectiveDateTime: record.createdAtISO,
    valueString: fact.clinicianValue ?? fact.value,
    ...(fact.originalText === undefined
      ? {}
      : {
          note: [
            {
              text: fact.originalText,
              extension: [{ url: "urn:sancho:annotation-language", valueCode: fact.language }],
            },
          ],
        }),
  };
}

function documentReferenceFor(record: CaseRecord): FhirResource | undefined {
  if (record.transcriptOriginal === undefined && record.transcriptEnglish === undefined) return undefined;
  const originalLanguage = record.languageDetected ?? record.languagesSpoken[0] ?? "und";
  const content = [
    ...(record.transcriptOriginal === undefined
      ? []
      : [
          {
            contentType: "text/plain; charset=utf-8",
            language: originalLanguage,
            data: base64Utf8(record.transcriptOriginal),
            title: "Original-language evidence",
          },
        ]),
    ...(record.transcriptEnglish === undefined
      ? []
      : [
          {
            contentType: "text/plain; charset=utf-8",
            language: "en",
            data: base64Utf8(record.transcriptEnglish),
            title: "English translation",
          },
        ]),
  ];
  return {
    resourceType: "DocumentReference",
    id: `document-${record.id}`,
    status: "current",
    subject: reference({ resourceType: "Patient", id: record.id }),
    date: record.createdAtISO,
    type: { text: "Intake evidence and English translation" },
    content,
  };
}

function medicationRequestFor(record: CaseRecord, prescription: Prescription): FhirResource {
  const schedule = prescription.schedule;
  return {
    resourceType: "MedicationRequest",
    id: `medication-${prescription.id}`,
    status: "active",
    intent: "order",
    subject: reference({ resourceType: "Patient", id: record.id }),
    authoredOn: prescription.approvedAtISO,
    requester: { display: prescription.clinicianId },
    medicationCodeableConcept: { text: `${prescription.medicineName} ${prescription.strength}` },
    dosageInstruction: [
      {
        patientInstruction: prescription.instructionText,
        ...(schedule.durationDays === undefined
          ? {}
          : {
              timing: {
                repeat: {
                  boundsDuration: { value: schedule.durationDays, unit: "d", system: UCUM, code: "d" },
                },
              },
            }),
      },
    ],
    note: [{ text: `Approved schedule: ${schedule.timesOfDay.join(", ")}` }],
  };
}

/** Maps one synthetic or consented case to a pseudonymous FHIR R4 document bundle. */
export function toFhirR4Bundle(input: CaseRecord): FhirR4Bundle {
  const record = CaseRecord.parse(input);
  const patient: FhirResource = {
    resourceType: "Patient",
    id: record.id,
    identifier: [{ system: "urn:sancho:pseudonymous-case", value: record.id }],
  };
  const observations = record.facts.map((fact) => observationFor(record, fact));
  const document = documentReferenceFor(record);
  const medications = record.prescriptions
    .filter((prescription) => hasClinicianApproval(record, prescription))
    .map((prescription) => medicationRequestFor(record, prescription));
  const evidence = [...observations, ...(document === undefined ? [] : [document])];
  const composition: FhirResource = {
    resourceType: "Composition",
    id: `composition-${record.id}`,
    status: "final",
    type: { text: "AI-drafted intake brief for clinician review" },
    subject: reference(patient),
    date: record.createdAtISO,
    author: [{ display: "Sancho" }],
    title: "AI-drafted intake brief for clinician review",
    section: [
      {
        title: "Original-language evidence and English translation",
        code: { text: "Intake evidence" },
        entry: evidence.map(reference),
      },
      ...(medications.length === 0
        ? []
        : [
            {
              title: "Clinician-approved medication instructions",
              code: { text: "Approved medication instructions" },
              entry: medications.map(reference),
            },
          ]),
    ],
  };
  const targets = [...evidence, ...medications];
  const provenance: FhirResource = {
    resourceType: "Provenance",
    id: `provenance-${record.id}`,
    recordedAt: record.createdAtISO,
    target: targets.map(reference),
    agent:
      record.provenance.length === 0
        ? [{ type: { text: "assembler" }, who: { display: "Sancho" } }]
        : record.provenance.map((step) => ({
            type: { text: step.stage },
            who: { display: `${step.provider} ${step.model}` },
          })),
    entity: targets.map((resource) => ({
      role: {
        coding: [
          {
            system: "http://hl7.org/fhir/R4/provenance-entity-role",
            code: resource.resourceType === "MedicationRequest" ? "source" : "derivation",
          },
        ],
      },
      what: [reference(resource)],
    })),
  };
  const resources = [composition, patient, ...evidence, ...medications, provenance];
  return {
    resourceType: "Bundle",
    type: "document",
    identifier: { system: "urn:sancho:case-bundle", value: record.id },
    timestamp: record.createdAtISO,
    total: resources.length,
    entry: resources.map((resource) => ({
      fullUrl: `urn:uuid:${resource.id}`,
      resource,
    })),
  };
}
