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
  readonly entry: readonly FhirBundleEntry[];
}

const UCUM = "http://unitsofmeasure.org";

// `urn:uuid:` values must be valid lowercase UUIDs, but resource ids here are
// prefixed (`observation-<fact uuid>`). Each derived resource kind XORs a fixed
// tag into the first byte of the embedded UUID and sets RFC 4122 version/
// variant bits, so the mapping is deterministic, injective per kind for a given
// underlying UUID, and the Patient keeps the case UUID unchanged.
const RESOURCE_UUID_TAGS: Readonly<Record<string, number>> = {
  Composition: 0x11,
  Observation: 0x22,
  DocumentReference: 0x33,
  MedicationRequest: 0x44,
  Provenance: 0x55,
};

const EMBEDDED_UUID = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function formatUuid(bytes: readonly number[]): string {
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

function uuidForResource(resourceType: string, resourceId: string): string {
  const tag = RESOURCE_UUID_TAGS[resourceType] ?? 0;
  const match = EMBEDDED_UUID.exec(resourceId);
  if (match !== null && match[1] !== undefined) {
    const hex = match[1].replaceAll("-", "").toLowerCase();
    const bytes = Array.from({ length: 16 }, (_byte, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16));
    if (tag === 0) return formatUuid(bytes);
    bytes[0] = (bytes[0] ?? 0) ^ tag;
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    return formatUuid(bytes);
  }
  // Fallback for non-UUID ids (unreachable for schema-validated TypeScript
  // records): deterministic FNV-1a expansion, mirrored in the Python twin.
  const seed = new TextEncoder().encode(`${resourceType}:${resourceId}`);
  const bytes: number[] = [];
  for (let block = 0; block < 4; block += 1) {
    let hash = (2166136261 ^ Math.imul(block + 1, 0x9e3779b1)) >>> 0;
    for (const byte of seed) {
      hash = Math.imul(hash ^ byte, 16777619) >>> 0;
    }
    bytes.push(hash & 0xff, (hash >>> 8) & 0xff, (hash >>> 16) & 0xff, (hash >>> 24) & 0xff);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return formatUuid(bytes);
}

function reference(resource: FhirResource): { readonly reference: string } {
  return { reference: `urn:uuid:${uuidForResource(resource.resourceType, resource.id)}` };
}

// Provenance agent roles step stages onto the R4 participant-type value set;
// the original stage text is preserved.
const PROVENANCE_AGENT_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const PROVENANCE_AGENT_TYPE_CODES: ReadonlySet<string> = new Set([
  "enterer",
  "performer",
  "author",
  "verifier",
  "legal",
  "attester",
  "informant",
  "custodian",
  "assembler",
  "composer",
]);

function provenanceAgentType(stage: string): {
  readonly coding: readonly { readonly system: string; readonly code: string }[];
  readonly text: string;
} {
  return {
    coding: [
      {
        system: PROVENANCE_AGENT_TYPE_SYSTEM,
        code: PROVENANCE_AGENT_TYPE_CODES.has(stage) ? stage : "assembler",
      },
    ],
    text: stage,
  };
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
    // R4 Annotation.text has no language element and an undeclared custom
    // extension here is rejected by strict validators; the evidence language
    // is carried by the DocumentReference attachment language instead.
    ...(fact.originalText === undefined
      ? {}
      : {
          note: [{ text: fact.originalText }],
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
            attachment: {
              contentType: "text/plain; charset=utf-8",
              language: originalLanguage,
              data: base64Utf8(record.transcriptOriginal),
              title: "Original-language evidence",
            },
          },
        ]),
    ...(record.transcriptEnglish === undefined
      ? []
      : [
          {
            attachment: {
              contentType: "text/plain; charset=utf-8",
              language: "en",
              data: base64Utf8(record.transcriptEnglish),
              title: "English translation",
            },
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
    recorded: record.createdAtISO,
    target: targets.map(reference),
    agent:
      record.provenance.length === 0
        ? [{ type: provenanceAgentType("assembler"), who: { display: "Sancho" } }]
        : record.provenance.map((step) => ({
            type: provenanceAgentType(step.stage),
            who: { display: `${step.provider} ${step.model}` },
          })),
    entity: targets.map((resource) => ({
      role: resource.resourceType === "MedicationRequest" ? "source" : "derivation",
      what: reference(resource),
    })),
  };
  const resources = [composition, patient, ...evidence, ...medications, provenance];
  // No `total`: R4 invariant bdl-1 allows it only on search/history bundles.
  return {
    resourceType: "Bundle",
    type: "document",
    identifier: { system: "urn:sancho:case-bundle", value: record.id },
    timestamp: record.createdAtISO,
    entry: resources.map((resource) => ({
      fullUrl: `urn:uuid:${uuidForResource(resource.resourceType, resource.id)}`,
      resource,
    })),
  };
}

export interface FhirProblem {
  readonly path: string;
  readonly message: string;
}

const COMPOSITION_STATUSES: ReadonlySet<string> = new Set([
  "preliminary",
  "final",
  "amended",
  "entered-in-error",
]);

// FHIR R4 Appointment.status enumeration. `toFhirAppointment` (appointments/fhir.ts)
// emits only the subset it maps to (proposed/booked/cancelled/fulfilled/no-show).
const URN_UUID_FULL_URL = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const PROVENANCE_ENTITY_ROLES: ReadonlySet<string> = new Set([
  "derivation",
  "revision",
  "quotation",
  "source",
  "removal",
]);

const APPOINTMENT_STATUSES: ReadonlySet<string> = new Set([
  "proposed",
  "pending",
  "booked",
  "arrived",
  "fulfilled",
  "entered-in-error",
  "cancelled",
  "no-show",
  "checked-in",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasReference(value: unknown): boolean {
  return isRecord(value) && typeof value.reference === "string" && value.reference.length > 0;
}

/**
 * Structural HL7 FHIR R4 checks for one generated document Bundle, offline.
 *
 * This is not the full FHIR validator — that is the HAPI validator container, run in
 * CI when Docker is available. This catches the mistakes a hand-written builder makes:
 * a wrong element name (`recordedAt` instead of `recorded`), a missing required field,
 * or a non-document Bundle. It never returns resource values, so health data cannot
 * reach a log through a validation error.
 */
export function validateFhirR4Bundle(bundle: unknown): FhirProblem[] {
  const problems: FhirProblem[] = [];
  if (!isRecord(bundle)) return [{ path: "bundle", message: "not an object" }];
  if (bundle.resourceType !== "Bundle") problems.push({ path: "resourceType", message: "must be Bundle" });
  if (bundle.type !== "document") problems.push({ path: "type", message: "must be document" });
  if (!Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    problems.push({ path: "entry", message: "a document bundle needs at least one entry" });
    return problems;
  }

  const entries = bundle.entry.filter(isRecord);
  const resources = entries.map((entry) => (isRecord(entry.resource) ? entry.resource : null));
  resources.forEach((resource, index) => {
    if (resource === null) {
      problems.push({ path: `entry[${index}].resource`, message: "missing resource" });
      return;
    }
    if (typeof resource.resourceType !== "string" || resource.resourceType.length === 0) {
      problems.push({ path: `entry[${index}].resource.resourceType`, message: "missing resourceType" });
    }
  });

  entries.forEach((entry, index) => {
    if (typeof entry.fullUrl === "string" && entry.fullUrl.startsWith("urn:uuid:") && !URN_UUID_FULL_URL.test(entry.fullUrl)) {
      problems.push({
        path: `entry[${index}].fullUrl`,
        message: "urn:uuid fullUrl must be a valid lowercase UUID",
      });
    }
  });

  const first = resources[0];
  if (first !== null && first !== undefined && first.resourceType !== "Composition") {
    problems.push({ path: "entry[0].resource", message: "a document bundle starts with a Composition" });
  }

  resources.forEach((resource, index) => {
    if (resource === null) return;
    const path = `entry[${index}].resource`;
    switch (resource.resourceType) {
      case "Composition":
        if (!COMPOSITION_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be a Composition status" });
        }
        if (!isRecord(resource.type)) problems.push({ path: `${path}.type`, message: "missing" });
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (typeof resource.date !== "string") problems.push({ path: `${path}.date`, message: "missing" });
        if (typeof resource.title !== "string") problems.push({ path: `${path}.title`, message: "missing" });
        break;
      case "Observation":
        if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
        if (!isRecord(resource.code)) problems.push({ path: `${path}.code`, message: "missing" });
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (Array.isArray(resource.note)) {
          resource.note.forEach((note, noteIndex) => {
            if (isRecord(note) && note.extension !== undefined) {
              problems.push({
                path: `${path}.note[${noteIndex}].extension`,
                message: "extensions must be defined in a loaded IG",
              });
            }
          });
        }
        break;
      case "DocumentReference": {
        if (!Array.isArray(resource.content) || resource.content.length === 0) {
          problems.push({ path: `${path}.content`, message: "missing content" });
        } else {
          resource.content.forEach((item, contentIndex) => {
            const attachment = isRecord(item) ? item.attachment : undefined;
            if (!isRecord(attachment)) {
              problems.push({
                path: `${path}.content[${contentIndex}].attachment`,
                message: "missing (R4 content wraps an Attachment)",
              });
            } else if (typeof attachment.contentType !== "string") {
              problems.push({ path: `${path}.content[${contentIndex}].attachment.contentType`, message: "missing" });
            }
          });
        }
        break;
      }
      case "Provenance": {
        // R4 names this element `recorded`; `recordedAt` is not a FHIR element.
        if (typeof resource.recorded !== "string") {
          problems.push({ path: `${path}.recorded`, message: "missing (R4 element is 'recorded')" });
        }
        if (resource.recordedAt !== undefined) problems.push({ path: `${path}.recordedAt`, message: "not a FHIR R4 element" });
        if (!Array.isArray(resource.target) || resource.target.length === 0) {
          problems.push({ path: `${path}.target`, message: "missing" });
        }
        if (!Array.isArray(resource.agent) || resource.agent.length === 0) {
          problems.push({ path: `${path}.agent`, message: "missing" });
        }
        if (Array.isArray(resource.entity)) {
          resource.entity.forEach((entity, entityIndex) => {
            if (!isRecord(entity)) {
              problems.push({ path: `${path}.entity[${entityIndex}]`, message: "missing" });
              return;
            }
            if (typeof entity.role !== "string" || !PROVENANCE_ENTITY_ROLES.has(entity.role)) {
              problems.push({
                path: `${path}.entity[${entityIndex}].role`,
                message: "must be a provenance-entity-role code",
              });
            }
            if (!hasReference(entity.what)) {
              problems.push({ path: `${path}.entity[${entityIndex}].what`, message: "must be a single Reference" });
            }
          });
        }
        break;
      }
      case "MedicationRequest":
        if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
        if (typeof resource.intent !== "string") problems.push({ path: `${path}.intent`, message: "missing" });
        if (!isRecord(resource.medicationCodeableConcept) && !hasReference(resource.medicationReference)) {
          problems.push({ path: `${path}.medication[x]`, message: "missing medication" });
        }
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        break;
      case "Appointment": {
        if (!APPOINTMENT_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be an Appointment status" });
        }
        if (typeof resource.start !== "string") {
          problems.push({ path: `${path}.start`, message: "missing" });
        }
        if (typeof resource.end !== "string") {
          problems.push({ path: `${path}.end`, message: "missing" });
        } else if (typeof resource.start === "string" && !(Date.parse(resource.end) > Date.parse(resource.start))) {
          problems.push({ path: `${path}.end`, message: "must be after start" });
        }
        if (!Array.isArray(resource.participant) || resource.participant.length === 0) {
          problems.push({ path: `${path}.participant`, message: "missing participant" });
        } else {
          resource.participant.forEach((participant, participantIndex) => {
            if (!isRecord(participant) || !hasReference(participant.actor)) {
              problems.push({
                path: `${path}.participant[${participantIndex}].actor`,
                message: "missing actor reference",
              });
            }
          });
        }
        break;
      }
      default:
        break;
    }
  });

  if (bundle.total !== undefined) {
    if (bundle.type === "document") {
      problems.push({ path: "total", message: "total only when a search or history (bdl-1)" });
    } else if (typeof bundle.total === "number" && bundle.total !== resources.length) {
      problems.push({ path: "total", message: "does not match the entry count" });
    }
  }

  return problems;
}
