import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertSafeClaimRecord,
  buildClaimCases,
  CLAIM_GRADE_OPTIONS,
  CLAIM_STANCE_OPTIONS,
} from "./export-claim-cases.mjs";
import { scorePredictions } from "./score.mjs";

const evidenceMapPath = "/tmp/opencode/sancho-context-desk/fixtures/responses/evidence-map.example.json";
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function item(overrides) {
  return {
    evidence_id: "ev-x",
    explanation_id: "exp-a",
    stance: "supports",
    paper_id: "SYN-PAPER-001",
    record_id: "rec-0001",
    section: "results",
    quote: "Synthetic quote text without identifiers.",
    claim_supported: "A synthetic claim supported by the quote.",
    study_type: "rct",
    ...overrides,
  };
}

function syntheticMap() {
  return {
    explanations: [
      { explanation_id: "exp-a", label: "A", rationale: "r", confidence: "moderate", evidence_quality: "B" },
      { explanation_id: "exp-b", label: "B", rationale: "r", confidence: "low", evidence_quality: "insufficient" },
    ],
    evidence_items: [
      item({ evidence_id: "ev-ok1" }),
      item({ evidence_id: "ev-ok2", explanation_id: "exp-b", stance: "contradicts" }),
      item({ evidence_id: "ev-nostance", stance: "leans" }),
      item({ evidence_id: "ev-noquote", quote: "" }),
      item({ evidence_id: "ev-nograde", explanation_id: "exp-ghost" }),
      item({ evidence_id: "ev-phi", claim_supported: "Contact someone@example.invalid for details." }),
      item({ evidence_id: "ev-tier", study_type: "anecdote" }),
    ],
    model_synthesis_claims: [{ claim: "Uncited synthesis claim.", reason_no_citation: "arithmetic", needs_clinician: true }],
  };
}

function peaked(options, label, peak = 0.9) {
  const rest = (1 - peak) / (options.length - 1);
  return Object.fromEntries(options.map((option) => [option, option === label ? peak : rest]));
}

function uniform(options) {
  return Object.fromEntries(options.map((option) => [option, 1 / options.length]));
}

/** One nested prediction per record id, probabilities from `pick(question, expected, options)`. */
function predictionsFor(expected, pick) {
  const byId = new Map();
  for (const c of expected.cases) {
    if (!byId.has(c.id)) byId.set(c.id, { id: c.id, probabilities: {} });
    byId.get(c.id).probabilities[c.question] = pick(c.question, c.expected, c.options);
  }
  return [...byId.values()];
}

describe("export-claim-cases (synthetic)", () => {
  it("exports stance+grade records and skips rows without ground truth, with reasons", () => {
    const { records, expected, summary } = buildClaimCases(syntheticMap(), { corpusRecords: 16 });
    expect(records.map((r) => r.id)).toEqual(["ev-ok1", "ev-ok2"]);
    expect(records[0]).toEqual({
      id: "ev-ok1",
      state: {
        claim: "A synthetic claim supported by the quote.",
        evidenceText: "Synthetic quote text without identifiers.",
        sourceTier: "rct",
      },
      questions: {
        stance: { type: "choice", options: CLAIM_STANCE_OPTIONS },
        grade: { type: "choice", options: CLAIM_GRADE_OPTIONS },
      },
    });
    // grade inherits the explanation-level evidence_quality: B direct, insufficient -> U
    expect(expected.cases).toEqual([
      { id: "ev-ok1", question: "stance", expected: "supports", language: null, suite: "claim", track: "scored", options: CLAIM_STANCE_OPTIONS },
      { id: "ev-ok1", question: "grade", expected: "B", language: null, suite: "claim", track: "scored", options: CLAIM_GRADE_OPTIONS },
      { id: "ev-ok2", question: "stance", expected: "contradicts", language: null, suite: "claim", track: "scored", options: CLAIM_STANCE_OPTIONS },
      { id: "ev-ok2", question: "grade", expected: "U", language: null, suite: "claim", track: "scored", options: CLAIM_GRADE_OPTIONS },
    ]);
    expect(summary.evidenceItems).toBe(7);
    expect(summary.skipCounts).toEqual({
      "unknown-stance": 1,
      "missing-evidence-text": 1,
      "no-grade-ground-truth": 1,
      "phi-refused": 1,
      "unknown-source-tier": 1,
      "synthesis-claim-no-ground-truth": 1,
      "corpus-record-no-ground-truth": 1,
    });
    expect(summary.corpusSkipped).toBe(16);
  });

  it("is deterministic: identical output hash on rebuild", () => {
    const a = buildClaimCases(syntheticMap(), { corpusRecords: 3 });
    const b = buildClaimCases(syntheticMap(), { corpusRecords: 3 });
    expect(sha(a.records)).toBe(sha(b.records));
    expect(sha(a.expected)).toBe(sha(b.expected));
    expect(sha(a.summary)).toBe(sha(b.summary));
  });

  it("refuses identifying keys anywhere in the input (dossier fixture shape)", () => {
    expect(() => buildClaimCases({ dossier_id: "COMPOSITE-001", evidence_items: [item({})] })).toThrow(/identifying key "dossier_id"/);
    expect(() => buildClaimCases({ evidence_items: [item({ demographics: { display_name: "X" } })] })).toThrow(/identifying key/);
  });

  it("assertSafeClaimRecord refuses dossier/person fields in an exported record", () => {
    const { records } = buildClaimCases(syntheticMap());
    expect(() => assertSafeClaimRecord(records[0])).not.toThrow();
    expect(() => assertSafeClaimRecord({ ...records[0], state: { ...records[0].state, dossier_id: "COMPOSITE-001" } })).toThrow(/identifying key/);
    expect(() => assertSafeClaimRecord({ ...records[0], state: { ...records[0].state, claim: "mail a@b.invalid" } })).toThrow(/@|claim/);
  });

  it("fails closed on duplicate evidence_id", () => {
    const map = syntheticMap();
    map.evidence_items.push(item({ evidence_id: "ev-ok1" }));
    expect(() => buildClaimCases(map)).toThrow(/duplicate evidence_id/);
  });

  it("fails closed on a map without evidence_items", () => {
    expect(() => buildClaimCases({ explanations: [] })).toThrow(/evidence_items/);
  });
});

describe("claim cells via scorer (synthetic mocks, not model results)", () => {
  it("perfect predictor scores 1.0 in claim:stance and claim:grade separately, no pooled cell", () => {
    const { expected } = buildClaimCases(syntheticMap());
    const report = scorePredictions(expected, predictionsFor(expected, (q, e, o) => peaked(o, e, 0.7)), { threshold: 0.5 });
    expect(Object.keys(report.cells).sort()).toEqual(["claim:grade", "claim:stance"]);
    expect(report.cells["claim:stance"].scored).toMatchObject({ n: 2, correct: 2, accuracy: 1 });
    expect(report.cells["claim:grade"].scored).toMatchObject({ n: 2, correct: 2, accuracy: 1 });
  });

  it("uniform predictor abstains everywhere (coverage 0, accuracyOnAnswered null)", () => {
    const { expected } = buildClaimCases(syntheticMap());
    const report = scorePredictions(expected, predictionsFor(expected, (q, e, o) => uniform(o)), { threshold: 0.5 });
    for (const cell of Object.values(report.cells)) {
      expect(cell.scored.answered).toBe(0);
      expect(cell.scored.coverage).toBe(0);
      expect(cell.scored.accuracyOnAnswered).toBeNull();
      expect(cell.ece).toBeNull();
    }
  });
});

describe("export-claim-cases (real fixture integration)", () => {
  it.skipIf(!existsSync(evidenceMapPath))("reconciles counts against the synthetic evidence map fixture", () => {
    const map = JSON.parse(readFileSync(evidenceMapPath, "utf8"));
    const { records, expected, summary } = buildClaimCases(map, { corpusRecords: 16 });
    expect(map.evidence_items).toHaveLength(8);
    expect(records).toHaveLength(8);
    expect(expected.count).toBe(16);
    expect(summary.byStance).toEqual({ supports: 5, contradicts: 2, unclear: 1 });
    expect(summary.byGrade).toEqual({ A: 0, B: 6, C: 1, D: 0, U: 1 });
    expect(summary.skipCounts).toEqual({ "synthesis-claim-no-ground-truth": 2, "corpus-record-no-ground-truth": 1 });
    expect(summary.corpusSkipped).toBe(16);
    // determinism on the real fixture too
    const again = buildClaimCases(map, { corpusRecords: 16 });
    expect(sha(again.records)).toBe(sha(records));
    expect(sha(again.expected)).toBe(sha(expected));
  });

  it.skipIf(!existsSync(evidenceMapPath))("majority-label mock lands at per-cell prevalence, proving cells are not pooled", () => {
    const map = JSON.parse(readFileSync(evidenceMapPath, "utf8"));
    const { expected } = buildClaimCases(map);
    const report = scorePredictions(
      expected,
      predictionsFor(expected, (q, e, o) => peaked(o, q === "stance" ? "supports" : "B", 0.7)),
      { threshold: 0.5 },
    );
    expect(report.cells["claim:stance"].scored.accuracy).toBeCloseTo(5 / 8);
    expect(report.cells["claim:grade"].scored.accuracy).toBeCloseTo(6 / 8);
  });
});
