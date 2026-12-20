/**
 * FHIR profile URLs, code-system licence register and section constants shared by
 * the resource builders, the NRCeS/IPS profile builders and the offline validator.
 *
 * Clean-room constants only: no terminology content is bundled beyond the minimal
 * IPS LOINC code set (attribution below) and HL7 CodeSystem URLs. SNOMED CT,
 * ICD-10/11 and the full LOINC catalogue are deliberately not bundled; they are
 * registered as `bundled: "none"` so the validator can flag any use until the
 * terminology licence gate (SA10) registers them.
 */

export const UCUM_SYSTEM = "http://unitsofmeasure.org";
export const LOINC_SYSTEM = "http://loinc.org";
export const HL7_TERMINOLOGY_PREFIX = "http://terminology.hl7.org/CodeSystem/";
export const SANCHO_SYSTEM_PREFIX = "urn:sancho:";

/** LOINC attribution required by the LOINC licence when the minimal code set is used. */
export const LOINC_ATTRIBUTION =
  "This material contains content from LOINC (http://loinc.org). LOINC is copyright " +
  "1995-2026, Regenstrief Institute, Inc. and the Logical Observation Identifiers Names " +
  "and Codes (LOINC) Committee and is available at no cost under the license at " +
  "http://loinc.org/license. LOINC is a registered United States trademark of " +
  "Regenstrief Institute, Inc.";

/**
 * The only LOINC codes bundled with Sancho: the IPS document type and the IPS
 * section codes used by the R4 patient summary builder. Displays are the exact
 * LOINC long common names (not renamed).
 */
export const IPS_LOINC = {
  "60591-5": "Patient summary Document",
  "11450-4": "Problem List",
  "48765-2": "Allergies and Intolerances",
  "10160-0": "Medication Summary",
  "11369-6": "Immunizations",
  "30954-2": "Results",
} as const;

export const IPS_LOINC_CODES: ReadonlySet<string> = new Set(Object.keys(IPS_LOINC));

export interface FhirCodeSystemEntry {
  readonly system: string;
  readonly match: "exact" | "prefix";
  readonly licence: string;
  readonly attribution?: string;
  readonly bundled: "minimal-codes" | "custom" | "hl7-terminology" | "none";
  readonly allowedCodes?: ReadonlySet<string>;
  readonly note: string;
}

const UCUM_MINIMAL_UNITS: ReadonlySet<string> = new Set([
  "1",
  "%",
  "d",
  "h",
  "min",
  "mg",
  "g",
  "kg",
  "mL",
  "L",
  "cm",
  "mm",
  "/min",
]);

/**
 * Licence register for every code system a Sancho FHIR bundle may carry.
 * `npm run licences` covers npm packages; this table covers terminology systems.
 * A coding whose system is not registered, or whose system is registered with
 * `bundled: "none"`, is flagged by `validateFhirR4Bundle`.
 */
export const FHIR_CODE_SYSTEMS: readonly FhirCodeSystemEntry[] = [
  {
    system: SANCHO_SYSTEM_PREFIX,
    match: "prefix",
    licence: "Apache-2.0 (Sancho-local identifier, no external terminology)",
    bundled: "custom",
    note: "Sancho-local identifier; not a clinical terminology.",
  },
  {
    system: UCUM_SYSTEM,
    match: "exact",
    licence: "UCUM licence (attribution; redistribution terms to verify in SA10)",
    bundled: "minimal-codes",
    allowedCodes: UCUM_MINIMAL_UNITS,
    note: "Minimal unit codes only; no full UCUM table bundled.",
  },
  {
    system: LOINC_SYSTEM,
    match: "exact",
    licence: "LOINC licence (attribution, no renamed displays; http://loinc.org/license)",
    attribution: LOINC_ATTRIBUTION,
    bundled: "minimal-codes",
    allowedCodes: IPS_LOINC_CODES,
    note: "Minimal IPS code subset only; full LOINC catalogue not bundled.",
  },
  {
    system: HL7_TERMINOLOGY_PREFIX,
    match: "prefix",
    licence: "HL7 FHIR terminology (CC0; HL7 trademark)",
    bundled: "hl7-terminology",
    note: "Standard HL7 CodeSystem URLs referenced, no external terminology package bundled.",
  },
  {
    system: "http://snomed.info/sct",
    match: "exact",
    licence: "SNOMED CT affiliate licence (NRCeS/MLDS in India); registration required",
    bundled: "none",
    note: "SNOMED CT is not bundled; register in SA10 before emitting SNOMED codings.",
  },
  {
    system: "http://hl7.org/fhir/sid/icd-10",
    match: "exact",
    licence: "WHO ICD-10 licence (varies by use); registration required",
    bundled: "none",
    note: "ICD-10 is not bundled; register in SA10 before emitting ICD-10 codings.",
  },
  {
    system: "http://hl7.org/fhir/sid/icd-11",
    match: "exact",
    licence: "WHO ICD-11 CC BY-ND 3.0 IGO; registration required",
    bundled: "none",
    note: "ICD-11 is not bundled; register in SA10 before emitting ICD-11 codings.",
  },
];

/** Returns a value-free problem message when a coding system/code is not permitted. */
export function codeSystemProblem(system: string, code: string | undefined): string | undefined {
  const entry = FHIR_CODE_SYSTEMS.find((candidate) =>
    candidate.match === "exact" ? candidate.system === system : system.startsWith(candidate.system),
  );
  if (entry === undefined) {
    return "unregistered code system (see the FHIR code-system licence register)";
  }
  if (entry.bundled === "none") {
    return `code system not bundled (see the FHIR code-system licence register: ${entry.system === "http://snomed.info/sct" ? "SNOMED CT" : entry.system === "http://hl7.org/fhir/sid/icd-10" ? "ICD-10" : entry.system === "http://hl7.org/fhir/sid/icd-11" ? "ICD-11" : "restricted terminology"})`;
  }
  if (entry.allowedCodes !== undefined && (code === undefined || !entry.allowedCodes.has(code))) {
    return "code not in the minimal permitted set (see the FHIR code-system licence register)";
  }
  return undefined;
}

export const NRCES_PROFILE_BASE = "https://nrces.in/ndhm/fhir/r4/StructureDefinition";
export const NRCES_DOCUMENT_BUNDLE_PROFILE = `${NRCES_PROFILE_BASE}/DocumentBundle`;

export const NDHM_PROFILE_KEYS = [
  "opconsult",
  "prescription",
  "wellness",
  "healthdocument",
  "diagnosticreport",
  "discharge",
  "immunization",
  "invoice",
] as const;
export type NdhmProfileKey = (typeof NDHM_PROFILE_KEYS)[number];

export interface NdhmProfileDefinition {
  readonly key: NdhmProfileKey;
  readonly recordProfile: string;
  readonly documentTypeText: string;
  readonly title: string;
}

/**
 * NRCeS IG 6.5.0 clinical/billing artifacts (profiles on Composition), plus the
 * DocumentBundle profile on the Bundle. Official URLs verified from the published
 * IG pages on 2026-12-19.
 */
export const NDHM_PROFILES: Readonly<Record<NdhmProfileKey, NdhmProfileDefinition>> = {
  opconsult: {
    key: "opconsult",
    recordProfile: `${NRCES_PROFILE_BASE}/OPConsultRecord`,
    documentTypeText: "Outpatient consultation record",
    title: "Outpatient consultation record",
  },
  prescription: {
    key: "prescription",
    recordProfile: `${NRCES_PROFILE_BASE}/PrescriptionRecord`,
    documentTypeText: "Prescription record",
    title: "Prescription record",
  },
  wellness: {
    key: "wellness",
    recordProfile: `${NRCES_PROFILE_BASE}/WellnessRecord`,
    documentTypeText: "Wellness record",
    title: "Wellness record",
  },
  healthdocument: {
    key: "healthdocument",
    recordProfile: `${NRCES_PROFILE_BASE}/HealthDocumentRecord`,
    documentTypeText: "Health document record",
    title: "Health document record",
  },
  diagnosticreport: {
    key: "diagnosticreport",
    recordProfile: `${NRCES_PROFILE_BASE}/DiagnosticReportRecord`,
    documentTypeText: "Diagnostic report record",
    title: "Diagnostic report record",
  },
  discharge: {
    key: "discharge",
    recordProfile: `${NRCES_PROFILE_BASE}/DischargeSummaryRecord`,
    documentTypeText: "Discharge summary record",
    title: "Discharge summary record",
  },
  immunization: {
    key: "immunization",
    recordProfile: `${NRCES_PROFILE_BASE}/ImmunizationRecord`,
    documentTypeText: "Immunization record",
    title: "Immunization record",
  },
  invoice: {
    key: "invoice",
    recordProfile: `${NRCES_PROFILE_BASE}/InvoiceRecord`,
    documentTypeText: "Invoice record",
    title: "Invoice record",
  },
};

export const IPS_CANONICAL = "http://hl7.org/fhir/uv/ips";
export const IPS_BUNDLE_PROFILE = `${IPS_CANONICAL}/StructureDefinition/Bundle-uv-ips`;
export const IPS_COMPOSITION_PROFILE = `${IPS_CANONICAL}/StructureDefinition/Composition-uv-ips`;

export const IPS_SECTIONS = [
  { key: "problems", code: "11450-4", display: "Problem List", required: true },
  { key: "allergies", code: "48765-2", display: "Allergies and Intolerances", required: true },
  { key: "medications", code: "10160-0", display: "Medication Summary", required: true },
  { key: "immunizations", code: "11369-6", display: "Immunizations", required: true },
  { key: "results", code: "30954-2", display: "Results", required: false },
] as const;
export type IpsSectionKey = (typeof IPS_SECTIONS)[number]["key"];

const NRCES_RESOURCE_PROFILE_NAMES = [
  "Patient",
  "Encounter",
  "Condition",
  "AllergyIntolerance",
  "Immunization",
  "Observation",
  "MedicationRequest",
  "DocumentReference",
  "DiagnosticReportLab",
  "Invoice",
  "Organization",
  "Practitioner",
] as const;

const IPS_RESOURCE_PROFILE_NAMES = [
  "Patient-uv-ips",
  "AllergyIntolerance-uv-ips",
  "Condition-uv-ips",
  "MedicationRequest-uv-ips",
  "MedicationStatement-uv-ips",
  "Immunization-uv-ips",
  "Observation-uv-ips",
  "DiagnosticReport-uv-ips",
  "Practitioner-uv-ips",
  "Organization-uv-ips",
  "DocumentReference-uv-ips",
  "Medication-uv-ips",
  "Procedure-uv-ips",
] as const;

/** Known profile URLs emitted by Sancho builders; anything else fails structural validation. */
export const KNOWN_PROFILE_URLS: ReadonlySet<string> = new Set([
  NRCES_DOCUMENT_BUNDLE_PROFILE,
  ...Object.values(NDHM_PROFILES).map((profile) => profile.recordProfile),
  ...NRCES_RESOURCE_PROFILE_NAMES.map((name) => `${NRCES_PROFILE_BASE}/${name}`),
  IPS_BUNDLE_PROFILE,
  IPS_COMPOSITION_PROFILE,
  ...IPS_RESOURCE_PROFILE_NAMES.map((name) => `${IPS_CANONICAL}/StructureDefinition/${name}`),
]);

export function isKnownProfileUrl(url: string): boolean {
  return KNOWN_PROFILE_URLS.has(url);
}

export function isNdhmProfileKey(value: string): value is NdhmProfileKey {
  return (NDHM_PROFILE_KEYS as readonly string[]).includes(value);
}
