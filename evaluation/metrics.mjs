// E11 evaluation metrics harness.
//
// Computes deterministic metrics over the labeled synthetic fixture set in
// `fixtures/`. It never fabricates clinical results: metrics that need real
// patient data, a live ASR transcript, the deterministic red-flag layer fed with
// structured answers, device measurement, or qualified native-speaker reviewers
// are reported as `not_available` with the reason.
//
// The output describes the synthetic fixtures only and is not a clinical
// accuracy claim. Run `node evaluation/metrics.mjs` for a JSON report.

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));

const VALID_SOURCES = new Set(["patient_audio", "caregiver", "ocr_candidate", "clinician"]);
const norm = (value) => (value ?? "").trim().toLowerCase();

export function loadEvaluation(dir = here) {
  const manifest = JSON.parse(readFileSync(path.join(dir, "fixtures/manifest.json"), "utf8"));
  const cases = JSON.parse(readFileSync(path.join(dir, "fixtures/cases.json"), "utf8"));
  return { manifest, cases };
}

/**
 * Extraction precision/recall/F1 against the reference facts, plus span
 * integrity (each reference span must slice to its value in the transcript).
 * A model fact is a true positive when its key and normalized value match a
 * reference fact; duplicate keys beyond the reference count as false positives.
 */
export function scoreExtraction(cases) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let spanChecked = 0;
  let spanExact = 0;
  const perCase = [];
  for (const item of cases) {
    const reference = item.extractionReference ?? [];
    const facts = item.modelOutput?.facts ?? [];
    const referenceByKey = new Map(reference.map((ref) => [ref.key, norm(ref.value)]));
    const matched = new Set();
    let caseTp = 0;
    let caseFp = 0;
    for (const fact of facts) {
      const expected = referenceByKey.get(fact.key);
      if (expected !== undefined && expected === norm(fact.value) && !matched.has(fact.key)) {
        matched.add(fact.key);
        caseTp += 1;
        tp += 1;
      } else {
        caseFp += 1;
        fp += 1;
      }
    }
    for (const ref of reference) {
      if (!matched.has(ref.key)) fn += 1;
      spanChecked += 1;
      if (item.transcript.slice(ref.span.start, ref.span.end) === ref.value) spanExact += 1;
    }
    perCase.push({
      id: item.id,
      kind: item.kind,
      reference: reference.length,
      modelFacts: facts.length,
      truePositives: caseTp,
      falsePositives: caseFp,
      falseNegatives: reference.length - caseTp,
    });
  }
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    status: "available_synthetic",
    precision,
    recall,
    f1,
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    spanIntegrity: { checked: spanChecked, exact: spanExact },
    perCase,
  };
}

/**
 * Medicine-name preservation. Only evaluable when a medicine name actually
 * appears in a transcript or a reference fact; the synthetic fixtures carry
 * medicine metadata that is not present in the transcript, so this is reported
 * as not_available rather than a misleading zero.
 */
export function scoreMedicinePreservation(cases) {
  const candidates = cases.filter((item) => item.medicineReference);
  const evaluable = candidates.filter((item) => {
    const name = norm(item.medicineReference.name);
    const inTranscript = norm(item.transcript).includes(name);
    const inReference = (item.extractionReference ?? []).some((ref) => norm(ref.value).includes(name));
    return inTranscript || inReference;
  });
  if (evaluable.length === 0) {
    return {
      status: "not_available",
      reason:
        "No medicine name appears in any transcript or reference fact; fixtures carry medicine metadata only. Requires cases with a real medicine mention.",
      candidates: candidates.length,
    };
  }
  let preserved = 0;
  const perCase = [];
  for (const item of evaluable) {
    const medicine = item.medicineReference;
    const facts = item.modelOutput?.facts ?? [];
    const ok = facts.some(
      (fact) => norm(fact.value).includes(norm(medicine.name)) && norm(fact.value).includes(norm(medicine.strength)),
    );
    if (ok) preserved += 1;
    perCase.push({ id: item.id, medicine: medicine.name, preserved: ok });
  }
  return {
    status: "available_synthetic",
    total: evaluable.length,
    preserved,
    rate: preserved / evaluable.length,
    perCase,
  };
}

export function coverage(cases, manifest) {
  const byLanguage = {};
  const byKind = {};
  for (const item of cases) {
    byLanguage[item.languageTag] = (byLanguage[item.languageTag] ?? 0) + 1;
    byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  }
  return { total: cases.length, manifestCases: manifest.cases.length, byLanguage, byKind };
}

export function provenanceValidity(cases) {
  let facts = 0;
  let validSources = 0;
  for (const item of cases) {
    for (const fact of item.modelOutput?.facts ?? []) {
      facts += 1;
      if (VALID_SOURCES.has(fact.source)) validSources += 1;
    }
  }
  return { facts, validSources };
}

export const NOT_AVAILABLE = {
  redFlagSensitivity:
    "Requires running the deterministic red-flag layer on structured question answers; fixtures carry transcripts, not answers.",
  redFlagSpecificity:
    "Requires the deterministic red-flag layer on structured answers plus true negatives; not derivable from transcripts.",
  ambiguousHandling:
    "Requires the deterministic router over structured answers to confirm unclear cases route to clinician_review_unclear.",
  transcriptQuality:
    "modelOutput carries extracted facts, not an ASR transcript hypothesis; needs transcript output to compute WER/CER.",
  latencyRamBundle: "Requires runtime measurement on a physical device; out of scope for static fixtures.",
  nativeSpeakerReview: "Requires qualified native-speaker reviewers; not collected.",
};

export function computeMetrics(dir = here) {
  const { manifest, cases } = loadEvaluation(dir);
  return {
    schemaVersion: manifest.schemaVersion,
    status: manifest.status,
    synthetic: manifest.synthetic,
    containsPHI: manifest.containsPHI,
    note: "Metrics describe the synthetic fixture set only. They are not clinical accuracy claims.",
    extraction: scoreExtraction(cases),
    medicinePreservation: scoreMedicinePreservation(cases),
    coverage: coverage(cases, manifest),
    provenance: provenanceValidity(cases),
    notAvailable: NOT_AVAILABLE,
  };
}

// CLI: print the report as JSON when run directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(computeMetrics(), null, 2)}\n`);
}