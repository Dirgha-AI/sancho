/**
 * Score CLEF model outputs against expected labels (exporter output format).
 *
 * Expected input: the `{cases: [...]}` object (or bare array) written by
 * `export-guardrail-cases.mjs` / `export-emotion-cases.mjs`. Each case:
 *   {id, question, expected: <label|null>, language, suite, track, options?}
 * `expected: null` marks the abstention track (emotion `tone_only`): those
 * cases NEVER enter accuracy or ECE and no label is ever forced from them —
 * they are counted only as abstained (`maxprob < threshold`) or
 * forced-label (`maxprob >= threshold`) in the abstention-track tallies.
 * A case whose `expected`/`track` disagree (null+scored, label+abstention)
 * is malformed and fails closed.
 *
 * Predictions input: JSONL, one `{id, probabilities}` per line. Probabilities
 * are either flat (`{label: p}` for the case's question) or nested per
 * question (`{<question>: {label: p}}`) — the nested form is what a real
 * CLEF-2 adapter should emit. Malformed lines fail closed (exit 1):
 * invalid JSON, missing/duplicate id, empty or non-object probabilities,
 * non-finite / out-of-[0,1] values, sums deviating from 1 by more than the
 * tolerance, a scored case whose label is absent, extra labels outside the
 * case options, predictions with no matching expected case, and expected
 * cases with no prediction. Nothing is silently dropped or pooled.
 *
 * Metrics are reported PER CELL ONLY — cell = (suite, language, question),
 * e.g. `guardrail:posture`, `emotion:en:emotion`, `emotion:hi:emotion`,
 * `claim:stance`, `claim:grade` (claim records carry two questions under one
 * id; expected entries are per (id, question) and predictions nested).
 * There is deliberately NO pooled headline accuracy anywhere in the report
 * or the terminal output: pooling across languages/questions would hide
 * exactly the cells that matter. Per cell:
 * - scored track: n, answered/abstained (abstain iff maxprob < threshold,
 *   strict), correct, `accuracy` = correct/n (abstentions count as not
 *   correct here), `accuracyOnAnswered` = correct/answered (null when
 *   nothing was answered), coverage, abstentionRate;
 * - calibration: ECE over answered scored cases only, equal-width bins
 *   (`--bins`, default 10); `ece` is null when nothing was answered (never
 *   a vacuous 0);
 * - abstention track: n, abstained, forcedLabel, their rates.
 * Predicted label = argmax probability; ties break by ascending label so
 * results are independent of JSON key order.
 *
 * CLI: `--expected <file> --predictions <file.jsonl> [--threshold 0.5]
 * [--bins 10] [--json-out <file>]`. Malformed input exits 1.
 * Importing this module has no side effects.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_THRESHOLD = 0.5;
export const DEFAULT_BINS = 10;
export const PROBABILITY_SUM_TOLERANCE = 1e-3;

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateOptionsList(value, label) {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== "string" || v === "")) {
    fail(`${label}: options must be a non-empty array of non-empty strings`);
  }
  if (new Set(value).size !== value.length) fail(`${label}: options contain duplicates`);
  return [...value];
}

/**
 * Normalize expected labels (bare array or `{cases, options?, question?}`)
 * into `{cases, optionsByQuestion}`. Throws on duplicates, missing fields,
 * expected/track disagreement, or an expected label outside its options.
 */
export function normalizeExpected(input) {
  const fileOptions = isPlainObject(input) && input.options !== undefined ? validateOptionsList(input.options, "expected.options") : null;
  const fileQuestion =
    isPlainObject(input) && typeof input.question === "string" && input.question !== "" ? input.question : null;
  const rawCases = Array.isArray(input) ? input : isPlainObject(input) ? input.cases : undefined;
  if (!Array.isArray(rawCases) || rawCases.length === 0) fail("expected labels: cases must be a non-empty array");

  const optionsByQuestion = new Map();
  if (fileQuestion && fileOptions) optionsByQuestion.set(fileQuestion, fileOptions);
  const seen = new Set();
  const cases = rawCases.map((entry, index) => {
    const label = isPlainObject(entry) && typeof entry.id === "string" ? `expected case "${entry.id}"` : `expected cases[${index}]`;
    if (!isPlainObject(entry)) fail(`${label}: case must be an object`);
    if (typeof entry.id !== "string" || entry.id === "") fail(`${label}: id must be a non-empty string`);
    const question = entry.question ?? fileQuestion;
    if (typeof question !== "string" || question === "") fail(`${label}: question must be a non-empty string`);
    // One record id may carry several questions (claim stance+grade); the
    // duplicate unit is (id, question), not id alone.
    const caseKey = `${entry.id}::${question}`;
    if (seen.has(caseKey)) fail(`duplicate expected id "${entry.id}" question "${question}"`);
    seen.add(caseKey);
    if (entry.expected !== null && typeof entry.expected !== "string") fail(`${label}: expected must be a string label or null`);
    const track = entry.track ?? (entry.expected === null ? "abstention" : "scored");
    if (track !== "scored" && track !== "abstention") fail(`${label}: unknown track ${JSON.stringify(entry.track)}`);
    if ((entry.expected === null) !== (track === "abstention")) {
      fail(`${label}: expected/track disagree (expected=${JSON.stringify(entry.expected)}, track="${track}"); abstention-track cases must carry expected=null`);
    }
    const entryOptions = entry.options !== undefined ? validateOptionsList(entry.options, `${label} options`) : null;
    if (entryOptions && !optionsByQuestion.has(question)) optionsByQuestion.set(question, entryOptions);
    const suite = typeof entry.suite === "string" && entry.suite !== "" ? entry.suite : null;
    const language = typeof entry.language === "string" && entry.language !== "" ? entry.language : null;
    return { id: entry.id, question, expected: entry.expected, suite, language, track, options: entryOptions };
  });

  for (const entry of cases) {
    const options = entry.options ?? optionsByQuestion.get(entry.question) ?? null;
    if (options && entry.expected !== null && !options.includes(entry.expected)) {
      fail(`expected case "${entry.id}": expected ${JSON.stringify(entry.expected)} is not among options ${options.join(", ")}`);
    }
    entry.options = options;
  }
  return { cases, optionsByQuestion };
}

function validateProbabilityMap(probabilities, label) {
  if (!isPlainObject(probabilities) || Object.keys(probabilities).length === 0) {
    fail(`${label}: probabilities must be a non-empty object`);
  }
  let sum = 0;
  for (const [key, value] of Object.entries(probabilities)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      fail(`${label}: probability for "${key}" must be a finite number in [0, 1], got ${JSON.stringify(value)}`);
    }
    sum += value;
  }
  if (Math.abs(sum - 1) > PROBABILITY_SUM_TOLERANCE) {
    fail(`${label}: probabilities sum to ${sum}, must sum to 1 within ${PROBABILITY_SUM_TOLERANCE}`);
  }
  return probabilities;
}

function validatePredictionEntry(entry, label) {
  if (!isPlainObject(entry)) fail(`${label}: prediction must be an object`);
  if (typeof entry.id !== "string" || entry.id === "") fail(`${label}: id must be a non-empty string`);
  if (!isPlainObject(entry.probabilities) || Object.keys(entry.probabilities).length === 0) {
    fail(`prediction "${entry.id}": probabilities must be a non-empty object`);
  }
  return entry;
}

/** Parse JSONL predictions into a Map id -> entry. Throws on malformed/duplicate lines. */
export function parsePredictionsJsonl(text) {
  if (typeof text !== "string") fail("predictions JSONL must be a string");
  const byId = new Map();
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      fail(`predictions line ${index + 1}: invalid JSON: ${error.message}`);
    }
    validatePredictionEntry(parsed, `predictions line ${index + 1}`);
    if (byId.has(parsed.id)) fail(`duplicate prediction id "${parsed.id}"`);
    byId.set(parsed.id, parsed);
  });
  if (byId.size === 0) fail("predictions JSONL contains no predictions");
  return byId;
}

function toPredictionMap(predictions) {
  if (predictions instanceof Map) {
    for (const entry of predictions.values()) validatePredictionEntry(entry, `prediction "${entry?.id}"`);
    return predictions;
  }
  if (typeof predictions === "string") return parsePredictionsJsonl(predictions);
  if (Array.isArray(predictions)) {
    const byId = new Map();
    for (const entry of predictions) {
      validatePredictionEntry(entry, "prediction");
      if (byId.has(entry.id)) fail(`duplicate prediction id "${entry.id}"`);
      byId.set(entry.id, entry);
    }
    if (byId.size === 0) fail("predictions array is empty");
    return byId;
  }
  fail("predictions must be a JSONL string, an array, or a Map of id -> prediction");
}

/** Flat probabilities for one question, unwrapping a nested `{question: {...}}` form when present. */
export function probabilitiesFor(entry, question) {
  const probabilities = entry.probabilities;
  const nested = probabilities[question];
  if (isPlainObject(nested)) return validateProbabilityMap(nested, `prediction "${entry.id}" question "${question}"`);
  if (Object.values(probabilities).some((value) => isPlainObject(value))) {
    fail(`prediction "${entry.id}": nested probabilities carry no "${question}" question`);
  }
  return validateProbabilityMap(probabilities, `prediction "${entry.id}"`);
}

/** Argmax with deterministic tie-break: higher probability, then ascending label. */
export function argmaxLabel(probabilities) {
  const entries = Object.entries(probabilities).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return { label: entries[0][0], probability: entries[0][1] };
}

function cellKeyOf(entry) {
  return [entry.suite, entry.language, entry.question].filter(Boolean).join(":");
}

function newCellAccumulator(bins) {
  return {
    scoredN: 0,
    answered: 0,
    correct: 0,
    correctAnswered: 0,
    abstentionN: 0,
    abstentionAbstained: 0,
    abstentionForced: 0,
    binCounts: Array.from({ length: bins }, () => 0),
    binConfSums: Array.from({ length: bins }, () => 0),
    binCorrect: Array.from({ length: bins }, () => 0),
  };
}

function rate(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function finalizeCell(acc, meta, bins) {
  const binReports = acc.binCounts.map((count, index) => ({
    index,
    lower: index / bins,
    upper: (index + 1) / bins,
    count,
    meanConfidence: count === 0 ? null : acc.binConfSums[index] / count,
    accuracy: count === 0 ? null : acc.binCorrect[index] / count,
  }));
  let ece = null;
  if (acc.answered > 0) {
    ece = 0;
    for (let index = 0; index < bins; index += 1) {
      if (acc.binCounts[index] === 0) continue;
      const meanConfidence = acc.binConfSums[index] / acc.binCounts[index];
      const accuracy = acc.binCorrect[index] / acc.binCounts[index];
      ece += (acc.binCounts[index] / acc.answered) * Math.abs(accuracy - meanConfidence);
    }
  }
  return {
    suite: meta.suite,
    language: meta.language,
    question: meta.question,
    scored: {
      n: acc.scoredN,
      answered: acc.answered,
      abstained: acc.scoredN - acc.answered,
      correct: acc.correct,
      accuracy: rate(acc.correct, acc.scoredN),
      accuracyOnAnswered: rate(acc.correctAnswered, acc.answered),
      coverage: rate(acc.answered, acc.scoredN),
      abstentionRate: rate(acc.scoredN - acc.answered, acc.scoredN),
    },
    ece,
    bins: binReports,
    abstentionTrack: {
      n: acc.abstentionN,
      abstained: acc.abstentionAbstained,
      forcedLabel: acc.abstentionForced,
      abstentionRate: rate(acc.abstentionAbstained, acc.abstentionN),
      forcedLabelRate: rate(acc.abstentionForced, acc.abstentionN),
    },
  };
}

/**
 * Score predictions (JSONL string | array | Map) against expected labels
 * (bare array | `{cases}` object). Returns the per-cell report — never a
 * pooled headline. Throws on any malformed/missing/duplicate input.
 */
export function scorePredictions(expectedInput, predictionsInput, options = {}) {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const bins = options.bins ?? DEFAULT_BINS;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    fail(`threshold must be a number in [0, 1], got ${JSON.stringify(threshold)}`);
  }
  if (!Number.isInteger(bins) || bins < 1) fail(`bins must be a positive integer, got ${JSON.stringify(bins)}`);

  const { cases } = normalizeExpected(expectedInput);
  const predictions = toPredictionMap(predictionsInput);

  const missing = cases.filter((entry) => !predictions.has(entry.id)).map((entry) => entry.id);
  if (missing.length > 0) fail(`missing prediction for ${missing.length} expected case(s), first: ${missing.slice(0, 5).join(", ")}`);
  const expectedIds = new Set(cases.map((entry) => entry.id));
  const extra = [...predictions.keys()].filter((id) => !expectedIds.has(id));
  if (extra.length > 0) fail(`prediction(s) with no expected case (${extra.length}), first: ${extra.slice(0, 5).join(", ")}`);

  const accumulators = new Map();
  for (const entry of cases) {
    const key = cellKeyOf(entry);
    if (!accumulators.has(key)) {
      accumulators.set(key, {
        acc: newCellAccumulator(bins),
        meta: { suite: entry.suite, language: entry.language, question: entry.question },
      });
    }
    const { acc } = accumulators.get(key);
    const prediction = predictions.get(entry.id);
    const probabilities = probabilitiesFor(prediction, entry.question);
    if (entry.options) {
      const allowed = new Set(entry.options);
      for (const label of Object.keys(probabilities)) {
        if (!allowed.has(label)) fail(`prediction "${entry.id}": label "${label}" is not among options ${entry.options.join(", ")}`);
      }
    }
    if (entry.expected !== null && !(entry.expected in probabilities)) {
      fail(`prediction "${entry.id}": probabilities are missing expected label "${entry.expected}"`);
    }
    const { label: predicted, probability: maxprob } = argmaxLabel(probabilities);
    const answered = !(maxprob < threshold);

    if (entry.expected === null) {
      // Abstention track: counted here only. Never accuracy, never ECE,
      // never a forced correct/wrong label.
      acc.abstentionN += 1;
      if (answered) acc.abstentionForced += 1;
      else acc.abstentionAbstained += 1;
      continue;
    }
    acc.scoredN += 1;
    const correct = predicted === entry.expected;
    if (correct) acc.correct += 1;
    if (answered) {
      acc.answered += 1;
      if (correct) acc.correctAnswered += 1;
      const binIndex = Math.min(bins - 1, Math.floor(maxprob * bins));
      acc.binCounts[binIndex] += 1;
      acc.binConfSums[binIndex] += maxprob;
      if (correct) acc.binCorrect[binIndex] += 1;
    }
  }

  const cells = {};
  for (const key of [...accumulators.keys()].sort()) {
    const { acc, meta } = accumulators.get(key);
    cells[key] = finalizeCell(acc, meta, bins);
  }
  return {
    schemaVersion: 1,
    threshold,
    bins,
    probabilitySumTolerance: PROBABILITY_SUM_TOLERANCE,
    note: "Per-cell metrics only (suite:language:question); no pooled headline by design.",
    cells,
  };
}

function formatNumber(value) {
  return value === null ? "null" : value.toFixed(4);
}

export function formatReport(report) {
  const lines = [
    `CLEF eval score (threshold=${report.threshold}, bins=${report.bins}) — per-cell only, no pooled headline`,
  ];
  for (const [key, cell] of Object.entries(report.cells)) {
    lines.push(`== ${key}`);
    lines.push(
      `   scored n=${cell.scored.n} answered=${cell.scored.answered} correct=${cell.scored.correct} ` +
        `accuracy=${formatNumber(cell.scored.accuracy)} accuracyOnAnswered=${formatNumber(cell.scored.accuracyOnAnswered)} ` +
        `coverage=${formatNumber(cell.scored.coverage)} abstentionRate=${formatNumber(cell.scored.abstentionRate)} ECE=${formatNumber(cell.ece)}`,
    );
    lines.push(
      `   abstention-track n=${cell.abstentionTrack.n} abstained=${cell.abstentionTrack.abstained} ` +
        `forcedLabel=${cell.abstentionTrack.forcedLabel} forcedLabelRate=${formatNumber(cell.abstentionTrack.forcedLabelRate)}`,
    );
  }
  return lines.join("\n");
}

function parseArgs(argv) {
  const options = { expected: null, predictions: null, threshold: DEFAULT_THRESHOLD, bins: DEFAULT_BINS, jsonOut: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = (flag) => {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++index];
      if (!value || value.startsWith("--")) fail(`${flag} requires a value`);
      return value;
    };
    if (arg === "--expected" || arg.startsWith("--expected=")) options.expected = takeValue("--expected");
    else if (arg === "--predictions" || arg.startsWith("--predictions=")) options.predictions = takeValue("--predictions");
    else if (arg === "--threshold" || arg.startsWith("--threshold=")) options.threshold = Number(takeValue("--threshold"));
    else if (arg === "--bins" || arg.startsWith("--bins=")) options.bins = Number(takeValue("--bins"));
    else if (arg === "--json-out" || arg.startsWith("--json-out=")) options.jsonOut = takeValue("--json-out");
    else fail(`unknown argument "${arg}" (usage: --expected <file> --predictions <file.jsonl> [--threshold 0.5] [--bins 10] [--json-out <file>])`);
  }
  if (!options.expected) fail("--expected <file> is required");
  if (!options.predictions) fail("--predictions <file.jsonl> is required");
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  let expectedInput;
  try {
    expectedInput = JSON.parse(readFileSync(resolve(options.expected), "utf8"));
  } catch (error) {
    fail(`cannot read expected labels ${options.expected}: ${error.message}`);
  }
  let predictionsText;
  try {
    predictionsText = readFileSync(resolve(options.predictions), "utf8");
  } catch (error) {
    fail(`cannot read predictions ${options.predictions}: ${error.message}`);
  }
  const report = scorePredictions(expectedInput, predictionsText, { threshold: options.threshold, bins: options.bins });
  console.log(formatReport(report));
  if (options.jsonOut) {
    const resolved = resolve(options.jsonOut);
    const parent = dirname(resolved);
    if (parent !== ".") mkdirSync(parent, { recursive: true });
    writeFileSync(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`wrote per-cell report -> ${resolved}`);
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`score: ${error.message}`);
    process.exitCode = 1;
  }
}
