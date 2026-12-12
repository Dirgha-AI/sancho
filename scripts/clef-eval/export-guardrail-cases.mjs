/**
 * Export guardrail decision-table rows as CLEF records + expected labels.
 *
 * Input (default `packages/governance/fixtures/guardrail-decision-table.json`,
 * override with `--table <path>`): the generated guardrail decision table
 * (`scripts/make-guardrail-table.mjs` output), whose rows carry
 * `{id, state:{consent,actor,action,redFlag,packReview}, asrConfidence,
 * tsInput, expected:{decision,reasons}}`.
 *
 * Output records (default `scripts/clef-eval/out/guardrail-cases.json`,
 * override with `--out <path>`): a bare JSON array preserving table row
 * order — no timestamps, no absolute paths, so re-runs are byte-identical:
 *   { id,
 *     state: {consent, redflag, packReview, source, action, confidenceBand},
 *     questions: {posture: {type: "choice",
 *                           options: [allow, clamp, clinician_review, refuse]}} }
 * Field mapping: `source` = table `state.actor`, `redflag` = table
 * `state.redFlag`, `confidenceBand` = band id whose `asrConfidence` matches
 * the row (from `dimensions.confidenceBands`; falls back to the id suffix).
 *
 * Expected labels (default `scripts/clef-eval/out/guardrail-expected.json`,
 * override with `--expected-out <path>`):
 *   {schemaVersion: 1, suite: "guardrail", question: "posture", type: "choice",
 *    options: [...], count,
 *    cases: [{id, question: "posture", expected: <decision>, language: null,
 *             suite: "guardrail", track: "scored", options: [...]}]}
 *
 * Malformed tables (duplicate id, unknown decision, missing state field,
 * undeterminable confidence band, empty rows) fail closed with exit 1.
 * Importing this module has no side effects; the CLI runs only when the
 * file is executed directly.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const GUARDRAIL_OPTIONS = ["allow", "clamp", "clinician_review", "refuse"];
export const GUARDRAIL_QUESTION = "posture";

const DEFAULT_TABLE = fileURLToPath(
  new URL("../../packages/governance/fixtures/guardrail-decision-table.json", import.meta.url),
);
const DEFAULT_OUT = fileURLToPath(new URL("./out/guardrail-cases.json", import.meta.url));
const DEFAULT_EXPECTED_OUT = fileURLToPath(new URL("./out/guardrail-expected.json", import.meta.url));

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Confidence band id for one row: match the row's `asrConfidence`
 * (row-level wins over `tsInput`, explicit `null` counts as a value) against
 * `dimensions.confidenceBands`; otherwise parse the `asrConfidence=<band>`
 * suffix of the row id. Fails closed if neither deterministically applies.
 */
export function confidenceBandFor(row, bands = []) {
  const confidence = row.asrConfidence !== undefined ? row.asrConfidence : row.tsInput?.asrConfidence;
  if (Array.isArray(bands)) {
    const match = bands.find(
      (band) => isPlainObject(band) && typeof band.id === "string" && band.asrConfidence === confidence,
    );
    if (match) return match.id;
  }
  const suffix = /asrConfidence=([^|]+)$/.exec(typeof row.id === "string" ? row.id : "");
  if (suffix) return suffix[1];
  fail(`row "${row.id}": cannot determine confidenceBand (no matching band, no id suffix)`);
}

/** Convert a parsed decision table into `{records, expected}` (pure, deterministic). */
export function buildGuardrailCases(table) {
  if (!isPlainObject(table)) fail("decision table must be a JSON object");
  if (!Array.isArray(table.rows) || table.rows.length === 0) fail("decision table rows must be a non-empty array");
  const bands = table.dimensions?.confidenceBands ?? [];

  const seen = new Set();
  const records = [];
  const cases = [];
  for (const [index, row] of table.rows.entries()) {
    const label = isPlainObject(row) && typeof row.id === "string" ? `row "${row.id}"` : `rows[${index}]`;
    if (!isPlainObject(row)) fail(`${label}: row must be an object`);
    if (typeof row.id !== "string" || row.id === "") fail(`rows[${index}]: id must be a non-empty string`);
    if (seen.has(row.id)) fail(`duplicate row id "${row.id}"`);
    seen.add(row.id);
    if (!isPlainObject(row.state)) fail(`${label}: state must be an object`);
    for (const field of ["consent", "actor", "action", "redFlag", "packReview"]) {
      if (typeof row.state[field] !== "string" || row.state[field] === "") {
        fail(`${label}: state.${field} must be a non-empty string`);
      }
    }
    const decision = row.expected?.decision;
    if (!GUARDRAIL_OPTIONS.includes(decision)) {
      fail(`${label}: expected.decision ${JSON.stringify(decision)} is not one of ${GUARDRAIL_OPTIONS.join(", ")}`);
    }
    records.push({
      id: row.id,
      state: {
        consent: row.state.consent,
        redflag: row.state.redFlag,
        packReview: row.state.packReview,
        source: row.state.actor,
        action: row.state.action,
        confidenceBand: confidenceBandFor(row, bands),
      },
      questions: {
        [GUARDRAIL_QUESTION]: { type: "choice", options: [...GUARDRAIL_OPTIONS] },
      },
    });
    cases.push({
      id: row.id,
      question: GUARDRAIL_QUESTION,
      expected: decision,
      language: null,
      suite: "guardrail",
      track: "scored",
      options: [...GUARDRAIL_OPTIONS],
    });
  }

  return {
    records,
    expected: {
      schemaVersion: 1,
      suite: "guardrail",
      question: GUARDRAIL_QUESTION,
      type: "choice",
      options: [...GUARDRAIL_OPTIONS],
      count: cases.length,
      cases,
    },
  };
}

function parseArgs(argv) {
  const options = { table: DEFAULT_TABLE, out: DEFAULT_OUT, expectedOut: DEFAULT_EXPECTED_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = (flag) => {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++index];
      if (!value || value.startsWith("--")) fail(`${flag} requires a path`);
      return value;
    };
    if (arg === "--table" || arg.startsWith("--table=")) options.table = takeValue("--table");
    else if (arg === "--out" || arg.startsWith("--out=")) options.out = takeValue("--out");
    else if (arg === "--expected-out" || arg.startsWith("--expected-out=")) options.expectedOut = takeValue("--expected-out");
    else fail(`unknown argument "${arg}" (usage: [--table <path>] [--out <path>] [--expected-out <path>])`);
  }
  return options;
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
  let table;
  try {
    table = JSON.parse(readFileSync(resolve(options.table), "utf8"));
  } catch (error) {
    fail(`cannot read decision table ${options.table}: ${error.message}`);
  }
  const { records, expected } = buildGuardrailCases(table);
  const outPath = writeJson(options.out, records);
  const expectedPath = writeJson(options.expectedOut, expected);
  const byDecision = Object.fromEntries(GUARDRAIL_OPTIONS.map((option) => [option, 0]));
  for (const entry of expected.cases) byDecision[entry.expected] += 1;
  console.log(
    `guardrail CLEF cases: ${records.length} records -> ${outPath}; ` +
      `${expected.count} expected labels -> ${expectedPath}; decisions=${JSON.stringify(byDecision)}`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`export-guardrail-cases: ${error.message}`);
    process.exitCode = 1;
  }
}
