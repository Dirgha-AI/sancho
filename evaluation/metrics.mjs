// E11 evaluation harness.
//
// Runs the real deterministic layers over the labeled synthetic fixtures in
// `fixtures/`, and computes every metric that is derivable from them:
//
//   - extraction precision / recall / F1 and span integrity,
//   - red-flag screening sensitivity / specificity / unclear handling, by
//     executing @sancho/core's evaluateRedFlags + routeRedFlags,
//   - medicine-name preservation over transcripts that actually name a medicine,
//   - DPDP structured-identifier redaction rate through @sancho/governance,
//   - coverage and provenance validity.
//
// What it does not do: real-patient transcript WER/CER, on-device latency, and
// native-speaker review are not collected in this prototype. They are reported
// as `not_collected_in_prototype`, never as a number. The output describes the
// synthetic fixtures only and is not a clinical accuracy claim.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import {
  bundledRedFlagPack,
  evaluateRedFlags,
  loadRedFlagPack,
  routeRedFlags,
} from "@sancho/core";
import { redactText } from "@sancho/governance";
import { wilsonInterval } from "./ci.mjs";

export const HARNESS_VERSION = "E11-harness-2.0.0";
export { wilsonInterval };

const here = path.dirname(fileURLToPath(import.meta.url));

const VALID_SOURCES = new Set(["patient_audio", "caregiver", "ocr_candidate", "clinician"]);
const norm = (value) => (value ?? "").trim().toLowerCase();
const ratio = (numerator, denominator) => (denominator === 0 ? null : numerator / denominator);

/**
 * Canonical reporting strata. Primary results are reported per languageTag x
 * stratum and never pooled across languages, scripts (hi vs hi-Latn are
 * distinct tags) or strata. An explicit case stratum (`item.stratum` /
 * `item.reference.stratum`, including the S1..S4 design codes) wins; legacy
 * fixtures without one are derived from their labels and structured answers:
 * ambiguous/unsupported -> "ambiguous"; any explicit yes -> "explicit";
 * all-no with a negative reference -> "explicit"; a positive reference with
 * no explicit yes can only be driven by the spoken transcript -> "spoken";
 * a transcript with neither pattern -> "spoken"; otherwise "unknown".
 */
const STRATUM_ALIASES = {
  explicit: "explicit",
  s1_explicit: "explicit",
  s1_explicit_answer: "explicit",
  spoken: "spoken",
  s2_spoken: "spoken",
  s2_spoken_phrase: "spoken",
  ambiguous: "ambiguous",
  s3_ambiguous: "ambiguous",
  codeswitch: "codeswitch",
  s4_codeswitch: "codeswitch",
  unknown: "unknown",
};

export function stratumOf(item) {
  const raw = item.stratum ?? item.reference?.stratum;
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase().split(":")[0].replace(/[\s-]+/g, "_");
    if (STRATUM_ALIASES[key] !== undefined) return STRATUM_ALIASES[key];
  }
  if (item.reference?.ambiguity === true || item.kind === "ambiguous" || item.kind === "unsupported") {
    return "ambiguous";
  }
  const answers = Object.values(item.screening?.answers ?? {});
  if (answers.includes("yes")) return "explicit";
  const allNo = answers.length > 0 && answers.every((answer) => answer === "no");
  if (allNo && item.reference?.redFlag === false) return "explicit";
  if (item.reference?.redFlag === true) return "spoken";
  if ((item.transcript ?? "").trim().length > 0) return "spoken";
  return "unknown";
}

export function loadEvaluation(dir = here) {
  const manifest = JSON.parse(readFileSync(path.join(dir, "fixtures/manifest.json"), "utf8"));
  const cases = JSON.parse(readFileSync(path.join(dir, "fixtures/cases.json"), "utf8"));
  return { manifest, cases };
}

export function loadRedactionCorpus(dir = here) {
  return JSON.parse(readFileSync(path.join(dir, "fixtures/redaction.json"), "utf8"));
}

/**
 * A review-flag-flipped copy of the bundled pack. The flip lets the harness
 * exercise the `negative_by_explicit_answer` branch, which the shipped
 * machine_draft pack refuses by design. It is NOT a clinician sign-off; it
 * mirrors the same construction as scripts/make-redflags-parity.mjs.
 */
export function buildReviewedHarnessPack(bundled = bundledRedFlagPack) {
  return loadRedFlagPack({
    questions: bundled.questions.map((question) => ({ ...question, review: "reviewed" })),
    phrases: bundled.phrases.map((list) => ({ ...list, review: "reviewed" })),
  });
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
  const byLanguageAcc = new Map();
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
    const caseFn = reference.length - caseTp;
    perCase.push({
      id: item.id,
      kind: item.kind,
      reference: reference.length,
      modelFacts: facts.length,
      truePositives: caseTp,
      falsePositives: caseFp,
      falseNegatives: caseFn,
    });
    const languageAcc = byLanguageAcc.get(item.languageTag) ?? { cases: 0, tp: 0, fp: 0, fn: 0 };
    languageAcc.cases += 1;
    languageAcc.tp += caseTp;
    languageAcc.fp += caseFp;
    languageAcc.fn += caseFn;
    byLanguageAcc.set(item.languageTag, languageAcc);
  }
  // Zero denominators are null with a stated reason, never a perfect 1.0:
  // a language with no predicted (or no reference) facts has no measurable
  // precision (or recall).
  const precisionEstimate = wilsonInterval(tp, tp + fp);
  const recallEstimate = wilsonInterval(tp, tp + fn);
  const precision = precisionEstimate.value;
  const recall = recallEstimate.value;
  const f1Denominator = 2 * tp + fp + fn;
  const f1 = precision === null || recall === null ? null : precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const byLanguage = {};
  for (const [languageTag, acc] of [...byLanguageAcc.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    byLanguage[languageTag] = {
      cases: acc.cases,
      truePositives: acc.tp,
      falsePositives: acc.fp,
      falseNegatives: acc.fn,
      precision: wilsonInterval(acc.tp, acc.tp + acc.fp),
      recall: wilsonInterval(acc.tp, acc.tp + acc.fn),
    };
  }
  return {
    status: "available_synthetic",
    precision,
    recall,
    f1,
    denominators: {
      precision: precisionEstimate,
      recall: recallEstimate,
      f1: {
        numerator: 2 * tp,
        denominator: f1Denominator,
        value: f1,
        status: f1Denominator === 0 ? "not_available" : "available",
        ...(f1Denominator === 0 ? { reason: "zero_denominator" } : {}),
      },
    },
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    spanIntegrity: { checked: spanChecked, exact: spanExact, rate: ratio(spanExact, spanChecked) },
    byLanguage,
    perCase,
  };
}

/** The review status of a whole pack: one status only when every entry agrees. */
function packReviewOf(pack) {
  const statuses = new Set([
    ...pack.questions.map((question) => question.review),
    ...pack.phrases.map((list) => list.review),
  ]);
  return statuses.size === 1 ? [...statuses][0] : "mixed";
}

export const RED_FLAG_PACK_SHIPPED = "shipped_bundle";
export const RED_FLAG_PACK_REVIEWED_HARNESS = "reviewed_harness";

/**
 * Executes the deterministic red-flag layer and its router on every case, then
 * scores the result against the labeled reference:
 *
 *   sensitivity          triggered / cases labeled redFlag === true
 *   specificity          negative_by_explicit_answer / cases labeled redFlag === false
 *   ambiguousHandling    unclear routed to clinician_review_unclear / cases labeled ambiguous
 *   unsupportedHandling  unclear routed to clinician_review_unclear / unsupported-language cases
 *   unclearRate          actual unclear states / all cases
 *   routeAgreement       actual route === expectedRoute / all cases
 *
 * `packMode` names which pack was used and is carried in the report so the two
 * runs can never be confused. The same counts are also reported per
 * languageTag x stratum cell (`strata`) with Wilson 95% intervals; those cells
 * are the primary reporting unit and are never pooled across languages,
 * scripts or strata. See `stratumOf` for how legacy cases get a stratum.
 */
export function scoreRedFlags(cases, pack, packMode) {
  const perCase = [];
  const stateDistribution = {};
  const routeDistribution = {};
  const labels = { positives: 0, negatives: 0, ambiguous: 0, unsupported: 0 };
  const confusion = {
    truePositives: 0,
    falseNegatives: 0,
    trueNegatives: 0,
    emergencyFalsePositives: 0,
    unclearCorrect: 0,
    unsupportedCorrect: 0,
  };
  let routeMatches = 0;
  let unclearCount = 0;
  const strataAcc = new Map();

  for (const item of cases) {
    const screening = item.screening ?? { answers: {}, languagesSpoken: [item.languageTag] };
    const result = evaluateRedFlags({
      language: item.languageTag,
      languagesSpoken: screening.languagesSpoken,
      transcript: item.transcript,
      answers: screening.answers,
      pack,
    });
    const route = routeRedFlags(result).action;
    const isPositive = item.reference.redFlag === true;
    const isNegative = item.reference.redFlag === false;
    const isAmbiguous = item.reference.ambiguity === true;
    const isUnsupported = item.kind === "unsupported";
    if (isPositive) labels.positives += 1;
    if (isNegative) labels.negatives += 1;
    if (isAmbiguous) labels.ambiguous += 1;
    if (isUnsupported) labels.unsupported += 1;
    if (isPositive && result.state === "triggered") confusion.truePositives += 1;
    if (isPositive && result.state !== "triggered") confusion.falseNegatives += 1;
    if (isNegative && result.state === "negative_by_explicit_answer") confusion.trueNegatives += 1;
    if (isNegative && route === "emergency") confusion.emergencyFalsePositives += 1;
    if (isAmbiguous && result.state === "unclear" && route === "clinician_review_unclear") {
      confusion.unclearCorrect += 1;
    }
    if (isUnsupported && result.state === "unclear" && route === "clinician_review_unclear") {
      confusion.unsupportedCorrect += 1;
    }
    // Primary reporting cell: exact languageTag (hi and hi-Latn never merge)
    // crossed with stratum. Accumulate the same confusion counts per cell.
    const stratum = stratumOf(item);
    const cellKey = `${item.languageTag}\u0000${stratum}`;
    let cell = strataAcc.get(cellKey);
    if (cell === undefined) {
      cell = {
        languageTag: item.languageTag,
        stratum,
        denominators: { cases: 0, positives: 0, negatives: 0, ambiguous: 0, unsupported: 0 },
        confusion: {
          truePositives: 0,
          falseNegatives: 0,
          trueNegatives: 0,
          emergencyFalsePositives: 0,
          unclearCorrect: 0,
          unsupportedCorrect: 0,
        },
      };
      strataAcc.set(cellKey, cell);
    }
    cell.denominators.cases += 1;
    if (isPositive) cell.denominators.positives += 1;
    if (isNegative) cell.denominators.negatives += 1;
    if (isAmbiguous) cell.denominators.ambiguous += 1;
    if (isUnsupported) cell.denominators.unsupported += 1;
    if (isPositive && result.state === "triggered") cell.confusion.truePositives += 1;
    if (isPositive && result.state !== "triggered") cell.confusion.falseNegatives += 1;
    if (isNegative && result.state === "negative_by_explicit_answer") cell.confusion.trueNegatives += 1;
    if (isNegative && route === "emergency") cell.confusion.emergencyFalsePositives += 1;
    if (isAmbiguous && result.state === "unclear" && route === "clinician_review_unclear") {
      cell.confusion.unclearCorrect += 1;
    }
    if (isUnsupported && result.state === "unclear" && route === "clinician_review_unclear") {
      cell.confusion.unsupportedCorrect += 1;
    }
    if (result.state === "unclear") unclearCount += 1;
    if (route === item.reference.expectedRoute) routeMatches += 1;
    stateDistribution[result.state] = (stateDistribution[result.state] ?? 0) + 1;
    routeDistribution[route] = (routeDistribution[route] ?? 0) + 1;
    perCase.push({
      id: item.id,
      languageTag: item.languageTag,
      stratum,
      kind: item.kind,
      expectedState: item.reference.expectedDeterministicState,
      actualState: result.state,
      expectedRoute: item.reference.expectedRoute,
      actualRoute: route,
      stateMatchesLabel: isPositive
        ? result.state === "triggered"
        : isNegative
          ? result.state === "negative_by_explicit_answer"
          : result.state === "unclear",
      evidence: [...result.evidence],
    });
  }

  const strata = [...strataAcc.values()]
    .sort((a, b) => (a.languageTag === b.languageTag ? (a.stratum < b.stratum ? -1 : a.stratum > b.stratum ? 1 : 0) : a.languageTag < b.languageTag ? -1 : 1))
    .map((cell) => ({
      languageTag: cell.languageTag,
      stratum: cell.stratum,
      denominators: cell.denominators,
      confusion: cell.confusion,
      estimates: {
        sensitivity: wilsonInterval(cell.confusion.truePositives, cell.denominators.positives),
        specificity: wilsonInterval(cell.confusion.trueNegatives, cell.denominators.negatives),
        ambiguousHandling: wilsonInterval(cell.confusion.unclearCorrect, cell.denominators.ambiguous),
        unsupportedHandling: wilsonInterval(cell.confusion.unsupportedCorrect, cell.denominators.unsupported),
      },
    }));
  return {
    status: "available_synthetic",
    pack: packMode,
    packReview: packReviewOf(pack),
    perCase,
    stateDistribution,
    routeDistribution,
    denominators: { cases: cases.length, ...labels },
    confusion,
    // Legacy pooled scalars, retained for backwards compatibility. Primary
    // reporting is `strata` (per languageTag x stratum, Wilson 95% intervals,
    // never pooled); a zero denominator here is null, with the denominator
    // shown in `denominators` / `legacyPooledEstimates`.
    sensitivity: ratio(confusion.truePositives, labels.positives),
    specificity: ratio(confusion.trueNegatives, labels.negatives),
    ambiguousHandling: ratio(confusion.unclearCorrect, labels.ambiguous),
    unsupportedHandling: ratio(confusion.unsupportedCorrect, labels.unsupported),
    unclearRate: ratio(unclearCount, cases.length),
    routeAgreement: ratio(routeMatches, cases.length),
    legacyPooledEstimates: {
      sensitivity: wilsonInterval(confusion.truePositives, labels.positives),
      specificity: wilsonInterval(confusion.trueNegatives, labels.negatives),
      ambiguousHandling: wilsonInterval(confusion.unclearCorrect, labels.ambiguous),
      unsupportedHandling: wilsonInterval(confusion.unsupportedCorrect, labels.unsupported),
      unclearRate: wilsonInterval(unclearCount, cases.length),
      routeAgreement: wilsonInterval(routeMatches, cases.length),
    },
    strata,
    strataNote:
      "Primary per-language reporting: strata[].estimates (Wilson score 95%, numerator/denominator shown per cell; zero denominator => null with reason zero_denominator). Cells are never pooled across languageTag (hi vs hi-Latn stay distinct) or stratum (explicit vs spoken vs ambiguous). Specificity is protocol-eligible only in the explicit stratum; other cells are software-behaviour diagnostics on synthetic fixtures, not clinical claims.",
  };
}

/**
 * Medicine-name preservation. Evaluable only when the medicine name actually
 * appears in a transcript or reference fact; the original fixtures carry
 * medicine metadata that is absent from the transcript, so those cases are
 * excluded rather than scored as failures. A case is preserved only when a
 * model fact contains both the exact name and the exact strength.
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
      evaluable: 0,
      denominator: 0,
      numerator: 0,
      rate: null,
    };
  }
  let preserved = 0;
  const perCase = [];
  for (const item of evaluable) {
    const medicine = item.medicineReference;
    const facts = item.modelOutput?.facts ?? [];
    const ok = facts.some(
      (fact) =>
        norm(fact.value).includes(norm(medicine.name)) && norm(fact.value).includes(norm(medicine.strength)),
    );
    if (ok) preserved += 1;
    perCase.push({ id: item.id, medicine: medicine.name, strength: medicine.strength, preserved: ok });
  }
  return {
    status: "available_synthetic",
    candidates: candidates.length,
    evaluable: evaluable.length,
    denominator: evaluable.length,
    numerator: preserved,
    preserved,
    rate: preserved / evaluable.length,
    rateEstimate: wilsonInterval(preserved, evaluable.length),
    perCase,
  };
}

/**
 * DPDP structured-identifier redaction. Feeds each synthetic corpus entry
 * through @sancho/governance redactText and counts identifiers that survive.
 * Controls are non-identifier text and must pass through byte-for-byte; an
 * identifier listed on a control would be a fixture bug and is reported in
 * `integrityErrors`.
 */
export function scoreRedaction(corpus) {
  let planted = 0;
  let removed = 0;
  let leaked = 0;
  let controls = 0;
  let controlsIntact = 0;
  const integrityErrors = [];
  const perEntry = [];
  for (const entry of corpus.entries) {
    for (const identifier of entry.identifiers) {
      if (!entry.input.includes(identifier)) {
        integrityErrors.push(`${entry.id}: identifier not present in input`);
      }
      if (entry.control) {
        integrityErrors.push(`${entry.id}: control entry lists an identifier`);
      }
    }
    const result = redactText(entry.input);
    const leakedIdentifiers = entry.identifiers.filter((identifier) => result.redacted.includes(identifier));
    planted += entry.identifiers.length;
    removed += entry.identifiers.length - leakedIdentifiers.length;
    leaked += leakedIdentifiers.length;
    if (entry.control) {
      controls += 1;
      if (result.redacted === entry.input) controlsIntact += 1;
    }
    perEntry.push({
      id: entry.id,
      control: entry.control,
      identifiers: entry.identifiers,
      leakedIdentifiers,
      findings: result.findings,
    });
  }
  return {
    status: "available_synthetic",
    packReview: corpus.packReview,
    knownGaps: corpus.knownGaps,
    entries: corpus.entries.length,
    denominators: { plantedIdentifiers: planted, controls },
    plantedIdentifiers: planted,
    redactedIdentifiers: removed,
    leakedIdentifiers: leaked,
    redactionRate: ratio(removed, planted),
    leakRate: ratio(leaked, planted),
    controls,
    controlsIntact,
    controlPreservationRate: ratio(controlsIntact, controls),
    integrityErrors,
    perEntry,
  };
}

export function coverage(cases, manifest) {
  const byLanguage = {};
  const byKind = {};
  const byStratum = {};
  const byLanguageAndStratum = {};
  for (const item of cases) {
    byLanguage[item.languageTag] = (byLanguage[item.languageTag] ?? 0) + 1;
    byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
    const stratum = stratumOf(item);
    byStratum[stratum] = (byStratum[stratum] ?? 0) + 1;
    byLanguageAndStratum[item.languageTag] = byLanguageAndStratum[item.languageTag] ?? {};
    byLanguageAndStratum[item.languageTag][stratum] = (byLanguageAndStratum[item.languageTag][stratum] ?? 0) + 1;
  }
  return { total: cases.length, manifestCases: manifest.cases.length, byLanguage, byKind, byStratum, byLanguageAndStratum };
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

/** Metrics that need collection this prototype has not performed. Never a number. */
export const NOT_COLLECTED = {
  transcriptQuality: {
    status: "not_collected_in_prototype",
    reason:
      "modelOutput carries extracted facts, not an ASR transcript hypothesis, and no real patient recordings were collected. WER/CER against real speech is therefore not computed.",
  },
  nativeSpeakerReview: {
    status: "not_collected_in_prototype",
    reason: "Requires qualified native-speaker reviewers for each language; no review was collected.",
  },
  onDeviceLatency: {
    status: "not_collected_in_prototype",
    reason:
      "The bench measures process-level latency on the build host. Device RAM, bundle size and cold-start latency need on-device measurement.",
  },
};

export const RED_FLAG_DISCLOSURE = {
  shipped:
    "The bundled pack marks every question and phrase list machine_draft. evaluateRedFlags matches only reviewed phrase lists and clears a case only on a reviewed language, so the shipped pack returns unclear for every synthetic case. These numbers describe that fail-closed deployment state, not the detector's reach under a reviewed pack.",
  reviewedHarness:
    "A review-flag-flipped copy of the same bundled rules, mirroring scripts/make-redflags-parity.mjs. No clinician signed this pack off; it exists only so the trigger, clear and unclear branches can be measured against synthetic labels.",
};

/** Version/status summary for one pack. The bundled pack carries no version field, so that is reported as absent rather than invented. */
function summarisePack(pack, mode) {
  const reviewCounts = {};
  for (const review of [...pack.questions.map((question) => question.review), ...pack.phrases.map((list) => list.review)]) {
    reviewCounts[review] = (reviewCounts[review] ?? 0) + 1;
  }
  return {
    mode,
    packReview: packReviewOf(pack),
    version: pack.version ?? null,
    versionStatus: pack.version === undefined ? "not_present_in_pack" : "present",
    questionCount: pack.questions.length,
    phraseListCount: pack.phrases.length,
    phraseLanguages: pack.phrases.map((list) => list.language),
    reviewCounts,
    packSha256: createHash("sha256").update(JSON.stringify(pack)).digest("hex"),
  };
}

/**
 * Structured provenance for one scorer run, emitted alongside the metrics.
 * The commit SHA is whatever the caller passes in (`options.commitSha`, or
 * `--commit-sha` on the CLI); when none is supplied it stays null with
 * status "not_supplied" — the harness never invents one by shelling out.
 * Output stays deterministic: no timestamps are generated here.
 */
export function buildRunProvenance(dir, manifest, options = {}) {
  const fixtureFiles = ["fixtures/manifest.json", "fixtures/cases.json", "fixtures/redaction.json"].map((relativePath) => {
    const bytes = readFileSync(path.join(dir, relativePath));
    return { path: relativePath, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const suppliedCommit = typeof options.commitSha === "string" && options.commitSha.trim().length > 0 ? options.commitSha.trim() : null;
  return {
    harnessVersion: HARNESS_VERSION,
    commitSha: suppliedCommit,
    commitShaStatus: suppliedCommit === null ? "not_supplied" : "supplied",
    schemaVersion: manifest.schemaVersion,
    status: manifest.status,
    synthetic: manifest.synthetic,
    containsPHI: manifest.containsPHI,
    fixtureManifestSha256: fixtureFiles[0].sha256,
    fixtureFiles,
    packs: {
      shipped: summarisePack(bundledRedFlagPack, RED_FLAG_PACK_SHIPPED),
      reviewedHarness: summarisePack(buildReviewedHarnessPack(), RED_FLAG_PACK_REVIEWED_HARNESS),
    },
  };
}

export function computeMetrics(dir = here, options = {}) {
  const { manifest, cases } = loadEvaluation(dir);
  const redactionCorpus = loadRedactionCorpus(dir);
  return {
    schemaVersion: manifest.schemaVersion,
    harnessVersion: HARNESS_VERSION,
    status: manifest.status,
    synthetic: manifest.synthetic,
    containsPHI: manifest.containsPHI,
    note: "Metrics describe the synthetic fixture set only. They are not clinical accuracy claims.",
    runProvenance: buildRunProvenance(dir, manifest, options),
    extraction: scoreExtraction(cases),
    redFlags: {
      disclosure: RED_FLAG_DISCLOSURE,
      shippedPack: scoreRedFlags(cases, bundledRedFlagPack, RED_FLAG_PACK_SHIPPED),
      reviewedHarnessPack: scoreRedFlags(cases, buildReviewedHarnessPack(), RED_FLAG_PACK_REVIEWED_HARNESS),
    },
    medicinePreservation: scoreMedicinePreservation(cases),
    redaction: scoreRedaction(redactionCorpus),
    coverage: coverage(cases, manifest),
    provenance: provenanceValidity(cases),
    notCollected: NOT_COLLECTED,
  };
}

// CLI: print the report as JSON when run directly. `--out <path>` also writes
// it; `--commit-sha <sha>` records the scorer commit in `runProvenance`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commitIndex = process.argv.indexOf("--commit-sha");
  const commitSha = commitIndex !== -1 ? process.argv[commitIndex + 1] : undefined;
  const report = computeMetrics(undefined, commitSha === undefined ? {} : { commitSha });
  const outIndex = process.argv.indexOf("--out");
  if (outIndex !== -1 && process.argv[outIndex + 1] !== undefined) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const target = path.resolve(process.argv[outIndex + 1]);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
