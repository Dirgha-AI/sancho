/**
 * Regenerates the committed synthetic PHI-free FHIR fixtures in fixtures/fhir/.
 * Run after building packages/core:
 *   npm run build -w packages/core && node scripts/gen-fhir-fixtures.mjs
 *
 * Every identifier is a fixed synthetic UUID; names and clinical text are
 * placeholders ("Synthetic ..."). No real patient data is used.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  NDHM_PROFILE_KEYS,
  toIpsR4Bundle,
  toNdhmProfileBundle,
} from "../packages/core/dist/index.js";

const OUT = "fixtures/fhir";
mkdirSync(OUT, { recursive: true });

const DATE = "2026-12-02T10:00:00.000Z";
const PATIENT = {
  id: "90000000-0000-4000-8000-000000000001",
  identifierValue: "90000000-0000-4000-8000-000000000001",
  nameText: "Synthetic Patient",
  gender: "unknown",
  birthDate: "1990-01-01",
};
const ENCOUNTER = {
  id: "90000000-0000-4000-8000-000000000101",
  status: "finished",
  typeText: "Synthetic outpatient visit",
  periodStart: "2026-12-02T09:30:00.000Z",
  periodEnd: "2026-12-02T10:00:00.000Z",
  participantDisplay: "Synthetic Clinician",
};
const CONDITIONS = [
  {
    id: "90000000-0000-4000-8000-000000000201",
    codeText: "Synthetic condition",
    code: { system: "urn:sancho:condition-code", code: "synthetic-condition", display: "Synthetic condition" },
    clinicalStatus: "active",
    verificationStatus: "confirmed",
    onsetDateTime: "2026-11-01",
    recordedDate: "2026-11-18",
    note: "Synthetic clinical note.",
  },
];
const ALLERGIES = [
  {
    id: "90000000-0000-4000-8000-000000000301",
    codeText: "Synthetic allergen",
    code: { system: "urn:sancho:allergy-code", code: "synthetic-allergen", display: "Synthetic allergen" },
    clinicalStatus: "active",
    verificationStatus: "confirmed",
    type: "allergy",
    category: ["medication"],
    criticality: "high",
    onsetDateTime: "2020-01-01",
    recordedDate: "2026-11-18",
    reaction: [{ manifestationText: "Synthetic mild rash", severity: "mild" }],
  },
];
const IMMUNIZATIONS = [
  {
    id: "90000000-0000-4000-8000-000000000401",
    status: "completed",
    vaccineCodeText: "Synthetic vaccine",
    vaccineCode: { system: "urn:sancho:vaccine-code", code: "synthetic-vaccine", display: "Synthetic vaccine" },
    occurrenceDateTime: "2026-11-20",
    lotNumber: "SYNTHETIC-LOT-001",
    expirationDate: "2027-01-01",
    siteText: "Left arm",
    routeText: "Intramuscular",
    doseQuantity: { value: 0.5, unit: "mL", code: "mL" },
    performerDisplay: "Synthetic Clinician",
    protocolApplied: [
      { series: "Primary", doseNumberPositiveInt: 1, targetDiseaseText: "Synthetic target" },
    ],
  },
];
const OBSERVATIONS = [
  {
    id: "90000000-0000-4000-8000-000000000501",
    status: "final",
    codeText: "Synthetic observation",
    code: { system: "urn:sancho:observation-code", code: "synthetic-observation", display: "Synthetic observation" },
    categoryText: "Vital signs",
    valueQuantity: { value: 72, unit: "/min", code: "/min" },
    effectiveDateTime: DATE,
  },
];
const DIAGNOSTIC_REPORTS = [
  {
    id: "90000000-0000-4000-8000-000000000601",
    status: "final",
    codeText: "Synthetic lab panel",
    code: { system: "urn:sancho:diagnostic-code", code: "synthetic-lab-panel", display: "Synthetic lab panel" },
    categoryText: "Laboratory",
    effectiveDateTime: DATE,
    issued: DATE,
    performerDisplay: "Synthetic Lab",
    resultObservationIds: [OBSERVATIONS[0].id],
    conclusion: "Synthetic within-range result.",
    conclusionCodeText: "Synthetic conclusion",
  },
];
const MEDICATIONS = [
  {
    id: "90000000-0000-4000-8000-000000000701",
    status: "active",
    intent: "order",
    medicationText: "Synthetic Medicine 10 mg",
    authoredOn: DATE,
    requesterDisplay: "Synthetic Clinician",
    instructionText: "Take one tablet each morning.",
    durationDays: 7,
    timesOfDay: ["08:00"],
  },
];
const DOCUMENTS = [
  {
    id: "90000000-0000-4000-8000-000000000801",
    status: "current",
    date: DATE,
    title: "Synthetic document",
    contentType: "text/plain; charset=utf-8",
    language: "en",
    dataBase64: Buffer.from("Synthetic document content.", "utf8").toString("base64"),
  },
];
const INVOICE = {
  id: "90000000-0000-4000-8000-000000000901",
  status: "issued",
  date: DATE,
  issuerDisplay: "Synthetic Clinic",
  totalNet: 500,
  totalGross: 500,
  currency: "INR",
  lineItems: [{ description: "Synthetic consultation", amount: 500 }],
};

const PROFILE_CONTENT = {
  opconsult: {
    encounter: ENCOUNTER,
    conditions: CONDITIONS,
    allergies: ALLERGIES,
    observations: OBSERVATIONS,
    medications: MEDICATIONS,
    documentReferences: DOCUMENTS,
  },
  prescription: {
    encounter: ENCOUNTER,
    conditions: CONDITIONS,
    allergies: ALLERGIES,
    medications: MEDICATIONS,
  },
  wellness: {
    encounter: ENCOUNTER,
    conditions: CONDITIONS,
    observations: OBSERVATIONS,
  },
  healthdocument: {
    documentReferences: DOCUMENTS,
  },
  diagnosticreport: {
    encounter: ENCOUNTER,
    observations: OBSERVATIONS,
    diagnosticReports: DIAGNOSTIC_REPORTS,
  },
  discharge: {
    encounter: ENCOUNTER,
    conditions: CONDITIONS,
    allergies: ALLERGIES,
    observations: OBSERVATIONS,
    medications: MEDICATIONS,
    documentReferences: DOCUMENTS,
  },
  immunization: {
    encounter: ENCOUNTER,
    immunizations: IMMUNIZATIONS,
  },
  invoice: {
    encounter: ENCOUNTER,
    documentReferences: DOCUMENTS,
    invoice: INVOICE,
  },
};

for (const profile of NDHM_PROFILE_KEYS) {
  const bundle = toNdhmProfileBundle({
    documentId: `91000000-0000-4000-8000-${String(NDHM_PROFILE_KEYS.indexOf(profile) + 1).padStart(12, "0")}`,
    profile,
    date: DATE,
    authorDisplay: "Synthetic Clinician",
    patient: PATIENT,
    ...PROFILE_CONTENT[profile],
  });
  writeFileSync(join(OUT, `ndhm-${profile}.json`), `${JSON.stringify(bundle, null, 2)}\n`);
}

const ips = toIpsR4Bundle({
  documentId: "92000000-0000-4000-8000-000000000001",
  date: DATE,
  authorDisplay: "Synthetic Clinician",
  patient: PATIENT,
  conditions: CONDITIONS,
  allergies: ALLERGIES,
  medications: MEDICATIONS,
  immunizations: IMMUNIZATIONS,
  observations: OBSERVATIONS,
  diagnosticReports: DIAGNOSTIC_REPORTS,
});
writeFileSync(join(OUT, "ips-summary.json"), `${JSON.stringify(ips, null, 2)}\n`);

const r5Input = {
  resourceType: "Bundle",
  type: "document",
  identifier: { system: "urn:sancho:r5-synthetic", value: "92000000-0000-4000-8000-000000000002" },
  timestamp: DATE,
  entry: [
    {
      fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
      resource: {
        resourceType: "Composition",
        id: "composition-r5-synthetic",
        status: "final",
        type: { text: "Synthetic R5 input" },
        subject: { reference: "urn:uuid:90000000-0000-4000-8000-000000000001" },
        date: DATE,
        author: [{ display: "Synthetic Clinician" }],
        title: "Synthetic R5 input",
        section: [
          {
            title: "Summary",
            code: { text: "Summary" },
            entry: [{ reference: "urn:uuid:22222222-2222-4222-8222-222222222222" }],
          },
        ],
      },
    },
    {
      fullUrl: "urn:uuid:90000000-0000-4000-8000-000000000001",
      resource: { resourceType: "Patient", id: PATIENT.id, identifier: [{ system: "urn:sancho:pseudonymous-case", value: PATIENT.id }] },
    },
    {
      fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
      resource: {
        resourceType: "MedicationRequest",
        id: "medication-r5-synthetic",
        status: "active",
        intent: "order",
        medication: {
          concept: {
            coding: [{ system: "urn:sancho:medication", code: "synthetic-med", display: "Synthetic Medicine" }],
            text: "Synthetic Medicine 10 mg",
          },
        },
        subject: { reference: "urn:uuid:90000000-0000-4000-8000-000000000001" },
        authoredOn: DATE,
        dosage: [{ patientInstruction: "Take one tablet each morning." }],
      },
    },
  ],
};
writeFileSync(join(OUT, "r5-input.json"), `${JSON.stringify(r5Input, null, 2)}\n`);

console.log(`wrote ${NDHM_PROFILE_KEYS.length + 2} FHIR fixtures to ${OUT}`);
