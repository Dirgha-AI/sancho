/**
 * Export synthetic claim/evidence fixtures as CLEF records + expected labels.
 *
 * Input (default: the context-desk synthetic evidence map at
 * `/tmp/opencode/sancho-context-desk/fixtures/responses/evidence-map.example.json`,
 * override with `--evidence-map <path>`): an evidence-map object whose
 * `evidence_items[]` carry `{evidence_id, explanation_id, stance, quote,
 * claim_supported, study_type}` and whose `explanations[]` carry
 * `{explanation_id, evidence_quality}` (schema enum A|B|C|D|insufficient,
 * see context-desk `schemas.py`).
 *
 * Output records: {id, state:{claim, evidenceText, sourceTier},
 *   questions:{stance:{type:"choice",options:[supports,contradicts,unclear]},
 *              grade:{type:"choice",options:[A,B,C,D,U]}}}
 *   claim = item.claim_supported, evidenceText = item.quote,
 *   sourceTier = item.study_type verbatim (fixture enum; no re-grading invented).
 *
 * Expected labels (one per question per item, suite "claim", language null):
 *   stance <- item.stance (fixture ground truth, direct)
 *   grade  <- the item's explanation evidence_quality, mapped
 *             A->A B->B C->C D->D insufficient->U. NOTE: in the fixture the
 *             grade lives at explanation level; each item inherits its
 *             explanation's grade. This inheritance is a derivation, flagged
 *             here and in the deliverable, not per-item fixture ground truth.
 *
 * Rows without ground truth are SKIPPED and counted with reasons (never
 * silently dropped): missing claim/evidence/id, unknown stance, no mappable
 * grade, unknown study_type, PHI-refused content. `model_synthesis_claims`
 * (claims with no citation) are counted as skips ("no ground truth").
 * With `--corpus <records.jsonl>`, corpus rows (which carry no stance/grade
 * ground truth) are likewise counted as skips for reconciliation.
 *
 * PHI guard (mirrors run-eval.mjs `assertSafeState`): the whole input is
 * deep-scanned for person/record-identifying keys (dossier_id, demographics,
 * display_name, contact, patient/person ids, ...) and fails closed if found
 * — the dossier fixture must never be ingested. Only synthetic fixture ids
 * (evidence_id, paper_id SYN-PAPER-*, record_id rec-*) are tolerated, and
 * they never enter the exported state. Exported records are asserted against
 * a state allowlist; claim/evidence values containing "@", long digit runs,
 * or dossier doc tokens (DOC-*, COMPOSITE) are refused per row.
 *
 * Deterministic: fixture order preserved, no timestamps. Structural input
 * problems (non-object, missing evidence_items, duplicate evidence_id,
 * identifying keys) fail closed with exit 1; per-row ground-truth/PHI
 * problems skip + count. Importing has no side effects.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CLAIM_STANCE_OPTIONS = ["supports", "contradicts", "unclear"];
export const CLAIM_GRADE_OPTIONS = ["A", "B", "C", "D", "U"];
const STUDY_TYPES = ["rct", "cohort", "case_control", "cross_sectional", "meta_analysis", "review", "mechanistic", "case_report", "other"];
const GRADE_MAP = { A: "A", B: "B", C: "C", D: "D", insufficient: "U" };
const STATE_ALLOWLIST = ["claim", "evidenceText", "sourceTier"];
const IDENTIFYING_KEYS = new Set([
  "dossier_id", "demographics", "display_name", "contact", "patient_id", "person_id",
  "full_name", "date_of_birth", "dob", "address", "phone", "phone_number", "email", "mrn", "nhs_number",
]);

const DEFAULT_EVIDENCE_MAP = "/tmp/opencode/sancho-context-desk/fixtures/responses/evidence-map.example.json";
const DEFAULT_OUT = fileURLToPath(new URL("./out/claim-cases.json", import.meta.url));
const DEFAULT_EXPECTED_OUT = fileURLToPath(new URL("./out/claim-expected.json", import.meta.url));

function fail(message) {
  throw new Error(message);
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-scan for identifying keys; any hit means this is not an evidence map — fail closed. */
export function assertNoIdentifyingKeys(node, label = "input") {
  if (Array.isArray(node)) {
    node.forEach((v, i) => assertNoIdentifyingKeys(v, `${label}[${i}]`));
  } else if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (IDENTIFYING_KEYS.has(k)) fail(`${label}: identifying key "${k}" present; refusing to ingest non-evidence-map fixture`);
      assertNoIdentifyingKeys(v, `${label}.${k}`);
    }
  }
}

function phiViolation(value) {
  if (value.includes("@")) return "contains '@'";
  if (/\d{7,}/.test(value)) return "contains a long digit run (possible identifier)";
  if (/DOC-[A-Z]/.test(value) || value.includes("COMPOSITE")) return "contains a dossier document token";
  return null;
}

/** PHI/shape guard for one exported claim record (state allowlist, as in run-eval.mjs). */
export function assertSafeClaimRecord(record) {
  if (!isPlainObject(record)) fail("record must be an object");
  assertNoIdentifyingKeys(record, `record "${record.id}"`);
  if ("expected" in record || "label" in record) fail(`record "${record.id}": label field present; refusing`);
  if (!isPlainObject(record.state)) fail(`record "${record.id}": state must be an object`);
  for (const k of Object.keys(record.state)) {
    if (!STATE_ALLOWLIST.includes(k)) fail(`record "${record.id}": state key "${k}" not on allowlist`);
  }
  for (const field of STATE_ALLOWLIST) {
    const v = record.state[field];
    if (typeof v !== "string" || v === "") fail(`record "${record.id}": state.${field} must be a non-empty string`);
  }
  if (record.state.claim.length > 500) fail(`record "${record.id}": state.claim too long`);
  if (record.state.evidenceText.length > 300) fail(`record "${record.id}": state.evidenceText exceeds 300 chars`);
  for (const field of ["claim", "evidenceText"]) {
    const why = phiViolation(record.state[field]);
    if (why) fail(`record "${record.id}": state.${field} ${why}`);
  }
  if (!STUDY_TYPES.includes(record.state.sourceTier)) fail(`record "${record.id}": unknown sourceTier "${record.state.sourceTier}"`);
}

/**
 * Convert a parsed evidence map into `{records, expected, summary}` (pure, deterministic).
 * `summary.skipCounts` maps reason -> count; `summary.skips` lists {ref, reason} in fixture order.
 */
export function buildClaimCases(evidenceMap, opts = {}) {
  if (!isPlainObject(evidenceMap)) fail("evidence map must be a JSON object");
  assertNoIdentifyingKeys(evidenceMap);
  if (!Array.isArray(evidenceMap.evidence_items) || evidenceMap.evidence_items.length === 0) {
    fail("evidence map: evidence_items must be a non-empty array");
  }
  const explanations = new Map();
  for (const e of Array.isArray(evidenceMap.explanations) ? evidenceMap.explanations : []) {
    if (isPlainObject(e) && typeof e.explanation_id === "string") explanations.set(e.explanation_id, e);
  }

  const records = [];
  const cases = [];
  const skips = [];
  const seen = new Set();
  const skip = (ref, reason) => skips.push({ ref, reason });

  for (const [index, item] of evidenceMap.evidence_items.entries()) {
    const ref = isPlainObject(item) && typeof item.evidence_id === "string" ? item.evidence_id : `evidence_items[${index}]`;
    if (!isPlainObject(item)) { skip(ref, "malformed-row"); continue; }
    if (typeof item.evidence_id !== "string" || item.evidence_id === "") { skip(ref, "missing-evidence-id"); continue; }
    if (seen.has(item.evidence_id)) fail(`duplicate evidence_id "${item.evidence_id}"`);
    seen.add(item.evidence_id);
    if (typeof item.claim_supported !== "string" || item.claim_supported === "") { skip(ref, "missing-claim"); continue; }
    if (typeof item.quote !== "string" || item.quote === "") { skip(ref, "missing-evidence-text"); continue; }
    if (!CLAIM_STANCE_OPTIONS.includes(item.stance)) { skip(ref, "unknown-stance"); continue; }
    const explanation = explanations.get(item.explanation_id);
    const grade = explanation ? GRADE_MAP[explanation.evidence_quality] : undefined;
    if (!grade) { skip(ref, "no-grade-ground-truth"); continue; }
    if (!STUDY_TYPES.includes(item.study_type)) { skip(ref, "unknown-source-tier"); continue; }
    if (phiViolation(item.claim_supported) || phiViolation(item.quote)) { skip(ref, "phi-refused"); continue; }

    const record = {
      id: item.evidence_id,
      state: {
        claim: item.claim_supported,
        evidenceText: item.quote,
        sourceTier: item.study_type,
      },
      questions: {
        stance: { type: "choice", options: [...CLAIM_STANCE_OPTIONS] },
        grade: { type: "choice", options: [...CLAIM_GRADE_OPTIONS] },
      },
    };
    assertSafeClaimRecord(record);
    records.push(record);
    cases.push(
      { id: item.evidence_id, question: "stance", expected: item.stance, language: null, suite: "claim", track: "scored", options: [...CLAIM_STANCE_OPTIONS] },
      { id: item.evidence_id, question: "grade", expected: grade, language: null, suite: "claim", track: "scored", options: [...CLAIM_GRADE_OPTIONS] },
    );
  }

  // Synthesis claims carry no citation/stance/grade ground truth: count, never export.
  const synthesis = Array.isArray(evidenceMap.model_synthesis_claims) ? evidenceMap.model_synthesis_claims : [];
  synthesis.forEach((c, i) => skip(isPlainObject(c) && typeof c.claim === "string" ? c.claim.slice(0, 60) : `model_synthesis_claims[${i}]`, "synthesis-claim-no-ground-truth"));

  const corpusSkipped = Number.isInteger(opts.corpusRecords) && opts.corpusRecords > 0 ? opts.corpusRecords : 0;
  if (corpusSkipped > 0) skip(`corpus(${corpusSkipped} records)`, "corpus-record-no-ground-truth");

  const skipCounts = {};
  for (const s of skips) skipCounts[s.reason] = (skipCounts[s.reason] ?? 0) + 1;
  const byStance = Object.fromEntries(CLAIM_STANCE_OPTIONS.map((o) => [o, 0]));
  const byGrade = Object.fromEntries(CLAIM_GRADE_OPTIONS.map((o) => [o, 0]));
  for (const c of cases) {
    if (c.question === "stance") byStance[c.expected] += 1;
    else byGrade[c.expected] += 1;
  }

  return {
    records,
    expected: { schemaVersion: 1, suite: "claim", count: cases.length, cases },
    summary: {
      evidenceItems: evidenceMap.evidence_items.length,
      exportedRecords: records.length,
      expectedLabels: cases.length,
      byStance,
      byGrade,
      skips,
      skipCounts,
      corpusSkipped,
    },
  };
}

function parseArgs(argv) {
  const options = { evidenceMap: DEFAULT_EVIDENCE_MAP, corpus: "", out: DEFAULT_OUT, expectedOut: DEFAULT_EXPECTED_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const val = (flag) => { const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i]; if (!v || v.startsWith("--")) fail(`${flag} requires a path`); return v; };
    if (arg === "--evidence-map" || arg.startsWith("--evidence-map=")) options.evidenceMap = val("--evidence-map");
    else if (arg === "--corpus" || arg.startsWith("--corpus=")) options.corpus = val("--corpus");
    else if (arg === "--out" || arg.startsWith("--out=")) options.out = val("--out");
    else if (arg === "--expected-out" || arg.startsWith("--expected-out=")) options.expectedOut = val("--expected-out");
    else fail(`unknown argument "${arg}" (usage: [--evidence-map <path>] [--corpus <records.jsonl>] [--out <path>] [--expected-out <path>])`);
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
  let evidenceMap;
  try {
    evidenceMap = JSON.parse(readFileSync(resolve(options.evidenceMap), "utf8"));
  } catch (error) {
    fail(`cannot read evidence map ${options.evidenceMap}: ${error.message}`);
  }
  let corpusRecords = 0;
  if (options.corpus) {
    try {
      corpusRecords = readFileSync(resolve(options.corpus), "utf8").split("\n").filter((l) => l.trim() !== "").length;
    } catch (error) {
      fail(`cannot read corpus ${options.corpus}: ${error.message}`);
    }
  }
  const { records, expected, summary } = buildClaimCases(evidenceMap, { corpusRecords });
  const outPath = writeJson(options.out, records);
  const expectedPath = writeJson(options.expectedOut, expected);
  console.log(
    `claim CLEF cases: ${records.length} records -> ${outPath}; ${expected.count} expected labels -> ${expectedPath}; ` +
      `stance=${JSON.stringify(summary.byStance)} grade=${JSON.stringify(summary.byGrade)} skips=${JSON.stringify(summary.skipCounts)}`,
  );
  return 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`export-claim-cases: ${error.message}`);
    process.exitCode = 1;
  }
}
