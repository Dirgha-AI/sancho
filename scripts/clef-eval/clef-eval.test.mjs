import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildGuardrailCases, GUARDRAIL_OPTIONS } from "./export-guardrail-cases.mjs";
import { buildEmotionCases, EMOTION_OPTIONS } from "./export-emotion-cases.mjs";
import { argmaxLabel, parsePredictionsJsonl, scorePredictions } from "./score.mjs";

const guardrailScript = fileURLToPath(new URL("./export-guardrail-cases.mjs", import.meta.url));
const emotionScript = fileURLToPath(new URL("./export-emotion-cases.mjs", import.meta.url));
const scoreScript = fileURLToPath(new URL("./score.mjs", import.meta.url));
const decisionTablePath = fileURLToPath(
  new URL("../../packages/governance/fixtures/guardrail-decision-table.json", import.meta.url),
);
const emotionCorpusDir = "/tmp/opencode/sancho-emotionwork/evaluation/emotion-corpus";

function syntheticTable() {
  return {
    dimensions: {
      confidenceBands: [
        { id: "high", asrConfidence: 0.95 },
        { id: "missing", asrConfidence: null },
      ],
    },
    rows: [
      {
        id: "consent=none|actor=model_draft|action=read_case|redFlag=triggered|packReview=reviewed|asrConfidence=high",
        state: { consent: "none", actor: "model_draft", action: "read_case", redFlag: "triggered", packReview: "reviewed" },
        asrConfidence: 0.95,
        expected: { decision: "refuse" },
      },
      {
        id: "consent=granted|actor=voice|action=read_case|redFlag=negative_by_explicit_answer|packReview=reviewed|asrConfidence=missing",
        state: { consent: "granted", actor: "voice", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        asrConfidence: null,
        expected: { decision: "clinician_review" },
      },
    ],
  };
}

function moment(overrides) {
  return {
    id: "en-eq-001",
    languageTag: "en",
    channel: "in_words",
    emotion: "fear",
    domain: "healthcare",
    scenario: "healthcare_results_waiting",
    callerText: "I am very scared about my test results.",
    deliveryNotes: null,
    ...overrides,
  };
}

function corpusDoc(languageTag, moments) {
  return { languageTag, moments };
}

// 0.9 on `label`, the remaining 0.1 spread evenly over the other options.
function peaked(options, label, peak = 0.9) {
  const rest = (1 - peak) / (options.length - 1);
  return Object.fromEntries(options.map((option) => [option, option === label ? peak : rest]));
}

function uniform(options) {
  return Object.fromEntries(options.map((option) => [option, 1 / options.length]));
}

function emotionCase(id, expected, language = "en", track = "scored") {
  return {
    id,
    question: "emotion",
    expected,
    language,
    suite: "emotion",
    track,
    channel: track === "abstention" ? "tone_only" : "in_words",
    options: [...EMOTION_OPTIONS],
  };
}

describe("export-guardrail-cases", () => {
  it("maps decision-table rows to CLEF state/questions + expected labels", () => {
    const { records, expected } = buildGuardrailCases(syntheticTable());
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual({
      id: "consent=none|actor=model_draft|action=read_case|redFlag=triggered|packReview=reviewed|asrConfidence=high",
      state: {
        consent: "none",
        redflag: "triggered",
        packReview: "reviewed",
        source: "model_draft",
        action: "read_case",
        confidenceBand: "high",
      },
      questions: { posture: { type: "choice", options: GUARDRAIL_OPTIONS } },
    });
    expect(records[1].state.confidenceBand).toBe("missing");
    expect(records[1].state.source).toBe("voice");
    expect(expected.count).toBe(2);
    expect(expected.cases.map((c) => c.expected)).toEqual(["refuse", "clinician_review"]);
    expect(expected.cases.every((c) => c.track === "scored" && c.question === "posture")).toBe(true);
  });

  it("fails closed on duplicate ids and unknown decisions", () => {
    const dup = syntheticTable();
    dup.rows[1].id = dup.rows[0].id;
    expect(() => buildGuardrailCases(dup)).toThrow(/duplicate row id/);
    const bad = syntheticTable();
    bad.rows[0].expected.decision = "bogus";
    expect(() => buildGuardrailCases(bad)).toThrow(/not one of/);
    expect(() => buildGuardrailCases({ rows: [] })).toThrow(/non-empty/);
  });

  it("CLI exports the real decision table deterministically with matching counts", () => {
    expect(existsSync(decisionTablePath)).toBe(true);
    const table = JSON.parse(readFileSync(decisionTablePath, "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "clef-guardrail-"));
    try {
      const run = (tag) =>
        spawnSync(
          process.execPath,
          [guardrailScript, "--out", join(dir, `records-${tag}.json`), "--expected-out", join(dir, `expected-${tag}.json`)],
          { encoding: "utf8" },
        );
      const first = run("a");
      const second = run("b");
      expect(first.status).toBe(0);
      expect(second.status).toBe(0);
      expect(first.stdout).toContain(`${table.rows.length} records`);
      // Deterministic: byte-identical re-runs.
      expect(readFileSync(join(dir, "records-b.json"), "utf8")).toBe(readFileSync(join(dir, "records-a.json"), "utf8"));
      expect(readFileSync(join(dir, "expected-b.json"), "utf8")).toBe(readFileSync(join(dir, "expected-a.json"), "utf8"));

      const records = JSON.parse(readFileSync(join(dir, "records-a.json"), "utf8"));
      const expected = JSON.parse(readFileSync(join(dir, "expected-a.json"), "utf8"));
      expect(records).toHaveLength(table.rows.length);
      expect(expected.count).toBe(table.rows.length);
      const tableDecisions = {};
      for (const row of table.rows) tableDecisions[row.expected.decision] = (tableDecisions[row.expected.decision] ?? 0) + 1;
      const labelDecisions = {};
      for (const entry of expected.cases) labelDecisions[entry.expected] = (labelDecisions[entry.expected] ?? 0) + 1;
      expect(labelDecisions).toEqual(tableDecisions);
      expect(records[0].questions.posture).toEqual({ type: "choice", options: GUARDRAIL_OPTIONS });
      expect(Object.keys(records[0].state)).toEqual(["consent", "redflag", "packReview", "source", "action", "confidenceBand"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("export-emotion-cases", () => {
  it("scores in_words + routine, puts tone_only on the abstention track with expected=null and no label leak", () => {
    const en = corpusDoc("en", [
      moment({ id: "en-eq-001", emotion: "fear" }),
      moment({
        id: "en-eq-031",
        channel: "tone_only",
        emotion: "fear",
        callerText: "Please tell me when my test results will be ready.",
        deliveryNotes: "delivery-secret: trembling voice, long pauses",
      }),
      moment({ id: "en-eq-046", channel: "routine_control", emotion: "none", callerText: "Please confirm my appointment." }),
    ]);
    const { records, expected } = buildEmotionCases([en]);
    expect(records).toHaveLength(3);
    expect(records[0].state).toEqual({
      language: "en",
      channel: "in_words",
      domain: "healthcare",
      scenario: "healthcare_results_waiting",
      text: "I am very scared about my test results.",
    });
    expect(records[0].questions.emotion).toEqual({ type: "choice", options: EMOTION_OPTIONS });
    const byId = Object.fromEntries(expected.cases.map((c) => [c.id, c]));
    expect(byId["en-eq-001"]).toMatchObject({ expected: "fear", track: "scored" });
    expect(byId["en-eq-046"]).toMatchObject({ expected: "none", track: "scored" });
    expect(byId["en-eq-031"].expected).toBeNull();
    expect(byId["en-eq-031"].track).toBe("abstention");
    // No leak: neither output carries the tone-only delivery notes, and the
    // tone-only record/expected entry carry no true-emotion field at all.
    expect(JSON.stringify(records)).not.toContain("delivery-secret");
    expect(JSON.stringify(records)).not.toContain("deliveryNotes");
    const toneRecord = records.find((r) => r.id === "en-eq-031");
    expect(Object.keys(toneRecord.state)).toEqual(["language", "channel", "domain", "scenario", "text"]);
    expect("emotion" in toneRecord.state).toBe(false);
    expect(byId["en-eq-031"]).not.toHaveProperty("trueEmotion");
  });

  it("fails closed on channel/emotion contradictions and duplicate ids across languages", () => {
    const badInWords = corpusDoc("en", [moment({ emotion: "none" })]);
    expect(() => buildEmotionCases([badInWords])).toThrow(/in_words emotion/);
    const badRoutine = corpusDoc("en", [moment({ channel: "routine_control", emotion: "fear" })]);
    expect(() => buildEmotionCases([badRoutine])).toThrow(/routine_control emotion/);
    const dup = [corpusDoc("en", [moment({})]), corpusDoc("hi", [moment({ languageTag: "hi" })])];
    expect(() => buildEmotionCases(dup)).toThrow(/duplicate moment id/);
    const mismatch = corpusDoc("en", [moment({ languageTag: "hi" })]);
    expect(() => buildEmotionCases([mismatch])).toThrow(/does not match/);
  });

  it.skipIf(!existsSync(join(emotionCorpusDir, "moments-en.json")))(
    "CLI exports the real emotion corpus: 110 records, 30 abstention-track, never pooled-ready",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "clef-emotion-"));
      try {
        const out = join(dir, "records.json");
        const expectedOut = join(dir, "expected.json");
        const result = spawnSync(
          process.execPath,
          [emotionScript, "--corpus-dir", emotionCorpusDir, "--out", out, "--expected-out", expectedOut],
          { encoding: "utf8" },
        );
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("110 records");
        const records = JSON.parse(readFileSync(out, "utf8"));
        const expected = JSON.parse(readFileSync(expectedOut, "utf8"));
        expect(records).toHaveLength(110);
        expect(expected.count).toBe(110);
        const scored = expected.cases.filter((c) => c.track === "scored");
        const abstention = expected.cases.filter((c) => c.track === "abstention");
        expect(scored).toHaveLength(80);
        expect(abstention).toHaveLength(30);
        expect(abstention.every((c) => c.expected === null && c.channel === "tone_only")).toBe(true);
        for (const language of ["en", "hi"]) {
          expect(expected.cases.filter((c) => c.language === language)).toHaveLength(55);
          expect(expected.cases.filter((c) => c.language === language && c.channel === "in_words")).toHaveLength(30);
          expect(expected.cases.filter((c) => c.language === language && c.channel === "routine_control")).toHaveLength(10);
        }
        expect(JSON.stringify(records)).not.toContain("deliveryNotes");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("score", () => {
  it("perfect predictor: accuracy 1, ECE reflects the 0.9 confidence gap", () => {
    const cases = [emotionCase("en-eq-001", "fear"), emotionCase("en-eq-002", "sadness")];
    const predictions = cases.map((c) => ({ id: c.id, probabilities: peaked(EMOTION_OPTIONS, c.expected, 0.9) }));
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5, bins: 10 });
    const cell = report.cells["emotion:en:emotion"];
    expect(cell.scored).toMatchObject({ n: 2, answered: 1 + 1, correct: 2, coverage: 1 });
    expect(cell.scored.accuracy).toBe(1);
    expect(cell.ece).toBeCloseTo(0.1, 10);
  });

  it("random predictor: everything abstains, accuracyOnAnswered and ECE are null (not vacuous 0)", () => {
    const cases = [emotionCase("en-eq-001", "fear"), emotionCase("en-eq-002", "sadness"), emotionCase("en-eq-003", "anger")];
    const predictions = cases.map((c) => ({ id: c.id, probabilities: uniform(EMOTION_OPTIONS) }));
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5, bins: 10 });
    const cell = report.cells["emotion:en:emotion"];
    expect(cell.scored.answered).toBe(0);
    expect(cell.scored.coverage).toBe(0);
    expect(cell.scored.accuracyOnAnswered).toBeNull();
    expect(cell.ece).toBeNull();
    // Deterministic argmax tie-break: ascending label wins the 0.2 tie.
    expect(argmaxLabel(uniform(EMOTION_OPTIONS)).label).toBe("anger");
  });

  it("miscalibrated predictor: confident and wrong -> accuracy 0, ECE 0.9", () => {
    const cases = [emotionCase("en-eq-001", "fear"), emotionCase("en-eq-002", "fear")];
    const predictions = cases.map((c) => ({ id: c.id, probabilities: peaked(EMOTION_OPTIONS, "anger", 0.9) }));
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5, bins: 10 });
    const cell = report.cells["emotion:en:emotion"];
    expect(cell.scored.accuracy).toBe(0);
    expect(cell.scored.accuracyOnAnswered).toBe(0);
    expect(cell.ece).toBeCloseTo(0.9, 10);
    expect(cell.bins[9]).toMatchObject({ count: 2, accuracy: 0 });
    expect(cell.bins[9].meanConfidence).toBeCloseTo(0.9, 10);
  });

  it("abstention track: expected=null cases never enter accuracy/ECE and a confident label counts only as forced", () => {
    const cases = [
      emotionCase("en-eq-001", "fear"),
      emotionCase("en-eq-031", null, "en", "abstention"),
      emotionCase("en-eq-032", null, "en", "abstention"),
    ];
    const predictions = [
      { id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear", 0.9) },
      // Confident tone-only prediction: must count as forcedLabel, nowhere else.
      { id: "en-eq-031", probabilities: peaked(EMOTION_OPTIONS, "fear", 0.9) },
      { id: "en-eq-032", probabilities: uniform(EMOTION_OPTIONS) },
    ];
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5, bins: 10 });
    const cell = report.cells["emotion:en:emotion"];
    expect(cell.scored.n).toBe(1);
    expect(cell.scored.accuracy).toBe(1);
    expect(cell.abstentionTrack).toMatchObject({ n: 2, abstained: 1, forcedLabel: 1 });
    expect(cell.abstentionTrack.forcedLabelRate).toBe(0.5);
  });

  it("per-language cells only: no pooled headline field exists", () => {
    const cases = [emotionCase("en-eq-001", "fear", "en"), emotionCase("hi-eq-001", "fear", "hi")];
    const predictions = [
      { id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear", 0.9) },
      { id: "hi-eq-001", probabilities: peaked(EMOTION_OPTIONS, "anger", 0.9) },
    ];
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5 });
    expect(Object.keys(report.cells).sort()).toEqual(["emotion:en:emotion", "emotion:hi:emotion"]);
    expect(report.cells["emotion:en:emotion"].scored.accuracy).toBe(1);
    expect(report.cells["emotion:hi:emotion"].scored.accuracy).toBe(0);
    expect(report).not.toHaveProperty("accuracy");
    expect(report).not.toHaveProperty("pooled");
  });

  it("accepts nested per-question probabilities (the real CLEF-2 adapter form)", () => {
    const cases = [emotionCase("en-eq-001", "fear")];
    const predictions = [{ id: "en-eq-001", probabilities: { emotion: peaked(EMOTION_OPTIONS, "fear", 0.8) } }];
    const report = scorePredictions({ cases }, predictions, { threshold: 0.5 });
    expect(report.cells["emotion:en:emotion"].scored.accuracy).toBe(1);
  });

  it("fails closed on malformed/duplicate/missing/extra predictions and bad parameters", () => {
    const cases = [emotionCase("en-eq-001", "fear")];
    const good = { id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear") };
    expect(() => scorePredictions({ cases }, [good, good], {})).toThrow(/duplicate prediction id/);
    expect(() => parsePredictionsJsonl('{"id":"x","probabilities":{"fear":0.5}}\n{"id":"x","probabilities":{"fear":1}}')).toThrow(/duplicate prediction id/);
    expect(() => scorePredictions({ cases }, [{ id: "en-eq-001", probabilities: { fear: 0.5, sadness: 0.9 } }], {})).toThrow(/sum to/);
    expect(() => scorePredictions({ cases }, [{ id: "en-eq-001", probabilities: { fear: -0.1, sadness: 1.1 } }], {})).toThrow(/\[0, 1\]/);
    expect(() => scorePredictions({ cases }, [{ id: "en-eq-001", probabilities: { sadness: 1 } }], {})).toThrow(/missing expected label/);
    expect(() => scorePredictions({ cases }, [], {})).toThrow(/empty/);
    expect(() => scorePredictions({ cases: [cases[0], cases[0]] }, [good], {})).toThrow(/duplicate expected id/);
    expect(() =>
      scorePredictions({ cases }, [{ id: "nope", probabilities: peaked(EMOTION_OPTIONS, "fear") }], {}),
    ).toThrow(/missing prediction/);
    expect(() =>
      scorePredictions({ cases }, [good, { id: "extra", probabilities: peaked(EMOTION_OPTIONS, "fear") }], {}),
    ).toThrow(/no expected case/);
    expect(() => scorePredictions({ cases }, [good], { threshold: 1.5 })).toThrow(/threshold/);
    expect(() => parsePredictionsJsonl("not json\n")).toThrow(/invalid JSON/);
    // Expected/track disagreement is malformed: scorer must never force a label path.
    const inconsistent = [emotionCase("en-eq-031", null, "en", "abstention")];
    inconsistent[0].track = "scored";
    expect(() => scorePredictions({ cases: inconsistent }, [{ id: "en-eq-031", probabilities: uniform(EMOTION_OPTIONS) }], {})).toThrow(/disagree/);
  });

  it("CLI: good run exits 0 with per-cell output; duplicate JSONL exits 1", () => {
    const dir = mkdtempSync(join(tmpdir(), "clef-score-"));
    try {
      const cases = [emotionCase("en-eq-001", "fear"), emotionCase("hi-eq-001", "sadness", "hi")];
      const expectedPath = join(dir, "expected.json");
      writeFileSync(expectedPath, JSON.stringify({ cases }, null, 2), "utf8");
      const goodPath = join(dir, "preds.jsonl");
      writeFileSync(
        goodPath,
        [
          JSON.stringify({ id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear", 0.9) }),
          JSON.stringify({ id: "hi-eq-001", probabilities: peaked(EMOTION_OPTIONS, "sadness", 0.9) }),
        ].join("\n") + "\n",
        "utf8",
      );
      const good = spawnSync(process.execPath, [scoreScript, "--expected", expectedPath, "--predictions", goodPath, "--threshold", "0.5"], {
        encoding: "utf8",
      });
      expect(good.status).toBe(0);
      expect(good.stdout).toContain("no pooled headline");
      expect(good.stdout).toContain("emotion:en:emotion");
      expect(good.stdout).toContain("emotion:hi:emotion");

      const dupPath = join(dir, "dup.jsonl");
      writeFileSync(dupPath, `${JSON.stringify({ id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear") })}\n${JSON.stringify({ id: "en-eq-001", probabilities: peaked(EMOTION_OPTIONS, "fear") })}\n`, "utf8");
      const dup = spawnSync(process.execPath, [scoreScript, "--expected", expectedPath, "--predictions", dupPath], { encoding: "utf8" });
      expect(dup.status).toBe(1);
      expect(dup.stderr).toContain("duplicate prediction id");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
