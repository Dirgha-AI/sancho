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
    recorded: record.createdAtISO,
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

  const first = resources[0];
  if (first !== null && first !== undefined && first.resourceType !== "Composition") {
    problems.push({ path: "entry[0].resource", message: "a document bundle starts with a Composition" });
  }

  resources.forEach((resource, index) => {
    if (resource === null) return;
    checkFhirResource(resource, `entry[${index}].resource`, problems);
  });
  problems.push(...unresolvedReferences(resources, (index) => `entry[${index}].resource`));

  if (typeof bundle.total === "number" && bundle.total !== resources.length) {
    problems.push({ path: "total", message: "does not match the entry count" });
  }

  return problems;
}

/** Structural checks for one resource. Shared by the bundle validator and validateFhirResources. */
function checkFhirResource(resource: Record<string, unknown>, path: string, problems: FhirProblem[]): void {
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
      break;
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
    case "Patient":
      if (resource.identifier !== undefined && !Array.isArray(resource.identifier)) {
        problems.push({ path: `${path}.identifier`, message: "must be an array when present" });
      }
      break;
    case "Encounter":
      if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
      if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
      break;
    case "Flag":
      if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
      if (!isRecord(resource.code)) problems.push({ path: `${path}.code`, message: "missing" });
      if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
      break;
    case "Communication": {
      if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
      const payload = Array.isArray(resource.payload) ? resource.payload : [];
      const first = payload[0];
      const hasContent =
        isRecord(first) && (typeof first.contentString === "string" || hasReference(first.contentReference));
      if (!hasContent) problems.push({ path: `${path}.payload`, message: "missing payload content" });
      break;
    }
    case "Consent":
      if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
      if (!isRecord(resource.scope)) problems.push({ path: `${path}.scope`, message: "missing" });
      if (!hasReference(resource.patient)) problems.push({ path: `${path}.patient`, message: "missing patient reference" });
      break;
    case "Binary":
      if (typeof resource.contentType !== "string") problems.push({ path: `${path}.contentType`, message: "missing" });
      break;
    case "DocumentReference":
      if (typeof resource.status !== "string") problems.push({ path: `${path}.status`, message: "missing" });
      if (!hasReference(resource.subject)) problems.push({ path: `${path}.subject`, message: "missing subject reference" });
      break;
    default:
      break;
  }
}

function collectReferences(value: unknown, path: string, out: { path: string; reference: string }[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectReferences(item, `${path}[${index}]`, out));
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  if (typeof value.reference === "string" && value.reference.length > 0) {
    out.push({ path, reference: value.reference });
  }
  for (const [key, entry] of Object.entries(value)) {
    collectReferences(entry, `${path}.${key}`, out);
  }
}

/**
 * Reference integrity over a resource set: every `urn:uuid:` or relative
 * `<Type>/<id>` reference must resolve to a resource in the set. Contained
 * (`#…`) and absolute-URL references are out of scope for this offline
 * check. Messages never include reference values.
 */
function unresolvedReferences(
  resources: readonly (Record<string, unknown> | null)[],
  pathFor: (index: number) => string,
): FhirProblem[] {
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const resource of resources) {
    if (resource === null) {
      continue;
    }
    if (typeof resource.id === "string") {
      ids.add(resource.id);
      if (typeof resource.resourceType === "string") {
        keys.add(`${resource.resourceType}/${resource.id}`);
      }
    }
  }
  const problems: FhirProblem[] = [];
  resources.forEach((resource, index) => {
    if (resource === null) {
      return;
    }
    const found: { path: string; reference: string }[] = [];
    collectReferences(resource, pathFor(index), found);
    for (const item of found) {
      const reference = item.reference;
      if (reference.startsWith("#")) {
        continue;
      }
      if (reference.startsWith("urn:uuid:")) {
        if (!ids.has(reference.slice("urn:uuid:".length))) {
          problems.push({ path: item.path, message: "reference does not resolve within the set" });
        }
        continue;
      }
      const match = /^([A-Z][A-Za-z]*)\/([^/]+)(?:\/.*)?$/.exec(reference);
      if (match !== null && !keys.has(`${match[1]}/${match[2]}`)) {
        problems.push({ path: item.path, message: "reference does not resolve within the set" });
      }
    }
  });
  return problems;
}

/**
 * Structural validation for a bare resource set (the store mapping in
 * fhir/mapping.ts), offline. This is the same check the bundle validator
 * runs, plus reference integrity across the set. It is not the full FHIR
 * validator — that is the HAPI validator container (scripts/validate-fhir.mjs),
 * run when a server is chosen; labelled follow-on in docs/fhir-mapping.md.
 */
export function validateFhirResources(resources: readonly unknown[]): FhirProblem[] {
  const problems: FhirProblem[] = [];
  const records = resources.map((resource, index) => {
    if (!isRecord(resource)) {
      problems.push({ path: `resources[${index}]`, message: "not an object" });
      return null;
    }
    if (typeof resource.resourceType !== "string" || resource.resourceType.length === 0) {
      problems.push({ path: `resources[${index}].resourceType`, message: "missing resourceType" });
    }
    return resource;
  });
  records.forEach((resource, index) => {
    if (resource !== null) {
      checkFhirResource(resource, `resources[${index}]`, problems);
    }
  });
  problems.push(...unresolvedReferences(records, (index) => `resources[${index}]`));
  return problems;
}
