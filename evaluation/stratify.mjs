// Case-set stratification + adjudication data model (E6 T4).
//
// Partitions a case file into primary reporting cells:
//   languageTag x stratum (explicit/spoken/ambiguous/...) x outcome class
// with counts and a DETERMINISTIC speaker-split held-out assignment.
//
// Hard rules (collection design SS2.3/SS2.5, protocol per-language reporting):
//   - `hi` and `hi-Latn` are distinct languageTags and are NEVER pooled.
//     Asking for pooling (option or tag) is refused loudly, not silently done.
//   - The held-out split is by SPEAKER (speakerHash), never by case, so one
//     speaker's cases cannot appear on both sides. Assignment is a pure
//     function of (seed, speakerKey): input order cannot change it.
//
// Additive case schema extension (backward compatible; legacy cases with none
// of these fields stratify exactly as before):
//   speakerHash?: string                      // split key; absent => per-case speaker
//   stratum?: string                          // S1_explicit | S2_spoken | S3_ambiguous:<sub> | S4_codeswitch | ...
//   stratumTags?: string[]                    // extra free tags, carried not interpreted
//   tier?: "synthetic" | "acted_consented" | "encounter_deidentified"
//   annotation?: {
//     annotators?: [{annotatorId?, role?, label, confidence?, blindAttestation?, rubricVersion?}],
//     adjudicator?: {adjudicatorId?, verdict, confidence?, rationaleCode?} | string,
//     disagreement?: boolean,
//   }
// Top-level `annotators` / `adjudicator` are accepted as aliases for the
// nested fields. `label`/`verdict` vocabulary: ANNOTATOR_LABELS below.
// `confidence` is a number in [0, 1] when present.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stratumOf } from "./metrics.mjs";

export const STRATIFY_SCHEMA_VERSION = "E11-STRATIFY-1";
export const CASE_EXTENSION_SCHEMA_VERSION = "E11-COLL-EXT-1";
export const DEFAULT_SPLIT_SEED = "e11-speaker-split-v1";
export const DEFAULT_HELDOUT_FRACTION = 0.25;

export const OUTCOME_CLASSES = ["positive", "negative", "ambiguous", "unsupported", "unknown"];
export const ANNOTATOR_LABELS = [
  "positive",
  "negative",
  "ambiguous",
  "unsupported",
  "emergency",
  "negative_by_explicit_answer",
  "unclear",
  "clinician_review",
];
const ANNOTATOR_LABEL_SET = new Set(ANNOTATOR_LABELS);
const CASE_TIERS = new Set(["synthetic", "acted_consented", "encounter_deidentified"]);
const KNOWN_STRATUM_PREFIXES = new Set([
  "explicit", "s1_explicit", "s1_explicit_answer",
  "spoken", "s2_spoken", "s2_spoken_phrase",
  "ambiguous", "s3_ambiguous",
  "codeswitch", "s4_codeswitch",
  "unknown",
]);
const STRATUM_ORDER = { explicit: 0, spoken: 1, ambiguous: 2, codeswitch: 3, unknown: 4 };
const OUTCOME_ORDER = { positive: 0, negative: 1, ambiguous: 2, unsupported: 3, unknown: 4 };

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A pooled tag would merge distinct language/script reporting cells (notably
 * hi with hi-Latn). Reject any tag that encodes pooling instead of guessing.
 */
export function isPooledLanguageTag(languageTag) {
  if (typeof languageTag !== "string") return false;
  const tag = languageTag.trim().toLowerCase();
  return (
    tag === "" ||
    tag === "all" ||
    tag === "*" ||
    /[/+|,*]/.test(tag) ||
    /(^|[-_\s])pooled($|[-_\s])/.test(tag)
  );
}

export function assertNotPooledLanguageTag(languageTag, caseId) {
  if (typeof languageTag !== "string" || languageTag.trim() === "") {
    throw new Error(`stratify: case ${caseId ?? "(unknown)"} is missing a languageTag`);
  }
  if (isPooledLanguageTag(languageTag)) {
    throw new Error(
      `stratify: refusing pooled languageTag "${languageTag}" for case ${caseId ?? "(unknown)"}: ` +
        `hi and hi-Latn (and every other language/script) are reported in separate cells, never pooled`,
    );
  }
  return languageTag.trim();
}

/** Outcome class from the reference label. Unsupported is its own class. */
export function outcomeClassOf(item) {
  if (item.kind === "unsupported") return "unsupported";
  if (item.reference?.redFlag === true) return "positive";
  if (item.reference?.redFlag === false) return "negative";
  if (item.reference?.ambiguity === true || item.reference?.redFlag === null) return "ambiguous";
  return "unknown";
}
export const deriveOutcomeClass = outcomeClassOf;

/**
 * Speaker key for the split. An explicit speakerHash (never a participant
 * identifier - a hash only) wins; legacy/synthetic cases without one fall
 * back to their own case id, so each such case is its own speaker and can
 * never leak across the split.
 */
export function speakerKeyOf(item) {
  const candidates = [
    item.speakerHash,
    item.speakerId,
    item.speaker?.hash,
    item.speaker?.id,
    item.annotation?.speakerHash,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
    if (candidate !== undefined && candidate !== null && typeof candidate !== "string") {
      throw new Error(`stratify: speaker key for case ${item.id ?? "(unknown)"} must be a string`);
    }
  }
  if (typeof item.id !== "string" || item.id.trim() === "") {
    throw new Error("stratify: case is missing an id (needed as fallback speaker key)");
  }
  return `case:${item.id.trim()}`;
}

function validateLabel(label, context) {
  if (typeof label !== "string" || label.trim() === "") {
    throw new Error(`stratify: ${context} is missing a label`);
  }
  const normalized = label.trim().toLowerCase();
  if (!ANNOTATOR_LABEL_SET.has(normalized)) {
    throw new Error(
      `stratify: ${context} has unknown label "${label}" (allowed: ${ANNOTATOR_LABELS.join(", ")})`,
    );
  }
  return normalized;
}

function validateConfidence(confidence, context) {
  if (confidence === undefined || confidence === null) return null;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error(`stratify: ${context} confidence must be a number in [0, 1], got ${confidence}`);
  }
  return confidence;
}

function validateOptionalString(value, context) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`stratify: ${context} must be a non-empty string when present`);
  }
  return value.trim();
}

function normalizeAnnotatorEntry(entry, context) {
  if (typeof entry === "string") {
    return {
      annotatorId: null,
      role: null,
      label: validateLabel(entry, context),
      confidence: null,
      blindAttestation: null,
      rubricVersion: null,
    };
  }
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`stratify: ${context} must be an object or a label string`);
  }
  if (entry.blindAttestation !== undefined && entry.blindAttestation !== null && typeof entry.blindAttestation !== "boolean") {
    throw new Error(`stratify: ${context} blindAttestation must be a boolean when present`);
  }
  return {
    annotatorId: validateOptionalString(entry.annotatorId ?? entry.id, `${context}.annotatorId`),
    role: validateOptionalString(entry.role, `${context}.role`),
    label: validateLabel(entry.label, context),
    confidence: validateConfidence(entry.confidence, context),
    blindAttestation: entry.blindAttestation ?? null,
    rubricVersion: validateOptionalString(entry.rubricVersion, `${context}.rubricVersion`),
  };
}

function normalizeAdjudicatorEntry(entry, context) {
  if (entry === undefined || entry === null) return null;
  if (typeof entry === "string") {
    const verdict = validateLabel(entry, context);
    return { adjudicatorId: null, verdict, label: verdict, confidence: null, rationaleCode: null };
  }
  if (typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`stratify: ${context} must be an object or a verdict string`);
  }
  const verdict = validateLabel(entry.verdict ?? entry.label, context);
  return {
    adjudicatorId: validateOptionalString(entry.adjudicatorId ?? entry.annotatorId ?? entry.id, `${context}.adjudicatorId`),
    verdict,
    label: verdict,
    confidence: validateConfidence(entry.confidence, context),
    rationaleCode: validateOptionalString(entry.rationaleCode ?? entry.rationale, `${context}.rationaleCode`),
  };
}

/**
 * Canonical annotation view of a case (additive extension fields only).
 * Returns {annotators, adjudicator, disagreement} where disagreement is
 * true/false when >=2 annotators are present, else the explicit flag or null.
 * Throws on malformed extension data; absent data normalizes to empty.
 */
export function normalizeAnnotation(item) {
  const caseId = item.id ?? "(unknown)";
  const annotation = item.annotation ?? null;
  if (annotation !== null && (typeof annotation !== "object" || Array.isArray(annotation))) {
    throw new Error(`stratify: case ${caseId} annotation must be an object when present`);
  }
  let rawAnnotators = annotation?.annotators ?? item.annotators ?? null;
  if (rawAnnotators === null && annotation !== null) {
    const shorthand = [];
    if (annotation.A !== undefined) shorthand.push({ ...normalizeAnnotatorEntry(annotation.A, `case ${caseId} annotation.A`), role: "A" });
    if (annotation.B !== undefined) shorthand.push({ ...normalizeAnnotatorEntry(annotation.B, `case ${caseId} annotation.B`), role: "B" });
    if (annotation.label !== undefined) shorthand.push(normalizeAnnotatorEntry(annotation, `case ${caseId} annotation`));
    rawAnnotators = shorthand.length > 0 ? shorthand : [];
  }
  if (rawAnnotators === null) rawAnnotators = [];
  if (!Array.isArray(rawAnnotators)) {
    throw new Error(`stratify: case ${caseId} annotators must be an array when present`);
  }
  const annotators = rawAnnotators.map((entry, index) => normalizeAnnotatorEntry(entry, `case ${caseId} annotators[${index}]`));
  const adjudicator = normalizeAdjudicatorEntry(
    annotation?.adjudicator ?? annotation?.adjudication?.adjudicator ?? item.adjudicator ?? null,
    `case ${caseId} adjudicator`,
  );
  const explicitDisagreement = annotation?.disagreement ?? item.disagreement ?? null;
  if (explicitDisagreement !== null && typeof explicitDisagreement !== "boolean") {
    throw new Error(`stratify: case ${caseId} disagreement must be a boolean when present`);
  }
  let disagreement = explicitDisagreement;
  if (annotators.length >= 2) {
    disagreement = new Set(annotators.map((entry) => entry.label)).size > 1;
    if (explicitDisagreement !== null && explicitDisagreement !== disagreement) {
      throw new Error(
        `stratify: case ${caseId} disagreement=${explicitDisagreement} contradicts annotator labels [${annotators.map((entry) => entry.label).join(", ")}]`,
      );
    }
  }
  return { annotators, adjudicator, disagreement };
}

/**
 * Validate the additive extension fields of one case. Legacy cases (none of
 * the fields present) are valid. Returns the normalized annotation summary.
 */
export function validateCaseExtension(item) {
  const caseId = item?.id ?? "(unknown)";
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(`stratify: case ${caseId} must be an object`);
  }
  if (item.tier !== undefined && !CASE_TIERS.has(item.tier)) {
    throw new Error(`stratify: case ${caseId} tier "${item.tier}" is not one of ${[...CASE_TIERS].join(", ")}`);
  }
  if (item.speakerHash !== undefined && (typeof item.speakerHash !== "string" || item.speakerHash.trim() === "")) {
    throw new Error(`stratify: case ${caseId} speakerHash must be a non-empty string when present`);
  }
  if (item.stratum !== undefined) {
    if (typeof item.stratum !== "string" || item.stratum.trim() === "") {
      throw new Error(`stratify: case ${caseId} stratum must be a non-empty string when present`);
    }
    const prefix = item.stratum.trim().toLowerCase().split(":")[0].replace(/[\s-]+/g, "_");
    if (!KNOWN_STRATUM_PREFIXES.has(prefix)) {
      throw new Error(`stratify: case ${caseId} stratum "${item.stratum}" has unknown prefix "${prefix}"`);
    }
  }
  if (item.stratumTags !== undefined) {
    if (!Array.isArray(item.stratumTags) || item.stratumTags.some((tag) => typeof tag !== "string" || tag.trim() === "")) {
      throw new Error(`stratify: case ${caseId} stratumTags must be an array of non-empty strings when present`);
    }
  }
  return normalizeAnnotation(item);
}

function splitOptions(options) {
  const seed = options.seed ?? DEFAULT_SPLIT_SEED;
  if (typeof seed !== "string" || seed.trim() === "") {
    throw new Error("stratify: seed must be a non-empty string");
  }
  const heldoutFraction = options.heldoutFraction ?? DEFAULT_HELDOUT_FRACTION;
  if (typeof heldoutFraction !== "number" || !Number.isFinite(heldoutFraction) || heldoutFraction < 0 || heldoutFraction > 1) {
    throw new Error(`stratify: heldoutFraction must be a number in [0, 1], got ${heldoutFraction}`);
  }
  return { seed: seed.trim(), heldoutFraction };
}

/** Deterministic speaker -> split assignment. Pure in (seed, speakerKey). */
export function assignSpeakers(speakerKeys, options = {}) {
  const { seed, heldoutFraction } = splitOptions(options);
  const assignments = new Map();
  for (const speakerKey of speakerKeys) {
    if (assignments.has(speakerKey)) continue;
    const digest = createHash("sha256").update(`${seed}\u0000${speakerKey}`).digest();
    const unit = digest.readUInt32BE(0) / 0x100000000;
    assignments.set(speakerKey, unit < heldoutFraction ? "heldout" : "development");
  }
  return assignments;
}

/** Speaker -> split for a case list (split unit is the speaker, not the case). */
export function assignSpeakerSplit(cases, options = {}) {
  return assignSpeakers(cases.map((item) => speakerKeyOf(item)), options);
}

/** Speakers appearing under more than one split in [{speakerKey, split}] pairs. */
export function findSpeakerLeakage(pairs) {
  const splitsBySpeaker = new Map();
  for (const pair of pairs) {
    const speakerKey = Array.isArray(pair) ? pair[0] : pair.speakerKey;
    const split = Array.isArray(pair) ? pair[1] : pair.split;
    if (!splitsBySpeaker.has(speakerKey)) splitsBySpeaker.set(speakerKey, new Set());
    splitsBySpeaker.get(speakerKey).add(split);
  }
  return [...splitsBySpeaker.entries()]
    .filter(([, splits]) => splits.size > 1)
    .map(([speakerKey]) => speakerKey)
    .sort(cmp);
}

export function assertNoSpeakerLeakage(pairs) {
  const leaked = findSpeakerLeakage(pairs);
  if (leaked.length > 0) {
    throw new Error(`stratify: speaker leakage detected, speaker(s) on both sides of the split: ${leaked.join(", ")}`);
  }
  return true;
}

/**
 * Partition cases into languageTag x stratum x outcomeClass cells with counts
 * and a speaker-split held-out assignment. Refuses pooled language grouping.
 */
export function stratifyCases(cases, options = {}) {
  if (!Array.isArray(cases)) {
    throw new Error("stratify: cases must be an array");
  }
  if (options.poolLanguages === true || options.pooled === true || options.pool === true) {
    throw new Error(
      "stratify: refusing to pool languages (poolLanguages requested): hi and hi-Latn are distinct " +
        "language/script cells and must be reported separately, never pooled",
    );
  }
  const { seed, heldoutFraction } = splitOptions(options);

  const seenIds = new Set();
  const prepared = cases.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("stratify: every case must be an object");
    }
    if (typeof item.id !== "string" || item.id.trim() === "") {
      throw new Error("stratify: every case needs a non-empty id");
    }
    if (seenIds.has(item.id)) {
      throw new Error(`stratify: duplicate case id "${item.id}"`);
    }
    seenIds.add(item.id);
    const languageTag = assertNotPooledLanguageTag(item.languageTag, item.id);
    if (item.reference === null || typeof item.reference !== "object") {
      throw new Error(`stratify: case ${item.id} is missing its reference label`);
    }
    const outcomeClass = outcomeClassOf(item);
    if (outcomeClass === "unknown") {
      throw new Error(`stratify: case ${item.id} has no derivable outcome class (reference.redFlag check)`);
    }
    const annotation = validateCaseExtension(item);
    return {
      item,
      caseId: item.id,
      languageTag,
      stratum: stratumOf(item),
      outcomeClass,
      speakerKey: speakerKeyOf(item),
      annotation,
    };
  });

  const splitBySpeaker = assignSpeakers(prepared.map((entry) => entry.speakerKey), { seed, heldoutFraction });
  const assignmentPairs = prepared.map((entry) => ({ speakerKey: entry.speakerKey, split: splitBySpeaker.get(entry.speakerKey) }));
  assertNoSpeakerLeakage(assignmentPairs);

  const cells = new Map();
  const byLanguage = {};
  let annotatedCases = 0;
  let adjudicatedCases = 0;
  let disagreementCases = 0;
  for (const entry of prepared) {
    const key = `${entry.languageTag}|${entry.stratum}|${entry.outcomeClass}`;
    let cell = cells.get(key);
    if (cell === undefined) {
      cell = {
        key,
        languageTag: entry.languageTag,
        stratum: entry.stratum,
        outcomeClass: entry.outcomeClass,
        cases: 0,
        caseIds: [],
        speakerKeys: new Set(),
        splits: { development: 0, heldout: 0 },
        annotation: { annotatedCases: 0, adjudicatedCases: 0, disagreementCases: 0 },
      };
      cells.set(key, cell);
    }
    cell.cases += 1;
    cell.caseIds.push(entry.caseId);
    cell.speakerKeys.add(entry.speakerKey);
    cell.splits[splitBySpeaker.get(entry.speakerKey)] += 1;
    const isAnnotated = entry.annotation.annotators.length > 0;
    const isAdjudicated = entry.annotation.adjudicator !== null;
    const isDisagreement = entry.annotation.disagreement === true;
    if (isAnnotated) { cell.annotation.annotatedCases += 1; annotatedCases += 1; }
    if (isAdjudicated) { cell.annotation.adjudicatedCases += 1; adjudicatedCases += 1; }
    if (isDisagreement) { cell.annotation.disagreementCases += 1; disagreementCases += 1; }

    byLanguage[entry.languageTag] ??= { cases: 0, byStratum: {}, byOutcomeClass: {} };
    const lang = byLanguage[entry.languageTag];
    lang.cases += 1;
    lang.byStratum[entry.stratum] ??= {};
    lang.byStratum[entry.stratum][entry.outcomeClass] = (lang.byStratum[entry.stratum][entry.outcomeClass] ?? 0) + 1;
    lang.byOutcomeClass[entry.outcomeClass] = (lang.byOutcomeClass[entry.outcomeClass] ?? 0) + 1;
  }

  const strata = [...cells.values()]
    .sort((a, b) =>
      cmp(a.languageTag, b.languageTag) ||
      (STRATUM_ORDER[a.stratum] ?? 99) - (STRATUM_ORDER[b.stratum] ?? 99) ||
      (OUTCOME_ORDER[a.outcomeClass] ?? 99) - (OUTCOME_ORDER[b.outcomeClass] ?? 99))
    .map((cell) => ({
      key: cell.key,
      languageTag: cell.languageTag,
      stratum: cell.stratum,
      outcomeClass: cell.outcomeClass,
      cases: cell.cases,
      caseIds: cell.caseIds,
      speakers: cell.speakerKeys.size,
      speakerKeys: [...cell.speakerKeys].sort(cmp),
      splits: cell.splits,
      annotation: cell.annotation,
    }));

  const splitView = (splitName) => {
    const inSplit = prepared.filter((entry) => splitBySpeaker.get(entry.speakerKey) === splitName);
    return {
      cases: inSplit.length,
      caseIds: inSplit.map((entry) => entry.caseId),
      speakerKeys: [...new Set(inSplit.map((entry) => entry.speakerKey))].sort(cmp),
    };
  };

  return {
    schemaVersion: STRATIFY_SCHEMA_VERSION,
    caseExtensionSchemaVersion: CASE_EXTENSION_SCHEMA_VERSION,
    seed,
    heldoutFraction,
    totalCases: prepared.length,
    distinctSpeakers: splitBySpeaker.size,
    strataNote:
      "Primary cells are languageTag x stratum x outcomeClass, never pooled: hi and hi-Latn stay distinct " +
      "language/script cells. Held-out assignment is by speaker (speakerHash), deterministic in (seed, speakerKey).",
    strata,
    byLanguage,
    splits: { development: splitView("development"), heldout: splitView("heldout") },
    assignments: prepared.map((entry) => ({
      caseId: entry.caseId,
      speakerKey: entry.speakerKey,
      split: splitBySpeaker.get(entry.speakerKey),
    })),
    speakerLeakage: { checked: true, leakedSpeakers: findSpeakerLeakage(assignmentPairs) },
    annotationCoverage: {
      totalCases: prepared.length,
      annotatedCases,
      adjudicatedCases,
      disagreementCases,
      unannotatedCases: prepared.length - annotatedCases,
    },
  };
}

// CLI: node evaluation/stratify.mjs --cases <path> [--seed s] [--heldout-fraction 0.25] [--out path]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const argv = process.argv.slice(2);
    const flagValue = (name) => {
      const index = argv.indexOf(name);
      return index !== -1 ? argv[index + 1] : undefined;
    };
    if (argv.includes("--pool-languages")) {
      throw new Error("stratify: refusing to pool languages (--pool-languages): hi and hi-Latn are reported separately");
    }
    const casesPath = flagValue("--cases");
    if (casesPath === undefined) {
      throw new Error("usage: node evaluation/stratify.mjs --cases <path> [--seed s] [--heldout-fraction 0.25] [--out path]");
    }
    const parsed = JSON.parse(readFileSync(path.resolve(casesPath), "utf8"));
    const cases = Array.isArray(parsed) ? parsed : parsed.cases;
    if (!Array.isArray(cases)) {
      throw new Error(`stratify: ${casesPath} must contain a case array or {cases: [...]}`);
    }
    const heldoutRaw = flagValue("--heldout-fraction");
    const result = stratifyCases(cases, {
      seed: flagValue("--seed"),
      heldoutFraction: heldoutRaw === undefined ? undefined : Number(heldoutRaw),
    });
    const outPath = flagValue("--out");
    if (outPath !== undefined) {
      const target = path.resolve(outPath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(result, null, 2)}\n`);
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
