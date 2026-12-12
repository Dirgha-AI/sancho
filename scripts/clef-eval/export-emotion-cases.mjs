/**
 * Export emotion-corpus moments as CLEF records + expected labels.
 *
 * Inputs (read-only): `moments-{en,hi}.json` from the emotionwork corpus
 * (default dir `/tmp/opencode/sancho-emotionwork/evaluation/emotion-corpus`,
 * override with `--corpus-dir <dir>` or per-file `--en`/`--hi`). Each corpus
 * doc is `{languageTag, moments: [{id, languageTag, channel, emotion, domain,
 * scenario, callerText, deliveryNotes, ...}]}`.
 *
 * Output records (default `scripts/clef-eval/out/emotion-cases.json`,
 * override with `--out <path>`): a bare JSON array, en moments then hi
 * moments, file order preserved — no timestamps, byte-identical re-runs:
 *   { id,
 *     state: {language, channel, domain, scenario, text: <callerText>},
 *     questions: {emotion: {type: "choice",
 *                           options: [fear, sadness, anger, good_news, none]}} }
 * `deliveryNotes` (actor-only), the moment's true `emotion`, and pair ids are
 * deliberately stripped: they must never reach the model or leak the label.
 *
 * Expected labels (default `scripts/clef-eval/out/emotion-expected.json`,
 * override with `--expected-out <path>`):
 *   {schemaVersion: 1, suite: "emotion", question: "emotion", type: "choice",
 *    options: [...], count, cases: [{id, question: "emotion", expected,
 *    language, suite: "emotion", track, channel, options}]}
 * Channel policy (the corpus contract):
 * - `in_words`        -> scored, `expected` = stated emotion;
 * - `routine_control` -> scored, `expected` = "none" (calm trait check);
 * - `tone_only`       -> ABSTENTION track, `expected` = null. The true tone
 *   emotion is dropped entirely, so no scorer path can force a label from
 *   these cases; they only ever feed abstention/forced-label counts.
 *
 * Malformed inputs (duplicate id across languages, unknown channel,
 * in-words emotion `none`/unknown, routine emotion other than `none`,
 * languageTag mismatch, missing callerText) fail closed with exit 1.
 * Importing this module has no side effects; the CLI runs only when the
 * file is executed directly.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EMOTION_OPTIONS = ["fear", "sadness", "anger", "good_news", "none"];
export const EMOTION_QUESTION = "emotion";
const CHANNELS = new Set(["in_words", "tone_only", "routine_control"]);

const DEFAULT_CORPUS_DIR = "/tmp/opencode/sancho-emotionwork/evaluation/emotion-corpus";
const DEFAULT_OUT = fileURLToPath(new URL("./out/emotion-cases.json", import.meta.url));
const DEFAULT_EXPECTED_OUT = fileURLToPath(new URL("./out/emotion-expected.json", import.meta.url));

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Convert parsed corpus doc(s) (single doc or array, e.g. [en, hi]) into
 * `{records, expected}`. Pure and deterministic; see header for the
 * per-channel expected-label policy.
 */
export function buildEmotionCases(corpora) {
  const docs = Array.isArray(corpora) ? corpora : [corpora];
  if (docs.length === 0) fail("at least one emotion corpus document is required");

  const seen = new Set();
  const records = [];
  const cases = [];
  for (const [docIndex, doc] of docs.entries()) {
    if (!isPlainObject(doc)) fail(`corpora[${docIndex}]: corpus document must be an object`);
    const language = doc.languageTag;
    if (typeof language !== "string" || language === "") fail(`corpora[${docIndex}]: languageTag must be a non-empty string`);
    if (!Array.isArray(doc.moments) || doc.moments.length === 0) {
      fail(`corpora[${docIndex}] (${language}): moments must be a non-empty array`);
    }
    for (const [index, moment] of doc.moments.entries()) {
      const label =
        isPlainObject(moment) && typeof moment.id === "string" ? `moment "${moment.id}"` : `${language} moments[${index}]`;
      if (!isPlainObject(moment)) fail(`${label}: moment must be an object`);
      if (typeof moment.id !== "string" || moment.id === "") fail(`${label}: id must be a non-empty string`);
      if (seen.has(moment.id)) fail(`duplicate moment id "${moment.id}"`);
      seen.add(moment.id);
      if (moment.languageTag !== undefined && moment.languageTag !== language) {
        fail(`${label}: languageTag ${JSON.stringify(moment.languageTag)} does not match corpus languageTag "${language}"`);
      }
      if (!CHANNELS.has(moment.channel)) fail(`${label}: unknown channel ${JSON.stringify(moment.channel)}`);
      if (typeof moment.callerText !== "string" || moment.callerText === "") fail(`${label}: callerText must be a non-empty string`);
      if (typeof moment.domain !== "string" || moment.domain === "") fail(`${label}: domain must be a non-empty string`);
      if (typeof moment.scenario !== "string" || moment.scenario === "") fail(`${label}: scenario must be a non-empty string`);

      let expected;
      let track;
      if (moment.channel === "in_words") {
        if (!EMOTION_OPTIONS.includes(moment.emotion) || moment.emotion === "none") {
          fail(`${label}: in_words emotion ${JSON.stringify(moment.emotion)} must be one of ${EMOTION_OPTIONS.filter((o) => o !== "none").join(", ")}`);
        }
        expected = moment.emotion;
        track = "scored";
      } else if (moment.channel === "routine_control") {
        if (moment.emotion !== "none") fail(`${label}: routine_control emotion must be "none", got ${JSON.stringify(moment.emotion)}`);
        expected = "none";
        track = "scored";
      } else {
        // tone_only: abstention track. `moment.emotion` is intentionally
        // never copied into either output file.
        expected = null;
        track = "abstention";
      }

      records.push({
        id: moment.id,
        state: {
          language,
          channel: moment.channel,
          domain: moment.domain,
          scenario: moment.scenario,
          text: moment.callerText,
        },
        questions: {
          [EMOTION_QUESTION]: { type: "choice", options: [...EMOTION_OPTIONS] },
        },
      });
      cases.push({
        id: moment.id,
        question: EMOTION_QUESTION,
        expected,
        language,
        suite: "emotion",
        track,
        channel: moment.channel,
        options: [...EMOTION_OPTIONS],
      });
    }
  }

  return {
    records,
    expected: {
      schemaVersion: 1,
      suite: "emotion",
      question: EMOTION_QUESTION,
      type: "choice",
      options: [...EMOTION_OPTIONS],
      count: cases.length,
      cases,
    },
  };
}

function parseArgs(argv) {
  const options = {
    corpusDir: DEFAULT_CORPUS_DIR,
    en: null,
    hi: null,
    out: DEFAULT_OUT,
    expectedOut: DEFAULT_EXPECTED_OUT,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = (flag) => {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++index];
      if (!value || value.startsWith("--")) fail(`${flag} requires a path`);
      return value;
    };
    if (arg === "--corpus-dir" || arg.startsWith("--corpus-dir=")) options.corpusDir = takeValue("--corpus-dir");
    else if (arg === "--en" || arg.startsWith("--en=")) options.en = takeValue("--en");
    else if (arg === "--hi" || arg.startsWith("--hi=")) options.hi = takeValue("--hi");
    else if (arg === "--out" || arg.startsWith("--out=")) options.out = takeValue("--out");
    else if (arg === "--expected-out" || arg.startsWith("--expected-out=")) options.expectedOut = takeValue("--expected-out");
    else fail(`unknown argument "${arg}" (usage: [--corpus-dir <dir>] [--en <path>] [--hi <path>] [--out <path>] [--expected-out <path>])`);
  }
  options.en ??= join(options.corpusDir, "moments-en.json");
  options.hi ??= join(options.corpusDir, "moments-hi.json");
  return options;
}

function readCorpus(path, flagLabel) {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    fail(`cannot read emotion corpus ${flagLabel} ${path}: ${error.message}`);
  }
}

function writeJson(path, value) {
  const resolved = resolve(path);
  const parent = dirname(resolved);
  if (parent !== ".") mkdirSync(parent, { recursive: true });
  writeFileSync(resolved, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return resolved;
}

function main(argv) {
  const options = parseArgs(argv);
  const { records, expected } = buildEmotionCases([
    readCorpus(options.en, "--en"),
    readCorpus(options.hi, "--hi"),
  ]);
  const outPath = writeJson(options.out, records);
  const expectedPath = writeJson(options.expectedOut, expected);
  const byKey = {};
  for (const entry of expected.cases) {
    const key = `${entry.language}/${entry.channel}/${entry.track}`;
    byKey[key] = (byKey[key] ?? 0) + 1;
  }
  console.log(
    `emotion CLEF cases: ${records.length} records -> ${outPath}; ` +
      `${expected.count} expected labels -> ${expectedPath}; byLanguageChannel=${JSON.stringify(byKey)} ` +
      `(tone_only tracked as abstention with expected=null)`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`export-emotion-cases: ${error.message}`);
    process.exitCode = 1;
  }
}
