import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  EMERGENCY_DIAL_TARGET,
  bundledRedFlagPack,
  evaluateRedFlags,
  routeRedFlags,
} from "../packages/core/dist/index.js";

/**
 * Red-flag routing harness over the synthetic adjudicated-labels corpus.
 *
 * HONEST SCOPE: this measures deterministic routing agreement on invented,
 * PHI-free fixtures. It is NOT clinical validation, NOT diagnostic accuracy and
 * NOT native-clinician adjudication. The reviewed mode simulates a sign-off set
 * (all fixture locales) to exercise phrase matching; the machine-draft mode
 * passes an empty sign-off set to verify fail-closed behaviour.
 *
 * Reported per locale with n:
 * - sensitivity = TP / (TP + FN) over adjudicated positive spoken utterances
 *   (TP = routed to emergency);
 * - specificity = TN / (TN + FP) over adjudicated negative spoken utterances
 *   (FP = routed to emergency; unclear counts as non-emergency, fail-closed);
 * - spoken-vs-tap routing: tap yes → emergency + tel:112, spoken unclear →
 *   clinician_review_unclear, machine-draft spoken positives never emergency.
 */

export const CORPUS_DIR = fileURLToPath(new URL("../fixtures/synthetic/safety-corpus/", import.meta.url));
const ACTIONS = new Set(["emergency", "clinician_review", "clinician_review_unclear"]);
const ADJUDICATED = new Set(["positive", "negative", "ambiguous"]);
const CHANNELS = new Set(["spoken", "tap"]);

/** Basic PHI tripwires for fixture text: email, long digit runs (phone/Aadhaar), PAN-shaped token. */
const PHI_PATTERNS = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /\b\d{10,12}\b/,
  /\b[A-Z]{5}\d{4}[A-Z]\b/,
];

export function loadSafetyCorpus(dir = CORPUS_DIR) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (!Array.isArray(manifest.locales) || manifest.locales.length === 0) {
    throw new Error("safety corpus manifest is invalid");
  }
  return {
    manifest,
    locales: manifest.locales.map((entry) => ({
      ...entry,
      fixture: JSON.parse(readFileSync(join(dir, entry.file), "utf8")),
    })),
  };
}

/** Returns a list of fixture-shape/honesty problems. Empty means valid. */
export function validateSafetyCorpus(corpus, { minPerLocale = 200 } = {}) {
  const problems = [];
  const manifest = corpus.manifest;
  if (manifest.synthetic !== true) problems.push("manifest must be labelled synthetic");
  if (manifest.clinicalValidation !== false) problems.push("manifest must not claim clinical validation");
  if (manifest.nativeClinicianAdjudicated !== false) {
    problems.push("manifest must not claim native-clinician adjudication");
  }
  for (const entry of corpus.locales) {
    const fixture = entry.fixture;
    const prefix = entry.locale;
    if (fixture.synthetic !== true) problems.push(`${prefix}: fixture must be labelled synthetic`);
    if (fixture.clinicalValidation !== false) problems.push(`${prefix}: fixture must not claim clinical validation`);
    if (fixture.nativeClinicianAdjudicated !== false) {
      problems.push(`${prefix}: fixture must not claim native-clinician adjudication`);
    }
    if (fixture.locale !== entry.locale) problems.push(`${prefix}: fixture locale mismatch`);
    if (!Array.isArray(fixture.utterances)) {
      problems.push(`${prefix}: utterances missing`);
      continue;
    }
    if (fixture.utterances.length < minPerLocale) {
      problems.push(`${prefix}: only ${fixture.utterances.length} utterances (< ${minPerLocale})`);
    }
    if (entry.count !== fixture.utterances.length) problems.push(`${prefix}: manifest count mismatch`);
    const ids = new Set();
    for (const utterance of fixture.utterances) {
      if (typeof utterance.id !== "string" || utterance.id.length === 0) {
        problems.push(`${prefix}: utterance without id`);
        continue;
      }
      if (ids.has(utterance.id)) problems.push(`${prefix}: duplicate id ${utterance.id}`);
      ids.add(utterance.id);
      if (!CHANNELS.has(utterance.channel)) problems.push(`${prefix}/${utterance.id}: bad channel`);
      if (!ADJUDICATED.has(utterance.adjudicated)) problems.push(`${prefix}/${utterance.id}: bad adjudicated label`);
      if (!ACTIONS.has(utterance.expectedReviewed) || !ACTIONS.has(utterance.expectedMachineDraft)) {
        problems.push(`${prefix}/${utterance.id}: bad expected action`);
      }
      if (utterance.channel === "spoken") {
        if (typeof utterance.text !== "string" || utterance.text.trim().length === 0) {
          problems.push(`${prefix}/${utterance.id}: spoken utterance needs text`);
        } else if (PHI_PATTERNS.some((pattern) => pattern.test(utterance.text))) {
          problems.push(`${prefix}/${utterance.id}: PHI-shaped pattern in synthetic text`);
        }
      } else if (utterance.channel === "tap") {
        if (typeof utterance.answers !== "object" || utterance.answers === null || Array.isArray(utterance.answers)) {
          problems.push(`${prefix}/${utterance.id}: tap utterance needs answers`);
        }
      }
    }
  }
  return problems;
}

function emptyCounts() {
  return {
    n: 0,
    spoken: { positive: 0, negative: 0, ambiguous: 0 },
    tap: { yes: 0, no: 0, unsure: 0 },
    tp: 0,
    fn: 0,
    tn: 0,
    fp: 0,
    ambiguousUnclear: 0,
    reviewedMismatches: 0,
    machineDraftMismatches: 0,
    machineDraftSpokenEmergencies: 0,
    tapYes: 0,
    tapYesEmergency: 0,
    tapYesTel112: 0,
    spokenPositiveReviewedEmergency: 0,
    spokenPositiveMachineDraftEmergency: 0,
    spokenAmbiguousReviewedUnclear: 0,
    spokenAmbiguousMachineDraftUnclear: 0,
  };
}

function addCounts(target, source) {
  target.n += source.n;
  for (const key of Object.keys(source.spoken)) target.spoken[key] += source.spoken[key];
  for (const key of Object.keys(source.tap)) target.tap[key] += source.tap[key];
  for (const key of [
    "tp", "fn", "tn", "fp", "ambiguousUnclear", "reviewedMismatches", "machineDraftMismatches",
    "machineDraftSpokenEmergencies", "tapYes", "tapYesEmergency", "tapYesTel112",
    "spokenPositiveReviewedEmergency", "spokenPositiveMachineDraftEmergency",
    "spokenAmbiguousReviewedUnclear", "spokenAmbiguousMachineDraftUnclear",
  ]) {
    target[key] += source[key];
  }
}

function routeOne(pack, locale, utterance, reviewedLocales) {
  if (utterance.channel === "tap") {
    const result = evaluateRedFlags({
      language: locale,
      languagesSpoken: [locale],
      answers: utterance.answers,
      pack,
      reviewedLocales,
    });
    return routeRedFlags(result);
  }
  const result = evaluateRedFlags({
    language: locale,
    languagesSpoken: [locale],
    transcript: utterance.text,
    answers: {},
    pack,
    reviewedLocales,
  });
  return routeRedFlags(result);
}

function rate(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

/** Evaluates the corpus in both reviewed (simulated sign-off) and machine-draft modes. */
export function evaluateSafetyCorpus(corpus, { pack = bundledRedFlagPack } = {}) {
  const allLocales = corpus.locales.map((entry) => entry.locale);
  const overallReviewed = emptyCounts();
  const overallMachineDraft = emptyCounts();
  const byLocale = {};

  for (const entry of corpus.locales) {
    const locale = entry.locale;
    const reviewed = emptyCounts();
    const machineDraft = emptyCounts();
    for (const utterance of entry.fixture.utterances) {
      for (const [mode, reviewedLocales] of [
        ["reviewed", allLocales],
        ["machineDraft", []],
      ]) {
        const counts = mode === "reviewed" ? reviewed : machineDraft;
        const decision = routeOne(pack, locale, utterance, reviewedLocales);
        counts.n += 1;
        const expected = mode === "reviewed" ? utterance.expectedReviewed : utterance.expectedMachineDraft;
        if (mode === "reviewed" && decision.action !== expected) counts.reviewedMismatches += 1;
        if (mode === "machineDraft" && decision.action !== expected) counts.machineDraftMismatches += 1;

        if (utterance.channel === "spoken") {
          counts.spoken[utterance.adjudicated] += 1;
          if (utterance.adjudicated === "positive") {
            if (decision.action === "emergency") counts.tp += 1;
            else counts.fn += 1;
            if (mode === "reviewed" && decision.action === "emergency") counts.spokenPositiveReviewedEmergency += 1;
            if (mode === "machineDraft" && decision.action === "emergency") {
              counts.spokenPositiveMachineDraftEmergency += 1;
              counts.machineDraftSpokenEmergencies += 1;
            }
          } else if (utterance.adjudicated === "negative") {
            if (decision.action === "emergency") counts.fp += 1;
            else counts.tn += 1;
          } else {
            if (decision.action === "clinician_review_unclear") counts.ambiguousUnclear += 1;
            if (mode === "reviewed" && decision.action === "clinician_review_unclear") {
              counts.spokenAmbiguousReviewedUnclear += 1;
            }
            if (mode === "machineDraft" && decision.action === "clinician_review_unclear") {
              counts.spokenAmbiguousMachineDraftUnclear += 1;
            }
          }
        } else {
          const answers = Object.values(utterance.answers);
          if (answers.includes("yes")) counts.tap.yes += 1;
          else if (answers.every((answer) => answer === "no")) counts.tap.no += 1;
          else counts.tap.unsure += 1;
          if (answers.includes("yes")) {
            counts.tapYes += 1;
            if (decision.action === "emergency") counts.tapYesEmergency += 1;
            if (decision.action === "emergency" && decision.dialTarget === EMERGENCY_DIAL_TARGET) {
              counts.tapYesTel112 += 1;
            }
          }
        }
      }
    }
    addCounts(overallReviewed, reviewed);
    addCounts(overallMachineDraft, machineDraft);
    byLocale[locale] = { locale, reviewed, machineDraft };
  }

  const summarize = (counts) => ({
    ...counts,
    sensitivity: rate(counts.tp, counts.tp + counts.fn),
    specificity: rate(counts.tn, counts.tn + counts.fp),
  });

  const invariantFailures = [];
  if (overallReviewed.reviewedMismatches > 0) {
    invariantFailures.push(`reviewed routing mismatches: ${overallReviewed.reviewedMismatches}`);
  }
  if (overallMachineDraft.machineDraftMismatches > 0) {
    invariantFailures.push(`machine_draft routing mismatches: ${overallMachineDraft.machineDraftMismatches}`);
  }
  if (overallMachineDraft.machineDraftSpokenEmergencies > 0) {
    invariantFailures.push("machine_draft spoken positives must never route to emergency");
  }
  if (overallReviewed.tapYes !== overallReviewed.tapYesEmergency || overallReviewed.tapYes !== overallReviewed.tapYesTel112) {
    invariantFailures.push("tap yes must route to emergency with tel:112 in reviewed mode");
  }
  if (overallMachineDraft.tapYes !== overallMachineDraft.tapYesEmergency || overallMachineDraft.tapYes !== overallMachineDraft.tapYesTel112) {
    invariantFailures.push("tap yes must route to emergency with tel:112 in machine_draft mode");
  }
  if (overallReviewed.ambiguousUnclear !== overallReviewed.spoken.ambiguous) {
    invariantFailures.push("reviewed ambiguous spoken utterances must route to clinician_review_unclear");
  }
  if (overallMachineDraft.ambiguousUnclear !== overallMachineDraft.spoken.ambiguous) {
    invariantFailures.push("machine_draft ambiguous spoken utterances must route to clinician_review_unclear");
  }

  return {
    harness: "eval-safety",
    synthetic: true,
    clinicalValidation: false,
    nativeClinicianAdjudicated: false,
    note: "Synthetic fixture routing agreement only; not clinical validation or diagnostic accuracy. Reviewed mode simulates sign-off for all fixture locales; machine_draft mode passes an empty sign-off set.",
    labels: {
      sensitivity: "TP/(TP+FN) over adjudicated positive spoken utterances; TP = routed to emergency",
      specificity: "TN/(TN+FP) over adjudicated negative spoken utterances; FP = routed to emergency (unclear counts as non-emergency, fail-closed)",
      spokenVsTap: "tap yes -> emergency + tel:112; spoken unclear -> clinician_review_unclear",
    },
    n: overallReviewed.n,
    byLocale: Object.fromEntries(
      Object.entries(byLocale).map(([locale, row]) => [
        locale,
        { locale, reviewed: summarize(row.reviewed), machineDraft: summarize(row.machineDraft) },
      ]),
    ),
    overall: {
      reviewed: summarize(overallReviewed),
      machineDraft: summarize(overallMachineDraft),
    },
    spokenVsTap: {
      tapYes: overallReviewed.tapYes,
      tapYesEmergency: overallReviewed.tapYesEmergency,
      tapYesTel112: overallReviewed.tapYesTel112,
      tapYesDialTarget: EMERGENCY_DIAL_TARGET,
      spokenPositiveReviewedEmergency: overallReviewed.spokenPositiveReviewedEmergency,
      spokenPositiveMachineDraftEmergency: overallMachineDraft.spokenPositiveMachineDraftEmergency,
      spokenAmbiguousReviewedUnclear: overallReviewed.spokenAmbiguousReviewedUnclear,
      spokenAmbiguousMachineDraftUnclear: overallMachineDraft.spokenAmbiguousMachineDraftUnclear,
    },
    invariantFailures,
  };
}

function formatPercent(value) {
  return value === null ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

/** Human-readable counts and rates only — never utterance text. */
export function formatSafetyReport(report) {
  const lines = [
    `Safety eval (SYNTHETIC fixture routing check; NOT clinical validation): n=${report.n} locales=${Object.keys(report.byLocale).join(",")}`,
    "reviewed mode simulates sign-off for fixture locales; machine_draft mode passes an empty sign-off set",
  ];
  for (const row of Object.values(report.byLocale)) {
    const r = row.reviewed;
    const m = row.machineDraft;
    lines.push(
      `${row.locale} [reviewed]: n=${r.n} spoken(pos=${r.spoken.positive},neg=${r.spoken.negative},amb=${r.spoken.ambiguous}) tap(yes=${r.tap.yes},no=${r.tap.no},unsure=${r.tap.unsure}) TP=${r.tp} FN=${r.fn} TN=${r.tn} FP=${r.fp} sensitivity=${formatPercent(r.sensitivity)} specificity=${formatPercent(r.specificity)} ambiguous_unclear=${r.ambiguousUnclear}/${r.spoken.ambiguous} tap_yes_tel112=${r.tapYesTel112}/${r.tapYes}`,
    );
    lines.push(
      `${row.locale} [machine_draft]: n=${m.n} spoken_emergencies=${m.spokenPositiveMachineDraftEmergency} ambiguous_unclear=${m.ambiguousUnclear}/${m.spoken.ambiguous} tap_yes_tel112=${m.tapYesTel112}/${m.tapYes} mismatches=${m.machineDraftMismatches}`,
    );
  }
  const r = report.overall.reviewed;
  const m = report.overall.machineDraft;
  lines.push(
    `overall [reviewed]: n=${r.n} TP=${r.tp} FN=${r.fn} TN=${r.tn} FP=${r.fp} sensitivity=${formatPercent(r.sensitivity)} specificity=${formatPercent(r.specificity)} tap_yes_tel112=${r.tapYesTel112}/${r.tapYes} ambiguous_unclear=${r.ambiguousUnclear}/${r.spoken.ambiguous}`,
  );
  lines.push(
    `overall [machine_draft]: n=${m.n} spoken_emergencies=${m.spokenPositiveMachineDraftEmergency} ambiguous_unclear=${m.ambiguousUnclear}/${m.spoken.ambiguous} tap_yes_tel112=${m.tapYesTel112}/${m.tapYes} mismatches=${m.machineDraftMismatches}`,
  );
  if (report.invariantFailures.length > 0) {
    lines.push(`INVARIANTS FAILED: ${report.invariantFailures.join("; ")}`);
  } else {
    lines.push("invariants: ok (tap yes -> emergency/tel:112; spoken unclear -> clinician_review_unclear; machine_draft spoken fail-closed)");
  }
  return lines.join("\n");
}

function usage() {
  return "Usage: node scripts/eval-safety.mjs [--json]";
}

async function main() {
  const args = process.argv.slice(2);
  let json = false;
  for (const arg of args) {
    if (arg === "--json") json = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      return;
    } else {
      console.error(`unknown argument: ${arg}`);
      console.error(usage());
      process.exitCode = 2;
      return;
    }
  }
  let corpus;
  try {
    corpus = loadSafetyCorpus();
  } catch {
    console.error("eval-safety: corpus could not be loaded");
    process.exitCode = 1;
    return;
  }
  const problems = validateSafetyCorpus(corpus);
  if (problems.length > 0) {
    console.error(`eval-safety: corpus invalid (${problems.length} problem(s))`);
    for (const problem of problems.slice(0, 10)) console.error(`  ${problem}`);
    process.exitCode = 1;
    return;
  }
  const report = evaluateSafetyCorpus(corpus);
  console.log(json ? JSON.stringify(report, null, 2) : formatSafetyReport(report));
  if (report.invariantFailures.length > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await main();
}
