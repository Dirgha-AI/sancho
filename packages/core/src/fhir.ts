import { CaseRecord, type AuditEvent, type Prescription, type ReportedFact } from "./case/schemas.js";
import {
  codeSystemProblem,
  IPS_BUNDLE_PROFILE,
  IPS_COMPOSITION_PROFILE,
  isKnownProfileUrl,
  NRCES_DOCUMENT_BUNDLE_PROFILE,
  NDHM_PROFILES,
} from "./fhir-registry.js";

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
  readonly id?: string;
  readonly meta?: { readonly profile?: readonly string[] };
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
  Encounter: 0x66,
  Condition: 0x77,
  AllergyIntolerance: 0x88,
  Immunization: 0x99,
  DiagnosticReport: 0xaa,
  Invoice: 0xbb,
  MedicationStatement: 0xcc,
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

/** Deterministic bundle `fullUrl` for a resource; references inside the bundle point at this. */
export function fhirFullUrlFor(resource: Pick<FhirResource, "resourceType" | "id">): string {
  return `urn:uuid:${uuidForResource(resource.resourceType, resource.id)}`;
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

export function base64Utf8(value: string): string {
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

/** Prescriptions with a matching clinician approval audit event; unapproved drafts never export. */
export function approvedPrescriptions(record: CaseRecord): readonly Prescription[] {
  const parsed = CaseRecord.parse(record);
  return parsed.prescriptions.filter((prescription) => hasClinicianApproval(parsed, prescription));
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

const ENCOUNTER_STATUSES: ReadonlySet<string> = new Set([
  "planned",
  "arrived",
  "triaged",
  "in-progress",
  "onleave",
  "finished",
  "cancelled",
  "entered-in-error",
  "unknown",
]);

const IMMUNIZATION_STATUSES: ReadonlySet<string> = new Set(["completed", "entered-in-error", "not-done"]);

const DIAGNOSTIC_REPORT_STATUSES: ReadonlySet<string> = new Set([
  "registered",
  "partial",
  "preliminary",
  "final",
  "amended",
  "corrected",
  "appended",
  "cancelled",
  "entered-in-error",
  "unknown",
]);

const ALLERGY_TYPES: ReadonlySet<string> = new Set(["allergy", "intolerance"]);

const NDHM_RECORD_PROFILE_URLS: ReadonlySet<string> = new Set(
  Object.values(NDHM_PROFILES).map((profile) => profile.recordProfile),
);

const IPS_REQUIRED_SECTION_CODES: readonly string[] = ["11450-4", "48765-2", "10160-0", "11369-6"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasReference(value: unknown): boolean {
  return isRecord(value) && typeof value.reference === "string" && value.reference.length > 0;
}

function metaProfiles(resource: Record<string, unknown>): readonly string[] {
  const meta = resource["meta"];
  if (!isRecord(meta)) return [];
  const profile = meta["profile"];
  if (!Array.isArray(profile)) return [];
  return profile.filter((value): value is string => typeof value === "string");
}

function checkMetaProfiles(resource: Record<string, unknown>, path: string, problems: FhirProblem[]): void {
  const meta = resource["meta"];
  if (meta === undefined) return;
  if (!isRecord(meta)) {
    problems.push({ path: `${path}.meta`, message: "must be an object" });
    return;
  }
  const profile = meta["profile"];
  if (profile === undefined) return;
  if (!Array.isArray(profile)) {
    problems.push({ path: `${path}.meta.profile`, message: "must be an array of canonical URLs" });
    return;
  }
  profile.forEach((value, index) => {
    if (typeof value !== "string" || value.length === 0) {
      problems.push({ path: `${path}.meta.profile[${index}]`, message: "must be a canonical URL string" });
    } else if (!isKnownProfileUrl(value)) {
      problems.push({
        path: `${path}.meta.profile[${index}]`,
        message: "unrecognized profile URL (not in Sancho's profile registry)",
      });
    }
  });
}

/**
 * Walks one resource for reference integrity and code-system registration.
 * Error messages never echo resource values, reference targets, systems or codes.
 */
function checkReferencesAndCodings(
  value: unknown,
  path: string,
  fullUrls: ReadonlySet<string>,
  containedIds: ReadonlySet<string>,
  problems: FhirProblem[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      checkReferencesAndCodings(item, `${path}[${index}]`, fullUrls, containedIds, problems),
    );
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value["reference"] === "string" && value["reference"].length > 0) {
    const target = value["reference"];
    if (target.startsWith("urn:uuid:")) {
      if (!fullUrls.has(target)) {
        problems.push({ path: `${path}.reference`, message: "unresolved urn:uuid reference" });
      }
    } else if (target.startsWith("#")) {
      if (!containedIds.has(target.slice(1))) {
        problems.push({ path: `${path}.reference`, message: "unresolved contained reference" });
      }
    }
  }
  if (
    typeof value["system"] === "string" &&
    (typeof value["code"] === "string" || typeof value["display"] === "string")
  ) {
    const problem = codeSystemProblem(
      value["system"],
      typeof value["code"] === "string" ? value["code"] : undefined,
    );
    if (problem !== undefined) {
      problems.push({ path: `${path}.system`, message: problem });
    }
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "contained" || key === "meta") continue;
    checkReferencesAndCodings(child, path === "" ? key : `${path}.${key}`, fullUrls, containedIds, problems);
  }
}

function containedIdsOf(resource: Record<string, unknown>): ReadonlySet<string> {
  const contained = resource["contained"];
  if (!Array.isArray(contained)) return new Set();
  return new Set(
    contained
      .filter(isRecord)
      .map((item) => item["id"])
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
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

  const fullUrls = new Set(
    entries
      .map((entry) => (typeof entry.fullUrl === "string" ? entry.fullUrl : ""))
      .filter((value) => value.length > 0),
  );

  const first = resources[0];
  if (first !== null && first !== undefined && first.resourceType !== "Composition") {
    problems.push({ path: "entry[0].resource", message: "a document bundle starts with a Composition" });
  }

  checkMetaProfiles(bundle, "bundle", problems);

  const bundleProfiles = metaProfiles(bundle);
  const firstComposition = first !== null && first !== undefined && first.resourceType === "Composition" ? first : undefined;
  const compositionProfiles = firstComposition === undefined ? [] : metaProfiles(firstComposition);
  if (bundleProfiles.includes(NRCES_DOCUMENT_BUNDLE_PROFILE)) {
    if (!compositionProfiles.some((profile) => NDHM_RECORD_PROFILE_URLS.has(profile))) {
      problems.push({
        path: "entry[0].resource.meta.profile",
        message: "DocumentBundle profile requires a known NRCeS record profile on the Composition",
      });
    }
  }
  if (bundleProfiles.includes(IPS_BUNDLE_PROFILE) && !compositionProfiles.includes(IPS_COMPOSITION_PROFILE)) {
    problems.push({
      path: "entry[0].resource.meta.profile",
      message: "IPS bundle requires the IPS Composition profile",
    });
  }

  resources.forEach((resource, index) => {
    if (resource === null) return;
    const path = `entry[${index}].resource`;
    checkMetaProfiles(resource, path, problems);
    checkReferencesAndCodings(resource, path, fullUrls, containedIdsOf(resource), problems);
    switch (resource.resourceType) {
      case "Composition":
        if (!COMPOSITION_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be a Composition status" });
        }
        if (!isRecord(resource.type)) problems.push({ path: `${path}.type`, message: "missing" });
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (typeof resource.date !== "string") problems.push({ path: `${path}.date`, message: "missing" });
        if (typeof resource.title !== "string") problems.push({ path: `${path}.title`, message: "missing" });
        if (!Array.isArray(resource.author) || resource.author.length === 0) {
          problems.push({ path: `${path}.author`, message: "missing" });
        }
        if (resource.section !== undefined && !Array.isArray(resource.section)) {
          problems.push({ path: `${path}.section`, message: "must be an array" });
        } else if (Array.isArray(resource.section)) {
          resource.section.forEach((section, sectionIndex) => {
            if (!isRecord(section)) {
              problems.push({ path: `${path}.section[${sectionIndex}]`, message: "must be an object" });
              return;
            }
            const hasContent =
              (typeof section["text"] === "string" && section["text"].length > 0) ||
              (Array.isArray(section["entry"]) && section["entry"].length > 0) ||
              (Array.isArray(section["section"]) && section["section"].length > 0);
            if (!hasContent) {
              problems.push({ path: `${path}.section[${sectionIndex}]`, message: "section needs text, entry or subsection" });
            }
            if (
              section["emptyReason"] !== undefined &&
              Array.isArray(section["entry"]) &&
              section["entry"].length > 0
            ) {
              problems.push({
                path: `${path}.section[${sectionIndex}].emptyReason`,
                message: "emptyReason only when the section has no entries (cmp-2)",
              });
            }
          });
        }
        if (metaProfiles(resource).includes(IPS_COMPOSITION_PROFILE)) {
          const type = resource.type;
          const typeCoding =
            isRecord(type) && Array.isArray(type["coding"])
              ? type["coding"].filter(isRecord)
              : [];
          if (
            !typeCoding.some(
              (item) => item["system"] === "http://loinc.org" && item["code"] === "60591-5",
            )
          ) {
            problems.push({
              path: `${path}.type`,
              message: "IPS Composition type must code LOINC 60591-5",
            });
          }
          const sections = Array.isArray(resource.section) ? resource.section.filter(isRecord) : [];
          const sectionCodes = new Set<string>();
          for (const section of sections) {
            const code = section["code"];
            if (isRecord(code) && Array.isArray(code["coding"])) {
              for (const item of code["coding"].filter(isRecord)) {
                if (item["system"] === "http://loinc.org" && typeof item["code"] === "string") {
                  sectionCodes.add(item["code"]);
                }
              }
            }
          }
          for (const requiredCode of IPS_REQUIRED_SECTION_CODES) {
            if (!sectionCodes.has(requiredCode)) {
              problems.push({
                path: `${path}.section`,
                message: "IPS Composition requires Problem List, Allergies and Intolerances, Medication Summary and Immunizations sections",
              });
              break;
            }
          }
        }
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
      case "Encounter": {
        if (!ENCOUNTER_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be an Encounter status" });
        }
        if (!isRecord(resource.class) || typeof resource.class.code !== "string") {
          problems.push({ path: `${path}.class`, message: "missing R4 class Coding" });
        }
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (isRecord(resource.period)) {
          const start = resource.period.start;
          const end = resource.period.end;
          if (typeof start === "string" && typeof end === "string" && !(Date.parse(end) > Date.parse(start))) {
            problems.push({ path: `${path}.period.end`, message: "must be after start" });
          }
        }
        break;
      }
      case "Condition": {
        if (!isRecord(resource.code)) problems.push({ path: `${path}.code`, message: "missing" });
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (resource.verificationStatus !== undefined && typeof resource.verificationStatus !== "string") {
          problems.push({
            path: `${path}.verificationStatus`,
            message: "R4 verificationStatus must be a code string (adapt R5 input first)",
          });
        }
        break;
      }
      case "AllergyIntolerance": {
        if (!isRecord(resource.code)) problems.push({ path: `${path}.code`, message: "missing" });
        if (!hasReference(resource.patient)) problems.push({ path: `${path}.patient`, message: "missing patient reference" });
        if (resource.type !== undefined && !ALLERGY_TYPES.has(String(resource.type))) {
          problems.push({ path: `${path}.type`, message: "must be allergy or intolerance" });
        }
        if (resource.verificationStatus !== undefined && !isRecord(resource.verificationStatus)) {
          problems.push({ path: `${path}.verificationStatus`, message: "must be a CodeableConcept in R4" });
        }
        break;
      }
      case "Immunization": {
        if (!IMMUNIZATION_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be an Immunization status" });
        }
        if (!isRecord(resource.vaccineCode)) problems.push({ path: `${path}.vaccineCode`, message: "missing" });
        if (!hasReference(resource.patient)) problems.push({ path: `${path}.patient`, message: "missing patient reference" });
        if (typeof resource.occurrenceDateTime !== "string") {
          problems.push({ path: `${path}.occurrenceDateTime`, message: "missing" });
        }
        break;
      }
      case "DiagnosticReport": {
        if (!DIAGNOSTIC_REPORT_STATUSES.has(String(resource.status))) {
          problems.push({ path: `${path}.status`, message: "must be a DiagnosticReport status" });
        }
        if (!isRecord(resource.code)) problems.push({ path: `${path}.code`, message: "missing" });
        if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
        if (resource.result !== undefined) {
          if (!Array.isArray(resource.result)) {
            problems.push({ path: `${path}.result`, message: "must be an array of references" });
          } else {
            resource.result.forEach((item, resultIndex) => {
              if (!hasReference(item)) {
                problems.push({ path: `${path}.result[${resultIndex}]`, message: "must be a reference" });
              }
            });
          }
        }
        break;
      }
      case "Invoice": {
        if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
        for (const moneyField of ["totalNet", "totalGross"]) {
          const money = resource[moneyField];
          if (money !== undefined && (!isRecord(money) || typeof money.value !== "number")) {
            problems.push({ path: `${path}.${moneyField}`, message: "must be a Money object with a numeric value" });
          }
        }
        break;
      }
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
