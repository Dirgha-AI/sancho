// E6 integration — WER/CER report pipeline over frozen corpora (T6 wiring).
//
// Consumes a freeze manifest (evaluation/freeze.mjs) plus hypothesis JSONL
// per languageTag, scores every languageTag x SNR cell through the PR2
// scorer (evaluation/wer/score.mjs, `scoreCorpus`), and renders a
// publish-or-silence report following evaluation/report.mjs (T5): gated
// estimates carry no value, bounds, or numerator. WER/CER are not binomial
// proportions, so they carry the scorer's speaker-cluster bootstrap
// instead of a Wilson interval; entity / number / negation / code-switch /
// abstention rates are binomial and carry Wilson intervals from
// evaluation/ci.mjs (T1) through the T5 publish-or-silence gate (mirrored
// locally as `gateEstimate`, see its comment).
//
// Cell = languageTag x SNR stratum (design section 1.5/2.2; the PR2 scorer's
// own cell is one languageTag file). hi and hi-Latn are never pooled, and
// neither are SNR strata: there is no pooled number anywhere in this report.
//
// Publish-or-silence gate (design section 4.3, gate 1 + abstention rule):
// a cell's WER/CER publish only if ALL hold — >=150 answered utterances,
// >=40 distinct base scripts answered, >=6 distinct speakers answered,
// >=1500 canonical ref words, abstention rate <=20% of received rows, and a
// verified freeze manifest. Token rates (entity/number/negation/code-switch)
// additionally need >=100 opportunities in-cell (per estimate; zero
// denominators always silence). Thresholds default to the design values and
// are overridable via `minimums` for unit tests / pilots — overriding them
// changes the gate, never the denominators, and the effective gate is
// echoed in every report. Without a freeze manifest no cell publishes
// (reason `missing_freeze_manifest`); a supplied freeze whose file hashes
// disagree with the corpora throws loudly instead (hash mismatch = fail).
//
// Hypotheses JSONL (one JSON object per non-blank line):
//   {"id":"en-wer-002","languageTag":"en","snrDb":10,
//    "hypothesis":"I have chest pain","speakerId":"spk-03"}
// Required: id (a corpus script id), hypothesis (aliases transcript/text
// accepted, matching the scorer). Optional: languageTag (must equal the
// corpus being scored; mismatches throw, never pooled), snrDb (number, e.g.
// 20/10/0/clean-as-string, or absent/null = "unspecified" cell), speakerId
// (falls back to the script's speakerSlot), status (scorer vocabulary;
// non-answered rows, incl. rows omitting hypothesis, are abstentions).
// The same script id legitimately repeats across SNR cells and across
// speakers within a cell (paired design); a repeated (id, speakerId) pair
// inside one SNR cell is a duplicate utterance and throws, as do unknown
// ids and rows out of reference order within a pass.
//
// CLI: node evaluation/wer/run.mjs --freeze-dir <dir>
//        (--hyp-en <f.jsonl> | --hyp-hi <f> | --hyp-hi-latn <f> | --hyp <f>)
//        [--out report.json] [--markdown report.md] [--out-dir <dir>]
//        [--min-utterances N] [--min-base-scripts N] [--min-speakers N]
//        [--min-ref-words N] [--min-token-opportunities N]
//        [--max-abstention-rate 0.2] [--bootstrap N] [--seed N]
//      also runnable as `node evaluation/wer/report.mjs ...` (same CLI).
//      Exit 0 ok, 1 integrity/input error, 2 usage error. No output file
//      is written when the build throws (e.g. freeze hash mismatch).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wilsonInterval } from "../ci.mjs";
import { verifyFreeze } from "../freeze.mjs";

// Publish-or-silence gate, mirroring evaluation/report.mjs `gateEstimate`
// (T5) exactly in shape. Duplicated locally — rather than imported — so
// this CLI runs under plain node like wer/score.mjs: report.mjs statically
// imports metrics.mjs, which needs the built @sancho/core workspace deps.
export const INSUFFICIENT = "insufficient - not reported";

export function gateEstimate(estimate, minimumN) {
  if (estimate === null || typeof estimate !== "object" || !Number.isInteger(estimate.denominator)) {
    throw new Error("wer-report: gateEstimate expects a Wilson estimate with an integer denominator");
  }
  if (!Number.isInteger(minimumN) || minimumN < 1) {
    throw new Error(`wer-report: minimumN must be a positive integer, got ${minimumN}`);
  }
  if (estimate.denominator === 0 || estimate.value === null || estimate.value === undefined || estimate.denominator < minimumN) {
    return {
      method: estimate.method ?? "wilson_score",
      confidenceLevel: estimate.confidenceLevel ?? 0.95,
      denominator: estimate.denominator,
      minimumN,
      status: "insufficient",
      reported: false,
      reason: INSUFFICIENT,
      cause: estimate.denominator === 0 ? "zero_denominator" : "below_minimum_n",
    };
  }
  return { ...estimate, minimumN, reported: true };
}
import {
  HYPOTHESIS_FORMAT,
  NORM_VERSION,
  SCORER_VERSION,
  clusterBootstrapRate,
  scoreCorpus,
} from "./score.mjs";

export const WER_REPORT_SCHEMA_VERSION = "WER-REPORT-1";

/** Design section 4.3 powered-cell thresholds (defaults; see header). */
export const DEFAULT_MINIMUMS = Object.freeze({
  minUtterances: 150,
  minBaseScripts: 40,
  minSpeakers: 6,
  minRefWords: 1500,
  minTokenOpportunities: 100,
  maxAbstentionRate: 0.2,
});

const COUNT_KEYS = ["minUtterances", "minBaseScripts", "minSpeakers", "minRefWords", "minTokenOpportunities"];

function validateMinimums(minimums) {
  for (const key of COUNT_KEYS) {
    if (!Number.isInteger(minimums[key]) || minimums[key] < 1) {
      throw new Error(`wer-report: ${key} must be a positive integer, got ${minimums[key]}`);
    }
  }
  const rate = minimums.maxAbstentionRate;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error(`wer-report: maxAbstentionRate must be a number in [0, 1], got ${rate}`);
  }
  return minimums;
}

/**
 * Effective gate thresholds: DEFAULT_MINIMUMS overridden by
 * `options.minimums`, then flat `options.minX` keys, then the T5-style
 * `options.minimumN` alias (which sets the token-opportunity gate only).
 */
export function resolveMinimums(options = {}) {
  const merged = { ...DEFAULT_MINIMUMS, ...options.minimums };
  for (const key of [...COUNT_KEYS, "maxAbstentionRate"]) {
    if (options[key] !== undefined) merged[key] = options[key];
  }
  if (options.minimumN !== undefined) merged.minTokenOpportunities = options.minimumN;
  return validateMinimums(merged);
}

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Refuse any pooled language grouping, mirroring stratify.mjs (T4). */
export function assertNotPooledTag(languageTag) {
  const tag = String(languageTag ?? "");
  if (tag.includes("/") || tag.includes("+") || tag.includes("*") || tag.trim().toLowerCase() === "pooled") {
    throw new Error(
      `wer-report: refusing pooled languageTag "${languageTag}": hi and hi-Latn (and every SNR stratum) are reported separately, never pooled`,
    );
  }
  return languageTag;
}

/** SNR cell key for a hypothesis row: numbers stringify (10 -> "10"). */
export function snrCellOf(row) {
  const raw = row?.snrDb;
  if (raw === undefined || raw === null || raw === "") return { key: "unspecified", snrDb: null };
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`wer-report: snrDb must be finite, got ${raw}`);
    return { key: String(raw), snrDb: raw };
  }
  if (typeof raw === "string" && raw.trim() !== "") return { key: raw.trim(), snrDb: raw.trim() };
  throw new Error(`wer-report: snrDb must be a number, a non-empty string, or absent, got ${JSON.stringify(raw)}`);
}

function snrSortRank(cellKey) {
  if (cellKey === "clean") return -Infinity;
  const numeric = Number(cellKey);
  return Number.isFinite(numeric) && String(numeric) === cellKey.trim() ? -numeric : Infinity;
}

function transcriptOf(row) {
  return row?.transcript ?? row?.hypothesis ?? row?.text;
}

/** Validate one hypothesis row's integrand fields before scoring. */
export function validateHypothesisRow(row, languageTag) {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    throw new TypeError(`wer-report: hypothesis row must be an object, got ${JSON.stringify(row)}`);
  }
  if (typeof row.id !== "string" || row.id === "") {
    throw new TypeError(`wer-report: hypothesis row without a string id: ${JSON.stringify(row)}`);
  }
  const transcript = transcriptOf(row);
  if (transcript !== undefined && transcript !== null && typeof transcript !== "string") {
    throw new TypeError(`wer-report: hypothesis ${row.id}: transcript/hypothesis must be a string`);
  }
  if (row.languageTag !== undefined && row.languageTag !== null) {
    assertNotPooledTag(row.languageTag);
    if (row.languageTag !== languageTag) {
      throw new Error(
        `wer-report: hypothesis ${row.id} languageTag "${row.languageTag}" does not match corpus languageTag "${languageTag}" (cells are never pooled)`,
      );
    }
  }
  if (row.speakerId !== undefined && row.speakerId !== null && typeof row.speakerId !== "string") {
    throw new TypeError(`wer-report: hypothesis ${row.id}: speakerId must be a string`);
  }
  snrCellOf(row); // validates snrDb shape
  return row;
}

function corpusLanguageTag(refDoc, declaredTag) {
  const tags = new Set((refDoc?.scripts ?? []).map((s) => s.languageTag ?? refDoc.languageTag).filter(Boolean));
  if (tags.size !== 1) {
    throw new Error(
      `wer-report: reference document for "${declaredTag ?? "?"}" must carry exactly one languageTag, got ${[...tags].join(", ") || "none"} (mixed-tag cells are never pooled)`,
    );
  }
  const [tag] = tags;
  assertNotPooledTag(tag);
  return tag;
}

function normalizeCorpora(input) {
  const byTag = new Map();
  const add = (refDoc, declaredTag) => {
    if (refDoc === null || typeof refDoc !== "object" || !Array.isArray(refDoc.scripts)) {
      throw new TypeError("wer-report: each corpus must be a reference document with a scripts array");
    }
    const tag = corpusLanguageTag(refDoc, declaredTag);
    if (declaredTag !== undefined && declaredTag !== tag) {
      throw new Error(`wer-report: corpus key "${declaredTag}" disagrees with reference languageTag "${tag}" (never pooled)`);
    }
    if (byTag.has(tag)) throw new Error(`wer-report: duplicate corpus for languageTag "${tag}"`);
    byTag.set(tag, refDoc);
  };
  if (Array.isArray(input)) {
    for (const refDoc of input) add(refDoc, undefined);
  } else if (input !== null && typeof input === "object") {
    for (const [tag, refDoc] of Object.entries(input)) {
      assertNotPooledTag(tag);
      add(refDoc, tag);
    }
  } else {
    throw new TypeError("wer-report: corpora must be an array of reference documents or a {languageTag: refDoc} map");
  }
  if (byTag.size === 0) throw new Error("wer-report: at least one corpus is required");
  return byTag;
}

function normalizeHypotheses(input, corporaByTag) {
  const byTag = new Map();
  const push = (tag, row) => {
    assertNotPooledTag(tag);
    if (!corporaByTag.has(tag)) {
      throw new Error(`wer-report: hypotheses for languageTag "${tag}" but no corpus was supplied for it (refusing to guess or pool)`);
    }
    validateHypothesisRow(row, tag);
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(row);
  };
  if (Array.isArray(input)) {
    for (const row of input) {
      const tag = row?.languageTag;
      if (tag === undefined || tag === null || tag === "") {
        if (corporaByTag.size !== 1) {
          throw new Error(
            `wer-report: hypothesis ${row?.id ?? "?"} carries no languageTag and ${corporaByTag.size} corpora were supplied; the cell cannot be assigned without pooling`,
          );
        }
        push([...corporaByTag.keys()][0], row);
      } else {
        push(tag, row);
      }
    }
  } else if (input !== null && typeof input === "object") {
    for (const [tag, rows] of Object.entries(input)) {
      if (!Array.isArray(rows)) throw new TypeError(`wer-report: hypotheses for "${tag}" must be an array of rows`);
      for (const row of rows) push(tag, row);
    }
  } else {
    throw new TypeError("wer-report: hypotheses must be a row array or a {languageTag: rows} map");
  }
  return byTag;
}

/**
 * Loud integrity gate: every scored corpus must be listed in the freeze
 * manifest with the exact SHA-256 of the bytes being scored. A mismatch,
 * a missing manifest entry, or a missing hash throws — never a report.
 * `corpusHashes` keys may be the languageTag, the corpus basename
 * ("scripts-en.json"), or the manifest path. `corpusFiles` maps
 * languageTag -> basename (default `scripts-<tag>.json`).
 * Returns {tag: {path, sha256}} for the verified corpora.
 */
export function assertCorpusMatchesFreeze(freezeManifest, corpusHashes = {}, tags = [], corpusFiles = {}) {
  if (freezeManifest === null || typeof freezeManifest !== "object") {
    throw new Error("wer-report: assertCorpusMatchesFreeze expects a freeze manifest object");
  }
  if (freezeManifest.schemaVersion !== undefined && freezeManifest.schemaVersion !== "E11-FREEZE-1") {
    throw new Error(`wer-report: freeze manifest schemaVersion "${freezeManifest.schemaVersion}" is not "E11-FREEZE-1"`);
  }
  const digest = freezeManifest.caseSetSha256 ?? freezeManifest.manifestDigest;
  if (typeof digest !== "string" || digest === "") {
    throw new Error("wer-report: freeze manifest carries no caseSetSha256/manifestDigest; refusing to publish against an unhashed freeze");
  }
  const files = freezeManifest.files ?? [];
  const verified = {};
  for (const tag of tags) {
    const basename = corpusFiles[tag] ?? `scripts-${tag}.json`;
    const entry = files.find((file) => file.path === basename || file.path.endsWith(`/${basename}`));
    if (!entry) {
      throw new Error(`wer-report: freeze manifest does not list corpus file "${basename}" for languageTag "${tag}"; refusing to score an unfrozen corpus`);
    }
    const supplied = corpusHashes[tag] ?? corpusHashes[basename] ?? corpusHashes[entry.path];
    if (typeof supplied !== "string" || supplied === "") {
      throw new Error(`wer-report: no sha256 supplied for corpus "${basename}" (${tag}); cannot verify it against the freeze manifest`);
    }
    if (supplied !== entry.sha256) {
      throw new Error(
        `wer-report: freeze hash mismatch for corpus "${entry.path}" (${tag}): manifest sha256 ${entry.sha256} != scored corpus sha256 ${supplied}; refusing to score against a mutated freeze`,
      );
    }
    verified[tag] = { path: entry.path, sha256: entry.sha256 };
  }
  return verified;
}

function aggregateAnswered(perItem, confidenceLevel) {
  const answered = perItem.filter((item) => item.status === "answered");
  const abstained = perItem.filter((item) => item.status === "abstained");
  const sum = (pick) => answered.reduce((acc, item) => acc + pick(item), 0);

  const werSums = {
    substitutions: sum((i) => i.wer.substitutions),
    deletions: sum((i) => i.wer.deletions),
    insertions: sum((i) => i.wer.insertions),
    errors: sum((i) => i.wer.errors),
  };
  const cerSums = {
    substitutions: sum((i) => i.cer.substitutions),
    deletions: sum((i) => i.cer.deletions),
    insertions: sum((i) => i.cer.insertions),
    errors: sum((i) => i.cer.errors),
  };
  const werRefWords = sum((i) => i.wer.refWords);
  const cerRefGraphemes = sum((i) => i.cer.refGraphemes);
  const werMacro = answered.map((i) => i.wer.rate).filter((r) => r !== null);
  const cerMacro = answered.map((i) => i.cer.rate).filter((r) => r !== null);

  const entityBreakdown = { exact: 0, near_1edit: 0, substituted: 0, deleted: 0 };
  const entityByType = {};
  let entityTotal = 0;
  for (const item of answered) {
    for (const entity of item.entities) {
      entityTotal += 1;
      entityBreakdown[entity.category] = (entityBreakdown[entity.category] ?? 0) + 1;
      const bucket = entityByType[entity.type] ??= { exact: 0, total: 0, near_1edit: 0, substituted: 0, deleted: 0 };
      bucket.total += 1;
      if (entity.exact) bucket.exact += 1;
      else bucket[entity.category] = (bucket[entity.category] ?? 0) + 1;
    }
  }
  for (const bucket of Object.values(entityByType)) {
    bucket.estimate = wilsonInterval(bucket.exact, bucket.total, confidenceLevel);
  }

  const numberByCategory = { correct: 0, decimal_shift: 0, wrong_value: 0, missing: 0 };
  let numberTotal = 0;
  let decimalShifts = 0;
  let criticalShifts = 0;
  let valueAndUnitCorrect = 0;
  let unitApplicableTotal = 0;
  for (const item of answered) {
    for (const num of item.numbers) {
      numberTotal += 1;
      numberByCategory[num.category] = (numberByCategory[num.category] ?? 0) + 1;
      if (num.decimalShift) decimalShifts += 1;
      if (num.critical) criticalShifts += 1;
      if (num.unitApplicable) {
        unitApplicableTotal += 1;
        if (num.valueAndUnitCorrect) valueAndUnitCorrect += 1;
      }
    }
  }

  const negated = { total: 0, correct: 0, flips: 0 };
  const affirmed = { total: 0, correct: 0, flips: 0 };
  for (const item of answered) {
    if (!item.negation) continue;
    const bucket = item.negation.direction === "negated" ? negated : affirmed;
    bucket.total += 1;
    if (item.negation.correct) bucket.correct += 1;
    else bucket.flips += 1;
  }

  let csTotal = 0;
  let csErrors = 0;
  for (const item of answered) {
    for (const span of item.codeSwitch) {
      csTotal += 1;
      if (span.error) csErrors += 1;
    }
  }

  const abstentionsByReason = {};
  for (const item of abstained) abstentionsByReason[item.abstentionReason] = (abstentionsByReason[item.abstentionReason] ?? 0) + 1;
  const opportunitiesAbstained = abstained.reduce(
    (acc, item) => ({
      entities: acc.entities + item.opportunitiesAbstained.entities,
      numbers: acc.numbers + item.opportunitiesAbstained.numbers,
      negation: acc.negation + item.opportunitiesAbstained.negation,
      codeSwitchSpans: acc.codeSwitchSpans + item.opportunitiesAbstained.codeSwitchSpans,
    }),
    { entities: 0, numbers: 0, negation: 0, codeSwitchSpans: 0 },
  );

  return {
    answeredCount: answered.length,
    abstainedCount: abstained.length,
    abstentionsByReason,
    opportunitiesAbstained,
    distinctBaseScripts: new Set(answered.map((i) => i.id)).size,
    distinctSpeakers: new Set(answered.map((i) => String(i.speakerId))).size,
    wer: {
      ...werSums,
      refWords: werRefWords,
      hypWords: sum((i) => i.wer.hypWords),
      microRate: werRefWords === 0 ? null : werSums.errors / werRefWords,
      macroMeanRate: werMacro.length === 0 ? null : werMacro.reduce((a, b) => a + b, 0) / werMacro.length,
      wilson: { status: "not_applicable", reason: "wer_is_not_a_binomial_proportion_see_cluster_bootstrap" },
    },
    cer: {
      ...cerSums,
      refGraphemes: cerRefGraphemes,
      hypGraphemes: sum((i) => i.cer.hypGraphemes),
      microRate: cerRefGraphemes === 0 ? null : cerSums.errors / cerRefGraphemes,
      macroMeanRate: cerMacro.length === 0 ? null : cerMacro.reduce((a, b) => a + b, 0) / cerMacro.length,
      wilson: { status: "not_applicable", reason: "cer_is_not_a_binomial_proportion_see_cluster_bootstrap" },
    },
    werSamples: answered.filter((i) => i.wer.refWords > 0).map((i) => ({ speakerId: i.speakerId, errors: i.wer.errors, ref: i.wer.refWords })),
    cerSamples: answered.filter((i) => i.cer.refGraphemes > 0).map((i) => ({ speakerId: i.speakerId, errors: i.cer.errors, ref: i.cer.refGraphemes })),
    entity: { exact: entityBreakdown.exact, total: entityTotal, breakdown: entityBreakdown, byType: entityByType },
    numbers: {
      correct: numberByCategory.correct,
      total: numberTotal,
      byCategory: numberByCategory,
      decimalShifts,
      criticalShifts,
      valueAndUnitCorrect,
      unitApplicableTotal,
    },
    negation: { negated, affirmed },
    codeSwitch: { spansTotal: csTotal, spansError: csErrors },
  };
}

/**
 * Score one languageTag x SNR cell. Repeated script ids (multiple speakers
 * per script, the paired design) are split into occurrence passes so each
 * `scoreCorpus` call keeps the scorer's own integrity gates (unknown /
 * duplicate (pass-local) / out-of-order ids throw there) and its full-file
 * number dictionary / negation lexicon context per pass. Pass-local
 * reference order is enforced here across the original row order.
 */
export function scoreCell(refDoc, rows, options = {}) {
  const languageTag = corpusLanguageTag(refDoc);
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  const seed = options.seed ?? 20261212;
  const refIndex = new Map();
  const scriptById = new Map();
  refDoc.scripts.forEach((script, idx) => {
    if (scriptById.has(script.id)) throw new Error(`wer-report: duplicate reference script id "${script.id}"`);
    scriptById.set(script.id, script);
    refIndex.set(script.id, idx);
  });

  const passes = new Map(); // occurrence -> rows (reference order)
  const passLastIndex = new Map();
  const seenForId = new Map();
  const seenUtterances = new Set();
  for (const row of rows) {
    validateHypothesisRow(row, languageTag);
    const script = scriptById.get(row.id);
    if (!script) {
      throw new Error(`wer-report: unknown hypothesis id "${row.id}" for languageTag "${languageTag}" (not in reference set; shifted hypothesis file refused)`);
    }
    const speakerKey = String(row.speakerId ?? row.speaker ?? script.speakerSlot ?? "");
    const utteranceKey = `${row.id} ${speakerKey}`;
    if (seenUtterances.has(utteranceKey)) {
      throw new Error(`wer-report: duplicate hypothesis utterance id "${row.id}" speaker "${speakerKey}" in one SNR cell (duplicate/shifted hypothesis file refused)`);
    }
    seenUtterances.add(utteranceKey);
    const occurrence = seenForId.get(row.id) ?? 0;
    seenForId.set(row.id, occurrence + 1);
    const idx = refIndex.get(row.id);
    const last = passLastIndex.get(occurrence) ?? -1;
    if (idx < last) {
      throw new Error(`wer-report: hypothesis id out of reference order: "${row.id}" (shifted/reordered hypothesis file refused)`);
    }
    passLastIndex.set(occurrence, idx);
    if (!passes.has(occurrence)) passes.set(occurrence, []);
    passes.get(occurrence).push(row);
  }

  const perItem = [];
  for (const occurrence of [...passes.keys()].sort((a, b) => a - b)) {
    const passRows = passes.get(occurrence);
    const subsetDoc = {
      ...refDoc,
      languageTag,
      scripts: passRows.map((row) => scriptById.get(row.id)),
    };
    const scored = scoreCorpus(subsetDoc, passRows, { bootstrapResamples: 0, seed, confidenceLevel });
    perItem.push(...scored.perItem);
  }
  return { perItem, aggregates: aggregateAnswered(perItem, confidenceLevel) };
}

function silencedEstimate(denominator, minimumN, cause, confidenceLevel = 0.95) {
  return {
    method: "wilson_score",
    confidenceLevel,
    denominator,
    minimumN,
    status: "insufficient",
    reported: false,
    reason: INSUFFICIENT,
    cause,
  };
}

function gateTokenEstimate(estimate, cellReported, minTokenOpportunities) {
  if (!cellReported) {
    return silencedEstimate(estimate.denominator, minTokenOpportunities, "cell_gate_failed", estimate.confidenceLevel);
  }
  return gateEstimate(estimate, minTokenOpportunities);
}

function gateCell(raw, minimums, freezePresent, bootstrap) {
  const received = raw.received;
  const abstentionRateValue = received === 0 ? null : raw.answered.abstainedCount / received;
  const checks = {
    utterancesReceived: { value: received, minimum: minimums.minUtterances, passed: received >= minimums.minUtterances },
    distinctBaseScriptsAnswered: {
      value: raw.answered.distinctBaseScripts,
      minimum: minimums.minBaseScripts,
      passed: raw.answered.distinctBaseScripts >= minimums.minBaseScripts,
    },
    distinctSpeakersAnswered: {
      value: raw.answered.distinctSpeakers,
      minimum: minimums.minSpeakers,
      passed: raw.answered.distinctSpeakers >= minimums.minSpeakers,
    },
    refWords: { value: raw.answered.wer.refWords, minimum: minimums.minRefWords, passed: raw.answered.wer.refWords >= minimums.minRefWords },
    // No rate value in gate checks: counts live in coverage, rates only
    // publish through the gated abstentionRate estimate below.
    abstentionRate: {
      maximum: minimums.maxAbstentionRate,
      passed: abstentionRateValue !== null && abstentionRateValue <= minimums.maxAbstentionRate,
    },
    freezeManifest: { present: freezePresent, passed: freezePresent },
  };
  const reasons = [];
  if (!checks.utterancesReceived.passed) reasons.push("below_minimum_utterances");
  if (!checks.distinctBaseScriptsAnswered.passed) reasons.push("below_minimum_base_scripts");
  if (!checks.distinctSpeakersAnswered.passed) reasons.push("below_minimum_speakers");
  if (!checks.refWords.passed) reasons.push("below_minimum_ref_words");
  if (!checks.abstentionRate.passed) reasons.push("abstention_rate_above_maximum");
  if (!freezePresent) reasons.push("missing_freeze_manifest");
  const reported = reasons.length === 0;
  const conf = bootstrap.confidenceLevel;
  const tokenGate = minimums.minTokenOpportunities;

  const entityEstimate = gateTokenEstimate(wilsonInterval(raw.answered.entity.exact, raw.answered.entity.total, conf), reported, tokenGate);
  const entityPreservation = entityEstimate.reported
    ? {
        ...entityEstimate,
        exact: raw.answered.entity.exact,
        total: raw.answered.entity.total,
        breakdown: raw.answered.entity.breakdown,
        byType: raw.answered.entity.byType,
        abstainedOpportunities: raw.answered.opportunitiesAbstained.entities,
      }
    : { ...entityEstimate, abstainedOpportunities: raw.answered.opportunitiesAbstained.entities };

  const numberEstimate = gateTokenEstimate(wilsonInterval(raw.answered.numbers.correct, raw.answered.numbers.total, conf), reported, tokenGate);
  const decimalShiftEstimate = gateTokenEstimate(wilsonInterval(raw.answered.numbers.decimalShifts, raw.answered.numbers.total, conf), reported, tokenGate);
  const valueAndUnitEstimate = gateTokenEstimate(
    wilsonInterval(raw.answered.numbers.valueAndUnitCorrect, raw.answered.numbers.unitApplicableTotal, conf),
    reported,
    tokenGate,
  );
  const numberPreservation = numberEstimate.reported
    ? {
        ...numberEstimate,
        correct: raw.answered.numbers.correct,
        total: raw.answered.numbers.total,
        byCategory: raw.answered.numbers.byCategory,
        decimalShifts: raw.answered.numbers.decimalShifts,
        criticalShifts: raw.answered.numbers.criticalShifts,
        decimalShiftRate: decimalShiftEstimate,
        valueAndUnitCorrect: raw.answered.numbers.valueAndUnitCorrect,
        unitApplicableTotal: raw.answered.numbers.unitApplicableTotal,
        valueAndUnitRate: valueAndUnitEstimate,
        abstainedOpportunities: raw.answered.opportunitiesAbstained.numbers,
      }
    : { ...numberEstimate, abstainedOpportunities: raw.answered.opportunitiesAbstained.numbers };

  const negationTotal = raw.answered.negation.negated.total + raw.answered.negation.affirmed.total;
  const negationCorrect = raw.answered.negation.negated.correct + raw.answered.negation.affirmed.correct;
  const negation = {
    negated: negationEstimate(raw.answered.negation.negated, reported, conf, tokenGate),
    affirmed: negationEstimate(raw.answered.negation.affirmed, reported, conf, tokenGate),
    accuracy: gateTokenEstimate(wilsonInterval(negationCorrect, negationTotal, conf), reported, tokenGate),
    abstainedOpportunities: raw.answered.opportunitiesAbstained.negation,
  };

  const codeSwitchEstimate = gateTokenEstimate(
    wilsonInterval(raw.answered.codeSwitch.spansError, raw.answered.codeSwitch.spansTotal, conf),
    reported,
    tokenGate,
  );
  const codeSwitch = codeSwitchEstimate.reported
    ? { ...codeSwitchEstimate, spansTotal: raw.answered.codeSwitch.spansTotal, spansError: raw.answered.codeSwitch.spansError, errorRate: codeSwitchEstimate }
    : { ...codeSwitchEstimate, abstainedOpportunities: raw.answered.opportunitiesAbstained.codeSwitchSpans };

  const abstentionEstimate = reported
    ? gateEstimate(wilsonInterval(raw.answered.abstainedCount, received, conf), minimums.minUtterances)
    : silencedEstimate(received, minimums.minUtterances, "cell_gate_failed", conf);

  const silencedRate = {
    reported: false,
    status: "insufficient",
    reason: INSUFFICIENT,
    denominator: raw.answered.wer.refWords,
    minimumN: minimums.minRefWords,
  };
  return {
    languageTag: raw.languageTag,
    snrDb: raw.snrDb,
    snrCell: raw.snrCell,
    status: reported ? "reported" : "insufficient",
    reported,
    gate: { passed: reported, reasons, minimums, checks },
    coverage: {
      refScripts: raw.refScripts,
      received,
      answered: raw.answered.answeredCount,
      abstained: raw.answered.abstainedCount,
      abstentionsByReason: raw.answered.abstentionsByReason,
      distinctBaseScriptsAnswered: raw.answered.distinctBaseScripts,
      distinctSpeakersAnswered: raw.answered.distinctSpeakers,
      opportunitiesAbstained: raw.answered.opportunitiesAbstained,
    },
    wer: reported
      ? { ...raw.answered.wer, reported: true, clusterBootstrap: clusterBootstrapRate(raw.answered.werSamples, { resamples: bootstrap.resamples, seed: bootstrap.seed }) }
      : silencedRate,
    cer: reported
      ? {
          ...raw.answered.cer,
          reported: true,
          denominator: raw.answered.cer.refGraphemes,
          clusterBootstrap: clusterBootstrapRate(raw.answered.cerSamples, { resamples: bootstrap.resamples, seed: bootstrap.seed }),
        }
      : { ...silencedRate, denominator: raw.answered.cer.refGraphemes, minimumN: minimums.minRefWords },
    entityPreservation,
    numberPreservation,
    negation,
    codeSwitch,
    abstentionRate: abstentionEstimate,
  };
}

function negationEstimate(bucket, reported, conf, tokenGate) {
  const estimate = gateTokenEstimate(wilsonInterval(bucket.correct, bucket.total, conf), reported, tokenGate);
  const flipRate = gateTokenEstimate(wilsonInterval(bucket.flips, bucket.total, conf), reported, tokenGate);
  if (!estimate.reported) return { total: bucket.total, estimate, flipRate };
  return { total: bucket.total, correct: bucket.correct, flips: bucket.flips, estimate, flipRate };
}

/**
 * Build the gated WER report (JSON-ready; no per-item rows copied).
 * Options: {corpora, hypotheses, freezeManifest?, freezeDir?,
 *   corpusHashes?, corpusFiles?, hypothesisHashes?, minimums?,
 *   minimumN?, bootstrapResamples? = 10000, seed? = 20261212,
 *   confidenceLevel? = 0.95}.
 * `freezeDir` is verified with freeze.mjs `verifyFreeze` first; a supplied
 * freeze whose corpus hashes disagree throws (see assertCorpusMatchesFreeze).
 */
export function buildWerReport(options = {}) {
  const corporaByTag = normalizeCorpora(options.corpora);
  const hypothesesByTag = normalizeHypotheses(options.hypotheses, corporaByTag);
  const minimums = resolveMinimums(options);
  const bootstrap = {
    resamples: options.bootstrapResamples ?? 10000,
    seed: options.seed ?? 20261212,
    confidenceLevel: options.confidenceLevel ?? 0.95,
  };
  if (!Number.isInteger(bootstrap.resamples) || bootstrap.resamples < 0) {
    throw new Error(`wer-report: bootstrapResamples must be a non-negative integer, got ${bootstrap.resamples}`);
  }
  if (!Number.isFinite(bootstrap.confidenceLevel) || bootstrap.confidenceLevel <= 0 || bootstrap.confidenceLevel >= 1) {
    throw new Error(`wer-report: confidenceLevel must be in (0, 1), got ${bootstrap.confidenceLevel}`);
  }

  let freezeManifest = options.freezeManifest ?? null;
  if (options.freezeDir !== undefined) {
    const verification = verifyFreeze(options.freezeDir);
    if (!verification.valid) {
      throw new Error(`wer-report: freeze verification failed for ${options.freezeDir}: ${verification.errors.join("; ")}`);
    }
    freezeManifest = verification.manifest;
  }
  const scoredTags = [...corporaByTag.keys()].filter((tag) => (hypothesesByTag.get(tag) ?? []).length > 0);
  const verifiedCorpus = freezeManifest
    ? assertCorpusMatchesFreeze(freezeManifest, options.corpusHashes ?? {}, scoredTags, options.corpusFiles ?? {})
    : {};
  const freezePresent = Boolean(freezeManifest);

  const cells = [];
  for (const tag of [...corporaByTag.keys()].sort()) {
    const rows = hypothesesByTag.get(tag) ?? [];
    if (rows.length === 0) continue;
    const refDoc = corporaByTag.get(tag);
    const bySnr = new Map();
    for (const row of rows) {
      const { key, snrDb } = snrCellOf(row);
      if (!bySnr.has(key)) bySnr.set(key, { snrDb, rows: [] });
      bySnr.get(key).rows.push(row);
    }
    for (const snrKey of [...bySnr.keys()].sort((a, b) => snrSortRank(a) - snrSortRank(b) || (a < b ? -1 : a > b ? 1 : 0))) {
      const { snrDb, rows: cellRows } = bySnr.get(snrKey);
      const { aggregates } = scoreCell(refDoc, cellRows, bootstrap);
      cells.push(
        gateCell(
          {
            languageTag: tag,
            snrDb,
            snrCell: snrKey,
            received: cellRows.length,
            refScripts: refDoc.scripts.length,
            answered: aggregates,
          },
          minimums,
          freezePresent,
          bootstrap,
        ),
      );
    }
  }

  const tokenEstimates = cells.flatMap((cell) => [
    cell.entityPreservation,
    cell.numberPreservation,
    cell.negation.accuracy,
    cell.negation.negated.estimate,
    cell.negation.affirmed.estimate,
    cell.codeSwitch,
    cell.abstentionRate,
  ]);
  const corpusFiles = options.corpusFiles ?? {};
  const provenance = {
    freeze: freezePresent
      ? {
          present: true,
          schemaVersion: freezeManifest.schemaVersion ?? null,
          caseSetVersion: freezeManifest.caseSetVersion ?? null,
          packVersion: freezeManifest.packVersion ?? null,
          packVersionStatus: freezeManifest.packVersionStatus ?? null,
          commitSha: freezeManifest.commitSha ?? null,
          timestamp: freezeManifest.timestamp ?? freezeManifest.frozenAt ?? null,
          frozenAt: freezeManifest.frozenAt ?? freezeManifest.timestamp ?? null,
          caseSetSha256: freezeManifest.caseSetSha256 ?? freezeManifest.manifestDigest ?? null,
          manifestDigest: freezeManifest.manifestDigest ?? freezeManifest.caseSetSha256 ?? null,
          files: freezeManifest.files ?? [],
          exclusionsCount: freezeManifest.exclusionsCount ?? (freezeManifest.exclusions?.length ?? 0),
        }
      : { present: false, status: "missing_freeze_manifest" },
    scorer: {
      scorerVersion: SCORER_VERSION,
      normVersion: NORM_VERSION,
      reportSchemaVersion: WER_REPORT_SCHEMA_VERSION,
      hypothesisFormat: HYPOTHESIS_FORMAT,
    },
    corpora: Object.fromEntries(
      [...corporaByTag.entries()].map(([tag, refDoc]) => [
        tag,
        {
          languageTag: tag,
          file: verifiedCorpus[tag]?.path ?? corpusFiles[tag] ?? `scripts-${tag}.json`,
          sha256: verifiedCorpus[tag]?.sha256 ?? (options.corpusHashes ?? {})[tag] ?? null,
          scriptBankVersion: refDoc.scriptBankVersion ?? null,
          corpusStatus: refDoc.status ?? null,
          synthetic: refDoc.synthetic ?? null,
          refScripts: refDoc.scripts.length,
        },
      ]),
    ),
    hypotheses: Object.fromEntries(
      [...hypothesesByTag.entries()].map(([tag, rows]) => [
        tag,
        { rows: rows.length, sha256: (options.hypothesisHashes ?? {})[tag] ?? null },
      ]),
    ),
    gate: { minimums, rule: `publish-or-silence: a cell publishes WER/CER only when every minimum in gate.minimums is met and a verified freeze manifest is present; token rates additionally need >= ${minimums.minTokenOpportunities} opportunities. Gated estimates render as "${INSUFFICIENT}" with no rate, interval, or numerator.` },
    bootstrap: { resamples: bootstrap.resamples, seed: bootstrap.seed, confidenceLevel: bootstrap.confidenceLevel },
  };

  return {
    schemaVersion: WER_REPORT_SCHEMA_VERSION,
    status: "scaffold_pending_collection",
    synthetic: [...corporaByTag.values()].every((doc) => doc.synthetic === true) ? true : null,
    containsPHI: false,
    note: "Transcription metrics on the named synthetic script bank only, per languageTag x SNR cell. Never pooled across language/script/SNR/provider/device. Abstentions counted before WER and excluded from answered denominators. Corpus is pending native review: no WER here is a claim about patients, encounters, or any provider.",
    gate: provenance.gate,
    provenance,
    runProvenance: provenance,
    freeze: provenance.freeze,
    cells,
    summary: {
      cells: cells.length,
      reportedCells: cells.filter((cell) => cell.reported).length,
      silencedCells: cells.filter((cell) => !cell.reported).length,
      reportedEstimates: tokenEstimates.filter((estimate) => estimate.reported).length,
      suppressedEstimates: tokenEstimates.filter((estimate) => !estimate.reported).length,
    },
  };
}

const pct = (value) => `${(value * 100).toFixed(1)}%`;
const ciText = (estimate) => `[${pct(estimate.lower)}, ${pct(estimate.upper)}] Wilson ${Math.round(estimate.confidenceLevel * 100)}%`;

function rateCellText(estimate) {
  if (!estimate || !estimate.reported) return INSUFFICIENT;
  return `${pct(estimate.value)} ${ciText(estimate)}`;
}

function werCellText(rate) {
  if (!rate || !rate.reported) return INSUFFICIENT;
  const boot = rate.clusterBootstrap;
  if (boot && boot.status === "available") return `${pct(rate.microRate)} [${pct(boot.lower)}, ${pct(boot.upper)}] cluster bootstrap`;
  return pct(rate.microRate);
}

export function renderMarkdownWerReport(report) {
  const lines = [];
  lines.push("# E6 WER/CER report (synthetic acted scripts, frozen corpus)");
  lines.push("");
  lines.push(`- Status: \`${report.status}\``);
  lines.push(`- Synthetic: ${report.synthetic} · containsPHI: ${report.containsPHI}`);
  lines.push(`- Gate: ${report.gate.rule}`);
  lines.push("");
  const provenance = report.provenance ?? {};
  const scorer = provenance.scorer ?? {};
  lines.push("## Provenance");
  lines.push("");
  lines.push(`- Scorer: ${scorer.scorerVersion ?? "not_supplied"} · norm: ${scorer.normVersion ?? "not_supplied"} · report schema: ${scorer.reportSchemaVersion ?? report.schemaVersion}`);
  const freeze = provenance.freeze ?? {};
  if (freeze.present) {
    lines.push(`- Frozen case set: ${freeze.caseSetVersion} · pack=${freeze.packVersion ?? "not_present_in_pack"} · commit=${freeze.commitSha} · frozenAt=${freeze.frozenAt ?? freeze.timestamp} · caseSetSha256=${freeze.caseSetSha256}`);
    lines.push(`- Frozen exclusions: ${freeze.exclusionsCount}`);
  } else {
    lines.push(`- Frozen case set: none supplied (${freeze.status ?? "missing_freeze_manifest"}) — every cell is silenced`);
  }
  for (const [tag, corpus] of Object.entries(provenance.corpora ?? {})) {
    lines.push(`- Corpus ${tag}: file=${corpus.file} · sha256=${corpus.sha256 ?? "not_supplied"} · scriptBank=${corpus.scriptBankVersion ?? "not_supplied"} · refScripts=${corpus.refScripts}`);
  }
  for (const [tag, hyp] of Object.entries(provenance.hypotheses ?? {})) {
    lines.push(`- Hypotheses ${tag}: rows=${hyp.rows} · sha256=${hyp.sha256 ?? "not_supplied"}`);
  }
  lines.push("");
  lines.push("## Cells (per languageTag x SNR, never pooled)");
  lines.push("");
  lines.push("| languageTag | SNR (dB) | utterances | WER | CER | entity preservation | number preservation | negation accuracy | abstention |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  if ((report.cells ?? []).length === 0) lines.push("| - | - | - | no hypothesis cells | | | | | |");
  for (const cell of report.cells ?? []) {
    const snr = cell.snrDb === null ? cell.snrCell : `${cell.snrDb} dB`;
    lines.push(
      `| ${cell.languageTag} | ${snr} | ${cell.coverage.answered}/${cell.coverage.received} answered | ${werCellText(cell.wer)} | ${werCellText(cell.cer)} | ${rateCellText(cell.entityPreservation)} | ${rateCellText(cell.numberPreservation)} | ${rateCellText(cell.negation?.accuracy)} | ${rateCellText(cell.abstentionRate)} |`,
    );
  }
  lines.push("");
  lines.push("## Cell gate detail");
  lines.push("");
  for (const cell of report.cells ?? []) {
    if (cell.reported) {
      lines.push(`- ${cell.languageTag} SNR ${cell.snrDb ?? cell.snrCell}: reported (all powered-cell minima met)`);
    } else {
      lines.push(`- ${cell.languageTag} SNR ${cell.snrDb ?? cell.snrCell}: ${INSUFFICIENT} (gate: ${cell.gate.reasons.join(", ")})`);
    }
  }
  lines.push("");
  lines.push("Cells below any powered minimum, above the abstention ceiling, or without a verified freeze render as \"insufficient - not reported\": no rate, interval, S/D/I count, or token numerator is published for them. Status remains `scaffold_pending_collection`; nothing here is a clinical or provider claim.");
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderJsonWerReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}
export const renderJsonReport = renderJsonWerReport;
export const renderMarkdownReport = renderMarkdownWerReport;

function parseHypothesesText(text, label) {
  const rows = [];
  String(text).split(/\r?\n/).forEach((line, idx) => {
    if (line.trim() === "") return;
    try {
      rows.push(JSON.parse(line));
    } catch (error) {
      throw new Error(`${label} line ${idx + 1}: invalid JSON (${error.message})`);
    }
  });
  return rows;
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.code = "WER_USAGE";
  }
}

const USAGE =
  "usage: [--freeze-dir <dir> | --freeze-manifest <path>] [--corpus-dir <dir>] " +
  "(--hyp-en <f> | --hyp-hi <f> | --hyp-hi-latn <f> | --hyp-ta <f> | --hyp-ar <f> | --hyp <f>) " +
  "[--out <report.json>] [--markdown <report.md>] [--out-dir <dir>] " +
  "[--min-utterances N] [--min-base-scripts N] [--min-speakers N] [--min-ref-words N] " +
  "[--min-token-opportunities N | --minimum-n N] [--max-abstention-rate R] [--bootstrap N] [--seed N]";

const VALUE_FLAGS = new Set([
  "--freeze-dir", "--freeze-manifest", "--corpus-dir", "--out", "--markdown", "--out-dir",
  "--min-utterances", "--min-base-scripts", "--min-speakers", "--min-ref-words",
  "--min-token-opportunities", "--minimum-n", "--max-abstention-rate", "--bootstrap", "--seed", "--hyp",
]);

function parseCliArgs(argv) {
  const values = {};
  const hypByTaggedFlag = [];
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const isHypTag = flag.startsWith("--hyp-") && flag.length > "--hyp-".length;
    if (!VALUE_FLAGS.has(flag) && !isHypTag) throw new UsageError(`unknown argument ${flag}\n${USAGE}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`missing value for ${flag}\n${USAGE}`);
    i += 1;
    if (isHypTag) hypByTaggedFlag.push({ tag: flag.slice("--hyp-".length), path: value });
    else values[flag] = value;
  }
  const intFlag = (name) => {
    if (values[name] === undefined) return undefined;
    const parsed = Number(values[name]);
    if (!Number.isInteger(parsed) || parsed < 1) throw new UsageError(`${name} must be a positive integer\n${USAGE}`);
    return parsed;
  };
  const bootstrapRaw = values["--bootstrap"] === undefined ? undefined : Number(values["--bootstrap"]);
  if (bootstrapRaw !== undefined && (!Number.isInteger(bootstrapRaw) || bootstrapRaw < 0)) {
    throw new UsageError(`--bootstrap must be a non-negative integer\n${USAGE}`);
  }
  const seedRaw = values["--seed"] === undefined ? undefined : Number(values["--seed"]);
  if (seedRaw !== undefined && !Number.isInteger(seedRaw)) throw new UsageError(`--seed must be an integer\n${USAGE}`);
  const rateRaw = values["--max-abstention-rate"] === undefined ? undefined : Number(values["--max-abstention-rate"]);
  if (rateRaw !== undefined && (!Number.isFinite(rateRaw) || rateRaw < 0 || rateRaw > 1)) {
    throw new UsageError(`--max-abstention-rate must be in [0, 1]\n${USAGE}`);
  }
  if (hypByTaggedFlag.length === 0 && values["--hyp"] === undefined) {
    throw new UsageError(`at least one --hyp-<languageTag> (or --hyp) hypothesis file is required\n${USAGE}`);
  }
  if (values["--freeze-dir"] !== undefined && values["--freeze-manifest"] !== undefined) {
    throw new UsageError(`pass only one of --freeze-dir / --freeze-manifest\n${USAGE}`);
  }
  const minimums = {};
  const setMin = (flag, key) => {
    const parsed = intFlag(flag);
    if (parsed !== undefined) minimums[key] = parsed;
  };
  setMin("--min-utterances", "minUtterances");
  setMin("--min-base-scripts", "minBaseScripts");
  setMin("--min-speakers", "minSpeakers");
  setMin("--min-ref-words", "minRefWords");
  setMin("--min-token-opportunities", "minTokenOpportunities");
  if (intFlag("--minimum-n") !== undefined && minimums.minTokenOpportunities === undefined) {
    minimums.minTokenOpportunities = intFlag("--minimum-n");
  }
  if (rateRaw !== undefined) minimums.maxAbstentionRate = rateRaw;
  return {
    freezeDir: values["--freeze-dir"] ?? null,
    freezeManifestPath: values["--freeze-manifest"] ?? null,
    corpusDir: values["--corpus-dir"] ?? null,
    hypByTaggedFlag,
    hypGeneric: values["--hyp"] ?? null,
    out: values["--out"] ?? null,
    markdown: values["--markdown"] ?? null,
    outDir: values["--out-dir"] ?? null,
    minimums,
    bootstrap: bootstrapRaw,
    seed: seedRaw,
  };
}

function locateCorpusFile(tag, args, freezeManifest) {
  const basename = `scripts-${tag}.json`;
  const entry = (freezeManifest?.files ?? []).find((file) => file.path === basename || file.path.endsWith(`/${basename}`));
  const candidates = [];
  if (args.freezeDir) {
    if (entry) candidates.push(path.join(path.resolve(args.freezeDir), entry.path));
    candidates.push(path.join(path.resolve(args.freezeDir), basename));
    candidates.push(path.join(path.resolve(args.freezeDir), "wer-corpus", basename));
  }
  if (args.corpusDir) candidates.push(path.join(path.resolve(args.corpusDir), basename));
  const here = path.dirname(fileURLToPath(import.meta.url)); // evaluation/wer
  candidates.push(path.join(here, "..", "wer-corpus", basename));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`wer-report: corpus file "${basename}" (${tag}) not found (looked in: ${candidates.join(", ")})`);
}

/**
 * CLI entry (also wired in run.mjs). Reads the freeze + frozen corpora +
 * hypothesis files, builds the report, and only then writes outputs —
 * a freeze hash mismatch therefore fails loud with no partial report.
 */
export function runWerReportCli(argv) {
  const args = parseCliArgs(argv);

  let freezeManifest = null;
  if (args.freezeDir !== null) {
    const verification = verifyFreeze(path.resolve(args.freezeDir));
    if (!verification.valid) {
      throw new Error(`freeze verification failed for ${args.freezeDir}: ${verification.errors.join("; ")}`);
    }
    freezeManifest = verification.manifest;
  } else if (args.freezeManifestPath !== null) {
    freezeManifest = JSON.parse(readFileSync(path.resolve(args.freezeManifestPath), "utf8"));
  }

  const hypothesisHashes = {};
  const hypothesesByTag = new Map();
  const addRows = (tag, rows, hash) => {
    assertNotPooledTag(tag);
    if (!hypothesesByTag.has(tag)) hypothesesByTag.set(tag, []);
    hypothesesByTag.get(tag).push(...rows);
    if (hash !== undefined) {
      if (hypothesisHashes[tag] !== undefined && hypothesisHashes[tag] !== hash) {
        throw new Error(`wer-report: multiple hypothesis files for languageTag "${tag}"; pass one file per language`);
      }
      hypothesisHashes[tag] = hash;
    }
  };
  for (const { tag, path: hypPath } of args.hypByTaggedFlag) {
    const bytes = readFileSync(path.resolve(hypPath));
    addRows(tag, parseHypothesesText(bytes.toString("utf8"), `hypotheses ${hypPath}`), sha256Hex(bytes));
  }
  if (args.hypGeneric !== null) {
    const bytes = readFileSync(path.resolve(args.hypGeneric));
    const rows = parseHypothesesText(bytes.toString("utf8"), `hypotheses ${args.hypGeneric}`);
    const tags = new Set(rows.map((row) => row?.languageTag).filter(Boolean));
    if (tags.size === 0) {
      throw new Error(`--hyp ${args.hypGeneric}: rows carry no languageTag; cannot assign cells (use --hyp-<languageTag> or tag every row)`);
    }
    const hash = sha256Hex(bytes);
    for (const tag of tags) addRows(tag, rows.filter((row) => row?.languageTag === tag), hash);
  }

  const corpora = {};
  const corpusHashes = {};
  for (const tag of hypothesesByTag.keys()) {
    const corpusPath = locateCorpusFile(tag, args, freezeManifest);
    const bytes = readFileSync(corpusPath);
    corpusHashes[tag] = sha256Hex(bytes);
    corpora[tag] = JSON.parse(bytes.toString("utf8"));
  }

  const report = buildWerReport({
    corpora,
    hypotheses: Object.fromEntries(hypothesesByTag),
    freezeManifest,
    corpusHashes,
    hypothesisHashes,
    minimums: args.minimums,
    bootstrapResamples: args.bootstrap,
    seed: args.seed,
  });

  const writeTo = (target, contents) => {
    const resolved = path.resolve(target);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, contents);
    return resolved;
  };
  const jsonPath = args.out ?? (args.outDir === null ? null : path.join(args.outDir, "wer-report.json"));
  const mdPath = args.markdown ?? (args.outDir === null ? null : path.join(args.outDir, "wer-report.md"));
  const written = {};
  if (jsonPath !== null) written.out = writeTo(jsonPath, renderJsonWerReport(report));
  if (mdPath !== null) written.markdown = writeTo(mdPath, renderMarkdownWerReport(report));
  if (jsonPath === null && mdPath === null) {
    process.stdout.write(renderMarkdownWerReport(report));
  } else {
    process.stdout.write(`${JSON.stringify({ cells: report.summary.cells, reportedCells: report.summary.reportedCells, silencedCells: report.summary.silencedCells, ...written })}\n`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runWerReportCli(process.argv);
  } catch (error) {
    process.stderr.write(`wer-report: ${error.message}\n`);
    process.exit(error.code === "WER_USAGE" ? 2 : 1);
  }
}
