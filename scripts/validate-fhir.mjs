/**
 * Validates a generated FHIR R4 document Bundle.
 *
 * Always runs the offline structural check (packages/core). If FHIR_VALIDATOR_URL is
 * set, it also posts the bundle to the official HL7 FHIR validator, which is the real
 * conformance test:
 *
 *   docker run -d -p 3500:3500 hapifhir/org.hl7.fhir.validator-wrapper
 *   FHIR_VALIDATOR_URL=http://127.0.0.1:3500 node scripts/validate-fhir.mjs
 *
 * The bundle is built from a synthetic case, so no real data is involved.
 */

import { toFhirR4Bundle, validateFhirR4Bundle } from "../packages/core/dist/index.js";

const NOW = "2026-12-02T10:00:00.000Z";
const TRANSCRIPT = "सीने में दर्द";

const record = {
  id: "10000000-0000-4000-8000-0000000000f1",
  createdAtISO: NOW,
  languageDetected: "hi",
  languagesSpoken: ["hi", "en"],
  scriptsObserved: ["Deva", "Latn"],
  capabilityAtCapture: "full_voice",
  transcriptOriginal: TRANSCRIPT,
  facts: [
    {
      id: "10000000-0000-4000-8000-0000000000f2",
      key: "symptom",
      value: "chest pain",
      source: "patient_audio",
      confirmed: false,
      language: "hi",
      originalText: TRANSCRIPT,
      reviewStatus: "drafted",
      packId: "hi-Deva",
      packReviewState: "machine_draft",
      evidenceRef: {
        answerId: "10000000-0000-4000-8000-0000000000f3",
        span: { start: 0, end: TRANSCRIPT.length, text: TRANSCRIPT },
      },
    },
  ],
  consents: [
    { id: "10000000-0000-4000-8000-0000000000f4", kind: "cloud_processing", granted: true, recordedAtISO: NOW, language: "hi" },
  ],
  answers: [{ questionId: "q_breathing", answer: "no", transcriptStatus: "done" }],
  translationStatus: "not_requested",
  ocrCandidates: [],
  redFlagState: "unclear",
  redFlagEvidence: [],
  clinicianStatus: "needs_review",
  prescriptions: [],
  provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
  auditEvents: [],
};

const bundle = toFhirR4Bundle(record);
const problems = validateFhirR4Bundle(bundle);

console.log(`structural check: ${problems.length === 0 ? "ok" : `${problems.length} problem(s)`}`);
for (const problem of problems) {
  console.error(`  ${problem.path}: ${problem.message}`);
}

let failed = problems.length > 0;

const validatorUrl = (process.env.FHIR_VALIDATOR_URL ?? "").trim();
if (validatorUrl !== "") {
  try {
    const response = await fetch(`${validatorUrl.replace(/\/$/, "")}/validate`, {
      method: "POST",
      headers: { "content-type": "application/fhir+json" },
      body: JSON.stringify(bundle),
    });
    const outcome = await response.json();
    const errors = (outcome.issue ?? []).filter((issue) => issue.severity === "error" || issue.severity === "fatal");
    console.log(`hapi validator: ${response.status}, ${errors.length} error(s)`);
    for (const issue of errors.slice(0, 10)) {
      console.error(`  ${issue.severity}: ${issue.diagnostics ?? issue.code}`);
    }
    if (!response.ok || errors.length > 0) failed = true;
  } catch (error) {
    console.error(`hapi validator unreachable: ${error instanceof Error ? error.message : "error"}`);
    failed = true;
  }
} else {
  console.log("hapi validator: skipped (set FHIR_VALIDATOR_URL to run it)");
}

process.exitCode = failed ? 1 : 0;
