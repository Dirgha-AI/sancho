import type { CaseRecord } from "./case/schemas.js";
import {
  approvedPrescriptions,
  base64Utf8,
  fhirFullUrlFor,
  type FhirBundleEntry,
  type FhirR4Bundle,
  type FhirResource,
} from "./fhir.js";
import {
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
  type AllergyIntoleranceInput,
  type ConditionInput,
  type DiagnosticReportInput,
  type EncounterInput,
  type FhirCoding,
  type ImmunizationInput,
} from "./fhir-clinical.js";
import {
  HL7_TERMINOLOGY_PREFIX,
  IPS_BUNDLE_PROFILE,
  IPS_CANONICAL,
  IPS_COMPOSITION_PROFILE,
  IPS_LOINC,
  IPS_SECTIONS,
  LOINC_SYSTEM,
  NDHM_PROFILES,
  NRCES_DOCUMENT_BUNDLE_PROFILE,
  NRCES_PROFILE_BASE,
  UCUM_SYSTEM,
  type IpsSectionKey,
  type NdhmProfileKey,
} from "./fhir-registry.js";

const LIST_EMPTY_REASON_SYSTEM = `${HL7_TERMINOLOGY_PREFIX}list-empty-reason`;

function withProfile(resource: FhirResource, profileUrl: string): FhirResource {
  const existingMeta =
    typeof resource["meta"] === "object" && resource["meta"] !== null && !Array.isArray(resource["meta"])
      ? (resource["meta"] as Record<string, unknown>)
      : {};
  return { ...resource, meta: { ...existingMeta, profile: [profileUrl] } };
}

function entryFor(resource: FhirResource): FhirBundleEntry {
  return { fullUrl: fhirFullUrlFor(resource), resource };
}

function profileForResource(name: string): string {
  return `${NRCES_PROFILE_BASE}/${name}`;
}

function ipsProfileForResource(name: string): string {
  return `${IPS_CANONICAL}/StructureDefinition/${name}-uv-ips`;
}

function loincSectionCode(code: keyof typeof IPS_LOINC): Record<string, unknown> {
  return {
    coding: [{ system: LOINC_SYSTEM, code, display: IPS_LOINC[code] }],
    text: IPS_LOINC[code],
  };
}

export interface NdhmPatientInput {
  readonly id: string;
  readonly identifierValue?: string;
  readonly gender?: "male" | "female" | "other" | "unknown";
  readonly birthDate?: string;
  readonly nameText?: string;
}

export interface NdhmMedicationInput {
  readonly id: string;
  readonly status?: "active" | "completed" | "stopped" | "on-hold" | "cancelled" | "entered-in-error" | "draft" | "unknown";
  readonly intent?: "order" | "plan" | "proposal";
  readonly medicationText: string;
  readonly authoredOn?: string;
  readonly requesterDisplay?: string;
  readonly instructionText?: string;
  readonly durationDays?: number;
  readonly timesOfDay?: readonly string[];
}

export interface NdhmDocumentReferenceInput {
  readonly id: string;
  readonly status?: "current" | "superseded" | "entered-in-error";
  readonly date?: string;
  readonly title: string;
  readonly contentType: string;
  readonly language?: string;
  readonly dataBase64?: string;
  readonly url?: string;
}

export interface NdhmObservationInput {
  readonly id: string;
  readonly status: "preliminary" | "final" | "amended" | "entered-in-error";
  readonly codeText: string;
  readonly code?: FhirCoding;
  readonly categoryText?: string;
  readonly valueString?: string;
  readonly valueQuantity?: { readonly value: number; readonly unit: string; readonly code: string };
  readonly effectiveDateTime?: string;
  readonly note?: string;
}

export interface NdhmInvoiceInput {
  readonly id: string;
  readonly status: "draft" | "issued" | "balanced" | "cancelled" | "entered-in-error";
  readonly date?: string;
  readonly issuerDisplay?: string;
  readonly totalNet?: number;
  readonly totalGross?: number;
  readonly currency?: string;
  readonly lineItems?: readonly { readonly description: string; readonly amount: number }[];
}

export interface NdhmDocumentInput {
  readonly documentId: string;
  readonly profile: NdhmProfileKey;
  readonly date: string;
  readonly title?: string;
  readonly authorDisplay?: string;
  readonly patient: NdhmPatientInput;
  readonly encounter?: Omit<EncounterInput, "subjectReference">;
  readonly conditions?: readonly Omit<ConditionInput, "subjectReference" | "encounterReference">[];
  readonly allergies?: readonly Omit<AllergyIntoleranceInput, "patientReference">[];
  readonly immunizations?: readonly Omit<ImmunizationInput, "patientReference" | "encounterReference">[];
  readonly observations?: readonly NdhmObservationInput[];
  readonly diagnosticReports?: readonly (Omit<
    DiagnosticReportInput,
    "subjectReference" | "encounterReference" | "resultReferences"
  > & { readonly resultObservationIds?: readonly string[] })[];
  readonly medications?: readonly NdhmMedicationInput[];
  readonly documentReferences?: readonly NdhmDocumentReferenceInput[];
  readonly invoice?: NdhmInvoiceInput;
}

function buildPatient(input: NdhmPatientInput, profileUrl: string): FhirResource {
  return withProfile(
    {
      resourceType: "Patient",
      id: input.id,
      identifier: [{ system: "urn:sancho:pseudonymous-case", value: input.identifierValue ?? input.id }],
      ...(input.nameText === undefined ? {} : { name: [{ text: input.nameText }] }),
      ...(input.gender === undefined ? {} : { gender: input.gender }),
      ...(input.birthDate === undefined ? {} : { birthDate: input.birthDate }),
    },
    profileUrl,
  );
}

function buildObservation(
  input: NdhmObservationInput,
  patientReference: string,
  profileUrl: string,
): FhirResource {
  const code: Record<string, unknown> = {
    ...(input.code === undefined ? {} : { coding: [{ ...input.code }] }),
    text: input.codeText,
  };
  return withProfile(
    {
      resourceType: "Observation",
      id: input.id,
      status: input.status,
      ...(input.categoryText === undefined ? {} : { category: [{ text: input.categoryText }] }),
      code,
      subject: { reference: patientReference },
      ...(input.effectiveDateTime === undefined ? {} : { effectiveDateTime: input.effectiveDateTime }),
      ...(input.valueString === undefined ? {} : { valueString: input.valueString }),
      ...(input.valueQuantity === undefined
        ? {}
        : {
            valueQuantity: {
              value: input.valueQuantity.value,
              unit: input.valueQuantity.unit,
              system: UCUM_SYSTEM,
              code: input.valueQuantity.code,
            },
          }),
      ...(input.note === undefined ? {} : { note: [{ text: input.note }] }),
    },
    profileUrl,
  );
}

function buildMedicationRequest(
  input: NdhmMedicationInput,
  patientReference: string,
  encounterReference: string | undefined,
  profileUrl: string,
): FhirResource {
  return withProfile(
    {
      resourceType: "MedicationRequest",
      id: input.id,
      status: input.status ?? "active",
      intent: input.intent ?? "order",
      medicationCodeableConcept: { text: input.medicationText },
      subject: { reference: patientReference },
      ...(encounterReference === undefined ? {} : { encounter: { reference: encounterReference } }),
      ...(input.authoredOn === undefined ? {} : { authoredOn: input.authoredOn }),
      ...(input.requesterDisplay === undefined ? {} : { requester: { display: input.requesterDisplay } }),
      ...(input.instructionText === undefined &&
      input.durationDays === undefined &&
      input.timesOfDay === undefined
        ? {}
        : {
            dosageInstruction: [
              {
                ...(input.instructionText === undefined
                  ? {}
                  : { patientInstruction: input.instructionText }),
                ...(input.durationDays === undefined && input.timesOfDay === undefined
                  ? {}
                  : {
                      timing: {
                        ...(input.timesOfDay === undefined
                          ? {}
                          : { code: { text: input.timesOfDay.join(", ") } }),
                        ...(input.durationDays === undefined
                          ? {}
                          : {
                              repeat: {
                                boundsDuration: {
                                  value: input.durationDays,
                                  unit: "d",
                                  system: UCUM_SYSTEM,
                                  code: "d",
                                },
                              },
                            }),
                      },
                    }),
              },
            ],
          }),
    },
    profileUrl,
  );
}

function buildDocumentReference(
  input: NdhmDocumentReferenceInput,
  patientReference: string,
  profileUrl: string,
): FhirResource {
  return withProfile(
    {
      resourceType: "DocumentReference",
      id: input.id,
      status: input.status ?? "current",
      subject: { reference: patientReference },
      ...(input.date === undefined ? {} : { date: input.date }),
      type: { text: input.title },
      content: [
        {
          attachment: {
            contentType: input.contentType,
            ...(input.language === undefined ? {} : { language: input.language }),
            ...(input.dataBase64 === undefined ? {} : { data: input.dataBase64 }),
            ...(input.url === undefined ? {} : { url: input.url }),
            title: input.title,
          },
        },
      ],
    },
    profileUrl,
  );
}

function buildInvoice(
  input: NdhmInvoiceInput,
  patientReference: string,
  profileUrl: string,
): FhirResource {
  const currency = input.currency ?? "INR";
  const money = (value: number) => ({ value, currency });
  return withProfile(
    {
      resourceType: "Invoice",
      id: input.id,
      status: input.status,
      subject: { reference: patientReference },
      ...(input.date === undefined ? {} : { date: input.date }),
      ...(input.issuerDisplay === undefined ? {} : { issuer: { display: input.issuerDisplay } }),
      ...(input.totalNet === undefined ? {} : { totalNet: money(input.totalNet) }),
      ...(input.totalGross === undefined ? {} : { totalGross: money(input.totalGross) }),
      ...(input.lineItems === undefined
        ? {}
        : {
            lineItem: input.lineItems.map((item, index) => ({
              sequence: index + 1,
              chargeItemCodeableConcept: { text: item.description },
              priceComponent: [
                {
                  type: "base",
                  amount: money(item.amount),
                },
              ],
            })),
          }),
    },
    profileUrl,
  );
}

function ndhmSection(
  key: string,
  title: string,
  resources: readonly FhirResource[],
): Record<string, unknown> {
  return {
    title,
    code: {
      coding: [{ system: "urn:sancho:ndhm-section", code: key, display: title }],
      text: title,
    },
    entry: resources.map((resource) => ({ reference: fhirFullUrlFor(resource) })),
  };
}

/**
 * Builds a synthetic NRCeS IG 6.5.0 profile-shaped document Bundle: the Bundle
 * carries `DocumentBundle`, the Composition carries the requested record profile
 * URL, and clinical resources carry the matching resource profile URLs.
 *
 * Honesty: NRCeS profile conformance requires SNOMED CT-bound type and section
 * codings that are not licensed/bundled here, so this is profile-shaped output,
 * not a validator-verified NRCeS-conformant bundle.
 */
export function toNdhmProfileBundle(input: NdhmDocumentInput): FhirR4Bundle {
  const definition = NDHM_PROFILES[input.profile];
  const patient = buildPatient(input.patient, profileForResource("Patient"));
  const patientReference = fhirFullUrlFor(patient);

  const encounter =
    input.encounter === undefined
      ? undefined
      : withProfile(
          toFhirEncounter({ ...input.encounter, subjectReference: patientReference }),
          profileForResource("Encounter"),
        );
  const encounterReference = encounter === undefined ? undefined : fhirFullUrlFor(encounter);

  const conditions = (input.conditions ?? []).map((condition) =>
    withProfile(
      toFhirCondition({
        ...condition,
        subjectReference: patientReference,
        ...(encounterReference === undefined ? {} : { encounterReference }),
      }),
      profileForResource("Condition"),
    ),
  );
  const allergies = (input.allergies ?? []).map((allergy) =>
    withProfile(
      toFhirAllergyIntolerance({ ...allergy, patientReference }),
      profileForResource("AllergyIntolerance"),
    ),
  );
  const immunizations = (input.immunizations ?? []).map((immunization) =>
    withProfile(
      toFhirImmunization({
        ...immunization,
        patientReference,
        ...(encounterReference === undefined ? {} : { encounterReference }),
      }),
      profileForResource("Immunization"),
    ),
  );
  const observations = (input.observations ?? []).map((observation) =>
    buildObservation(observation, patientReference, profileForResource("Observation")),
  );
  const diagnosticReports = (input.diagnosticReports ?? []).map((report) => {
    const { resultObservationIds, ...rest } = report;
    return withProfile(
      toFhirDiagnosticReport({
        ...rest,
        subjectReference: patientReference,
        ...(encounterReference === undefined ? {} : { encounterReference }),
        ...(resultObservationIds === undefined
          ? {}
          : {
              resultReferences: resultObservationIds.map((id) =>
                fhirFullUrlFor({ resourceType: "Observation", id }),
              ),
            }),
      }),
      profileForResource("DiagnosticReportLab"),
    );
  });
  const medications = (input.medications ?? []).map((medication) =>
    buildMedicationRequest(
      medication,
      patientReference,
      encounterReference,
      profileForResource("MedicationRequest"),
    ),
  );
  const documents = (input.documentReferences ?? []).map((document) =>
    buildDocumentReference(document, patientReference, profileForResource("DocumentReference")),
  );
  const invoice =
    input.invoice === undefined
      ? undefined
      : buildInvoice(input.invoice, patientReference, profileForResource("Invoice"));

  const sections: Record<string, unknown>[] = [];
  if (encounter !== undefined) sections.push(ndhmSection("encounter", "Encounter", [encounter]));
  if (conditions.length > 0) sections.push(ndhmSection("conditions", "Problems", conditions));
  if (allergies.length > 0) sections.push(ndhmSection("allergies", "Allergies", allergies));
  if (immunizations.length > 0) {
    sections.push(ndhmSection("immunizations", "Immunizations", immunizations));
  }
  if (observations.length > 0) sections.push(ndhmSection("observations", "Observations", observations));
  if (diagnosticReports.length > 0) {
    sections.push(ndhmSection("diagnostic-reports", "Diagnostic reports", diagnosticReports));
  }
  if (medications.length > 0) sections.push(ndhmSection("medications", "Medications", medications));
  if (documents.length > 0) sections.push(ndhmSection("documents", "Documents", documents));
  if (invoice !== undefined) sections.push(ndhmSection("invoice", "Invoice", [invoice]));

  const composition: FhirResource = withProfile(
    {
      resourceType: "Composition",
      id: `composition-${input.documentId}`,
      status: "final",
      type: {
        coding: [
          {
            system: "urn:sancho:ndhm-document-type",
            code: definition.key,
            display: definition.documentTypeText,
          },
        ],
        text: definition.documentTypeText,
      },
      subject: { reference: patientReference },
      ...(encounterReference === undefined ? {} : { encounter: { reference: encounterReference } }),
      date: input.date,
      author: [{ display: input.authorDisplay ?? "Synthetic Clinician" }],
      title: input.title ?? definition.title,
      section:
        sections.length === 0
          ? [
              {
                title: "Summary",
                code: {
                  coding: [{ system: "urn:sancho:ndhm-section", code: "summary", display: "Summary" }],
                  text: "Summary",
                },
                text: "Synthetic profile-shaped document with no clinical entries.",
              },
            ]
          : sections,
    },
    definition.recordProfile,
  );

  const resources: FhirResource[] = [
    composition,
    patient,
    ...(encounter === undefined ? [] : [encounter]),
    ...conditions,
    ...allergies,
    ...immunizations,
    ...observations,
    ...diagnosticReports,
    ...medications,
    ...documents,
    ...(invoice === undefined ? [] : [invoice]),
  ];

  return {
    resourceType: "Bundle",
    id: `bundle-${input.documentId}`,
    meta: { profile: [NRCES_DOCUMENT_BUNDLE_PROFILE] },
    identifier: { system: "urn:sancho:ndhm-document", value: input.documentId },
    type: "document",
    timestamp: input.date,
    entry: resources.map(entryFor),
  };
}

export interface IpsSummaryInput {
  readonly documentId: string;
  readonly date: string;
  readonly title?: string;
  readonly authorDisplay?: string;
  readonly patient: NdhmPatientInput;
  readonly conditions?: readonly Omit<ConditionInput, "subjectReference" | "encounterReference">[];
  readonly allergies?: readonly Omit<AllergyIntoleranceInput, "patientReference">[];
  readonly medications?: readonly NdhmMedicationInput[];
  readonly immunizations?: readonly Omit<ImmunizationInput, "patientReference" | "encounterReference">[];
  readonly observations?: readonly NdhmObservationInput[];
  readonly diagnosticReports?: readonly (Omit<
    DiagnosticReportInput,
    "subjectReference" | "encounterReference" | "resultReferences"
  > & { readonly resultObservationIds?: readonly string[] })[];
}

function ipsSection(
  section: (typeof IPS_SECTIONS)[number],
  resources: readonly FhirResource[],
): Record<string, unknown> {
  const base = {
    title: section.display,
    code: loincSectionCode(section.code as keyof typeof IPS_LOINC),
  };
  if (resources.length > 0) {
    return {
      ...base,
      entry: resources.map((resource) => ({ reference: fhirFullUrlFor(resource) })),
    };
  }
  return {
    ...base,
    text: `No entries recorded for ${section.display} in this synthetic summary.`,
    emptyReason: {
      coding: [{ system: LIST_EMPTY_REASON_SYSTEM, code: "nilknown", display: "Nil Known" }],
      text: "Nil Known",
    },
  };
}

/**
 * Builds an IPS R4 patient summary Bundle with the required Composition sections
 * (Problem List, Allergies and Intolerances, Medication Summary, Immunizations)
 * plus Results when present. Uses only the minimal licensed LOINC code set.
 * External IPS validation has not been run; this is structurally checked offline.
 */
export function toIpsR4Bundle(input: IpsSummaryInput): FhirR4Bundle {
  const patient = buildPatient(input.patient, ipsProfileForResource("Patient"));
  const patientReference = fhirFullUrlFor(patient);

  const conditions = (input.conditions ?? []).map((condition) =>
    withProfile(
      toFhirCondition({ ...condition, subjectReference: patientReference }),
      ipsProfileForResource("Condition"),
    ),
  );
  const allergies = (input.allergies ?? []).map((allergy) =>
    withProfile(
      toFhirAllergyIntolerance({ ...allergy, patientReference }),
      ipsProfileForResource("AllergyIntolerance"),
    ),
  );
  const medications = (input.medications ?? []).map((medication) =>
    buildMedicationRequest(medication, patientReference, undefined, ipsProfileForResource("MedicationRequest")),
  );
  const immunizations = (input.immunizations ?? []).map((immunization) =>
    withProfile(
      toFhirImmunization({ ...immunization, patientReference }),
      ipsProfileForResource("Immunization"),
    ),
  );
  const observations = (input.observations ?? []).map((observation) =>
    buildObservation(observation, patientReference, ipsProfileForResource("Observation")),
  );
  const diagnosticReports = (input.diagnosticReports ?? []).map((report) => {
    const { resultObservationIds, ...rest } = report;
    return withProfile(
      toFhirDiagnosticReport({
        ...rest,
        subjectReference: patientReference,
        ...(resultObservationIds === undefined
          ? {}
          : {
              resultReferences: resultObservationIds.map((id) =>
                fhirFullUrlFor({ resourceType: "Observation", id }),
              ),
            }),
      }),
      ipsProfileForResource("DiagnosticReport"),
    );
  });

  const results: FhirResource[] = [...diagnosticReports, ...observations];
  const sectionResources: Readonly<Record<IpsSectionKey, readonly FhirResource[]>> = {
    problems: conditions,
    allergies,
    medications,
    immunizations,
    results,
  };
  const sections = IPS_SECTIONS.filter(
    (section) => section.required || sectionResources[section.key].length > 0,
  ).map((section) => ipsSection(section, sectionResources[section.key]));

  const composition: FhirResource = withProfile(
    {
      resourceType: "Composition",
      id: `composition-${input.documentId}`,
      status: "final",
      type: {
        coding: [{ system: LOINC_SYSTEM, code: "60591-5", display: IPS_LOINC["60591-5"] }],
        text: IPS_LOINC["60591-5"],
      },
      subject: { reference: patientReference },
      date: input.date,
      author: [{ display: input.authorDisplay ?? "Synthetic Clinician" }],
      title: input.title ?? "International Patient Summary",
      section: sections,
    },
    IPS_COMPOSITION_PROFILE,
  );

  const resources: FhirResource[] = [
    composition,
    patient,
    ...conditions,
    ...allergies,
    ...medications,
    ...immunizations,
    ...observations,
    ...diagnosticReports,
  ];

  return {
    resourceType: "Bundle",
    id: `bundle-${input.documentId}`,
    meta: { profile: [IPS_BUNDLE_PROFILE] },
    identifier: { system: "urn:sancho:ips-summary", value: input.documentId },
    type: "document",
    timestamp: input.date,
    entry: resources.map(entryFor),
  };
}

/** Maps a stored case to the shared profile input without inventing diagnoses or lab results. */
export function caseToNdhmDocumentInput(record: CaseRecord, profile: NdhmProfileKey): NdhmDocumentInput {
  const parsed = record;
  const observations: NdhmObservationInput[] = parsed.facts.map((fact) => ({
    id: `observation-${fact.id}`,
    status: fact.reviewStatus === "confirmed" || fact.reviewStatus === "edited" ? "final" : "preliminary",
    codeText: fact.key,
    code: { system: "urn:sancho:reported-fact", code: fact.id, display: fact.key },
    categoryText: "Intake reported fact",
    valueString: fact.clinicianValue ?? fact.value,
    effectiveDateTime: parsed.createdAtISO,
    ...(fact.originalText === undefined ? {} : { note: fact.originalText }),
  }));
  const medications: NdhmMedicationInput[] = approvedPrescriptions(parsed).map((prescription) => ({
    id: `medication-${prescription.id}`,
    status: "active",
    intent: "order",
    medicationText: `${prescription.medicineName} ${prescription.strength}`,
    authoredOn: prescription.approvedAtISO,
    requesterDisplay: prescription.clinicianId,
    instructionText: prescription.instructionText,
    ...(prescription.schedule.durationDays === undefined
      ? {}
      : { durationDays: prescription.schedule.durationDays }),
    timesOfDay: prescription.schedule.timesOfDay,
  }));
  const documents: NdhmDocumentReferenceInput[] = [];
  if (parsed.transcriptOriginal !== undefined || parsed.transcriptEnglish !== undefined) {
    const originalLanguage = parsed.languageDetected ?? parsed.languagesSpoken[0] ?? "und";
    const original = parsed.transcriptOriginal;
    const english = parsed.transcriptEnglish;
    documents.push({
      id: `document-${parsed.id}`,
      date: parsed.createdAtISO,
      title:
        original !== undefined && english !== undefined
          ? "Intake evidence and English translation"
          : original !== undefined
            ? "Original-language evidence"
            : "English translation",
      contentType: "text/plain; charset=utf-8",
      language: original !== undefined ? originalLanguage : "en",
      dataBase64: base64Utf8(original ?? english ?? ""),
    });
  }
  return {
    documentId: parsed.id,
    profile,
    date: parsed.createdAtISO,
    title: NDHM_PROFILES[profile].title,
    authorDisplay: "Sancho",
    patient: { id: parsed.id, identifierValue: parsed.id },
    encounter: {
      id: `encounter-${parsed.id}`,
      status: "finished",
      typeText: "Synthetic intake encounter",
      periodStart: parsed.createdAtISO,
      participantDisplay: "Synthetic Clinician",
    },
    observations,
    medications,
    documentReferences: documents,
  };
}

export function caseToIpsSummaryInput(record: CaseRecord): IpsSummaryInput {
  const ndhm = caseToNdhmDocumentInput(record, "opconsult");
  return {
    documentId: record.id,
    date: record.createdAtISO,
    title: "International Patient Summary",
    authorDisplay: "Sancho",
    patient: ndhm.patient,
    observations: ndhm.observations,
    medications: ndhm.medications,
  };
}

export function toNdhmProfileBundleFromCase(record: CaseRecord, profile: NdhmProfileKey): FhirR4Bundle {
  return toNdhmProfileBundle(caseToNdhmDocumentInput(record, profile));
}

export function toIpsR4BundleFromCase(record: CaseRecord): FhirR4Bundle {
  return toIpsR4Bundle(caseToIpsSummaryInput(record));
}

/* ------------------------------- R5 read/adapt path ------------------------------- */

type JsonObject = Record<string, unknown>;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function codeFromConcept(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isObject(value)) return undefined;
  if (typeof value["text"] === "string" && value["text"].length > 0) return value["text"];
  const coding = value["coding"];
  if (Array.isArray(coding)) {
    for (const item of coding) {
      if (isObject(item) && typeof item["code"] === "string") return item["code"];
    }
  }
  return undefined;
}

function codeableReferenceConcept(value: unknown): unknown {
  if (isObject(value) && "concept" in value) return value["concept"];
  if (isObject(value) && "reference" in value) return { reference: value["reference"] };
  return value;
}

function adaptMedicationRequest(resource: JsonObject): void {
  if (resource["medication"] !== undefined) {
    const medication = resource["medication"];
    if (isObject(medication)) {
      if (medication["concept"] !== undefined && resource["medicationCodeableConcept"] === undefined) {
        resource["medicationCodeableConcept"] = medication["concept"];
      } else if (medication["reference"] !== undefined && resource["medicationReference"] === undefined) {
        resource["medicationReference"] = isObject(medication["reference"])
          ? medication["reference"]
          : { reference: medication["reference"] };
      } else if (resource["medicationCodeableConcept"] === undefined) {
        resource["medicationCodeableConcept"] = medication;
      }
    }
    delete resource["medication"];
  }
  if (resource["dosage"] !== undefined && resource["dosageInstruction"] === undefined) {
    resource["dosageInstruction"] = resource["dosage"];
  }
  delete resource["dosage"];
  delete resource["informationSource"];
}

function adaptEncounter(resource: JsonObject): void {
  if (Array.isArray(resource["class"])) {
    const first = resource["class"][0];
    if (isObject(first)) {
      if (Array.isArray(first["coding"]) && isObject(first["coding"][0])) {
        resource["class"] = first["coding"][0];
      } else {
        resource["class"] = first;
      }
    }
  }
  const status = resource["status"];
  if (status === "completed" || status === "discontinued" || status === "discharged") {
    resource["status"] = "finished";
  }
  if (Array.isArray(resource["reason"])) {
    resource["reasonCode"] = resource["reason"]
      .map((item) => (isObject(item) && item["concept"] !== undefined ? item["concept"] : item))
      .filter(isObject);
    delete resource["reason"];
  }
  if (Array.isArray(resource["diagnosis"])) {
    resource["diagnosis"] = resource["diagnosis"].map((item) => {
      if (!isObject(item)) return item;
      const condition = item["condition"];
      if (isObject(condition) && condition["reference"] !== undefined) {
        const reference = condition["reference"];
        return {
          ...item,
          condition: isObject(reference) ? reference : { reference },
        };
      }
      if (isObject(condition) && isObject(condition["concept"])) {
        return { ...item, condition: condition["concept"] };
      }
      return item;
    });
  }
  if (resource["admission"] !== undefined && resource["hospitalization"] === undefined) {
    resource["hospitalization"] = resource["admission"];
  }
  delete resource["admission"];
  delete resource["subjectStatus"];
  delete resource["careTeam"];
}

function adaptCondition(resource: JsonObject): void {
  if (isObject(resource["verificationStatus"])) {
    const code = codeFromConcept(resource["verificationStatus"]);
    if (code !== undefined) resource["verificationStatus"] = code;
  }
}

function adaptAllergyIntolerance(resource: JsonObject): void {
  if (isObject(resource["type"])) {
    const code = codeFromConcept(resource["type"]);
    if (code !== undefined) resource["type"] = code;
  }
}

function adaptImmunization(resource: JsonObject): void {
  if (resource["administeredProduct"] !== undefined && resource["vaccineCode"] === undefined) {
    const concept = codeableReferenceConcept(resource["administeredProduct"]);
    if (isObject(concept)) resource["vaccineCode"] = concept;
  }
  delete resource["administeredProduct"];
  if (Array.isArray(resource["reason"])) {
    resource["reasonCode"] = resource["reason"]
      .map((item) => (isObject(item) && item["concept"] !== undefined ? item["concept"] : item))
      .filter(isObject);
    delete resource["reason"];
  }
  if (Array.isArray(resource["protocolApplied"])) {
    resource["protocolApplied"] = resource["protocolApplied"].map((item) => {
      if (!isObject(item)) return item;
      const adapted: JsonObject = { ...item };
      if (adapted["doseNumber"] !== undefined) {
        if (typeof adapted["doseNumber"] === "number") {
          adapted["doseNumberPositiveInt"] = adapted["doseNumber"];
        } else if (typeof adapted["doseNumber"] === "string") {
          adapted["doseNumberString"] = adapted["doseNumber"];
        }
        delete adapted["doseNumber"];
      }
      return adapted;
    });
  }
}

function adaptComposition(resource: JsonObject): void {
  if (Array.isArray(resource["event"])) {
    resource["event"] = resource["event"].map((item) =>
      isObject(item) && item["concept"] !== undefined ? item["concept"] : item,
    );
  }
  if (Array.isArray(resource["section"])) {
    resource["section"] = resource["section"].map((item) => {
      if (!isObject(item)) return item;
      const section: JsonObject = { ...item };
      if (Array.isArray(section["entry"])) {
        section["entry"] = section["entry"].map((entry) => {
          if (typeof entry === "string") return { reference: entry };
          if (isObject(entry) && typeof entry["reference"] === "string") return entry;
          return entry;
        });
      }
      return section;
    });
  }
}

/**
 * Translates R5-shaped resource input to the R4 shape Sancho emits where the
 * difference is mechanical (MedicationRequest.medication/dosage,
 * Encounter.class array/reason/diagnosis/admission, Condition.verificationStatus,
 * AllergyIntolerance.type, Immunization.administeredProduct/reason/doseNumber,
 * Composition.event/section.entry). Unknown R5-only fields are left untouched;
 * the offline R4 validator remains the gate.
 */
export function adaptR5ResourceToR4(input: unknown): FhirResource {
  if (!isObject(input)) throw new Error("invalid_fhir_resource:resource");
  const resourceType = input["resourceType"];
  const id = input["id"];
  if (typeof resourceType !== "string" || resourceType.length === 0) {
    throw new Error("invalid_fhir_resource:resourceType");
  }
  if (typeof id !== "string" || id.length === 0) throw new Error("invalid_fhir_resource:id");
  const resource = cloneJson(input);
  switch (resourceType) {
    case "MedicationRequest":
      adaptMedicationRequest(resource);
      break;
    case "Encounter":
      adaptEncounter(resource);
      break;
    case "Condition":
      adaptCondition(resource);
      break;
    case "AllergyIntolerance":
      adaptAllergyIntolerance(resource);
      break;
    case "Immunization":
      adaptImmunization(resource);
      break;
    case "Composition":
      adaptComposition(resource);
      break;
    default:
      break;
  }
  return resource as FhirResource;
}

/** Adapts an R5-shaped Bundle (and each entry resource) to an R4 document Bundle. */
export function adaptR5BundleToR4(input: unknown): FhirR4Bundle {
  if (!isObject(input)) throw new Error("invalid_fhir_resource:resource");
  if (input["resourceType"] !== "Bundle") throw new Error("invalid_fhir_resource:Bundle");
  if (!Array.isArray(input["entry"])) throw new Error("invalid_fhir_resource:entry");
  const bundle = cloneJson(input);
  const entries: FhirBundleEntry[] = [];
  for (const item of bundle["entry"] as unknown[]) {
    if (!isObject(item) || !isObject(item["resource"])) throw new Error("invalid_fhir_resource:entry");
    const resource = adaptR5ResourceToR4(item["resource"]);
    const fullUrl = typeof item["fullUrl"] === "string" ? item["fullUrl"] : fhirFullUrlFor(resource);
    entries.push({ fullUrl, resource });
  }
  const adapted: Record<string, unknown> = { ...bundle, entry: entries };
  if (typeof adapted["type"] !== "string") adapted["type"] = "document";
  return adapted as unknown as FhirR4Bundle;
}

/** Re-exported mappers keep the clinical resource surface in one place. */
export {
  fromFhirAllergyIntolerance,
  fromFhirCondition,
  fromFhirDiagnosticReport,
  fromFhirEncounter,
  fromFhirImmunization,
};
