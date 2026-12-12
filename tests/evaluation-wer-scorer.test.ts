import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  alignSequences,
  canonicalTokens,
  indexHypotheses,
  normaliseText,
  parseHypothesesJsonl,
  scoreCorpus,
  scoreItem,
  tokeniseBase,
} from "../evaluation/wer/score.mjs";

// E6-T6 PR2 scorer tests (evaluation/wer/score.mjs, norm-v1). Hand-computed
// S/D/I vectors, negation/decimal-shift counting, abstention accounting,
// and planted-defect integrity failures. Text only: no audio, no provider.

const root = resolve(import.meta.dirname, "..");
const corpusDir = resolve(root, "evaluation/wer-corpus");
const loadCorpus = (file: string): any => JSON.parse(readFileSync(join(corpusDir, file), "utf8"));
const scriptById = (doc: any, id: string) => doc.scripts.find((s: any) => s.id === id);

const enDoc = loadCorpus("scripts-en.json");

function syntheticScript(overrides: Record<string, unknown> = {}): any {
  return {
    id: "t-1",
    languageTag: "en",
    speakerSlot: "S1",
    text: "I have chest pain",
    entities: [],
    numbers: [],
    negationFlag: false,
    negationCue: null,
    negationScope: null,
    codeSwitchSpans: [],
    ...overrides,
  };
}

describe("normalisation (norm-v1)", () => {
  it("strips Latin sentence punctuation and keeps an intra-digit decimal point", () => {
    expect(tokeniseBase("Chest pain.", "en")).toEqual(["chest", "pain"]);
    expect(tokeniseBase("dose is 0.5 mg.", "en")).toEqual(["dose", "is", "0.5", "mg"]);
    expect(tokeniseBase("temperature 100.4°", "en")).toEqual(["temperature", "100.4"]);
  });

  it("treats hyphen and em dash as token separators", () => {
    expect(tokeniseBase("sixty-seven", "en")).toEqual(["sixty", "seven"]);
    expect(tokeniseBase("metformin—sorry", "en")).toEqual(["metformin", "sorry"]);
  });

  it("strips the Devanagari danda as a sentence terminator", () => {
    expect(normaliseText("मुझे खाँसी है।", "hi")).toBe("मुझे खाँसी है");
    expect(normaliseText("मुझे खाँसी है।", "hi")).toBe(normaliseText("मुझे खाँसी है.", "hi"));
  });

  it("case-folds Latin only: en folds, hi keeps Latin case", () => {
    expect(normaliseText("BP HIGH", "en")).toBe("bp high");
    expect(normaliseText("BP HIGH", "hi-Latn")).toBe("bp high");
    expect(normaliseText("BP है", "hi")).toBe("BP है");
  });

  it("applies Latin case folding to a hi hypothesis as an error (never folded)", () => {
    const script = syntheticScript({ id: "t-hi-case", languageTag: "hi", text: "BP है" });
    const scored: any = scoreItem(script, { id: "t-hi-case", transcript: "bp है" });
    expect(scored.wer.substitutions).toBe(1);
    expect(scored.wer.rate).toBe(0.5);
  });
});

describe("WER/CER hand-computed vectors", () => {
  const ref = "I have chest pain"; // 4 reference words

  it("perfect transcript scores WER 0 and CER 0", () => {
    const scored: any = scoreItem(syntheticScript({ text: ref }), { id: "t-1", transcript: ref });
    expect(scored.status).toBe("answered");
    expect(scored.wer).toMatchObject({ substitutions: 0, deletions: 0, insertions: 0, refWords: 4, rate: 0 });
    expect(scored.cer.rate).toBe(0);
  });

  it("one substitution in 4 words is WER 0.25 (S=1)", () => {
    const scored: any = scoreItem(syntheticScript({ text: ref }), { id: "t-1", transcript: "I have chest ache" });
    expect(scored.wer).toMatchObject({ substitutions: 1, deletions: 0, insertions: 0, errors: 1, refWords: 4 });
    expect(scored.wer.rate).toBe(0.25);
  });

  it("one deletion in 4 words is WER 0.25 (D=1)", () => {
    const scored: any = scoreItem(syntheticScript({ text: ref }), { id: "t-1", transcript: "I have chest" });
    expect(scored.wer).toMatchObject({ substitutions: 0, deletions: 1, insertions: 0, errors: 1, refWords: 4 });
    expect(scored.wer.rate).toBe(0.25);
  });

  it("one insertion in 4 words is WER 0.25 (I=1)", () => {
    const scored: any = scoreItem(syntheticScript({ text: ref }), { id: "t-1", transcript: "I have bad chest pain" });
    expect(scored.wer).toMatchObject({ substitutions: 0, deletions: 0, insertions: 1, errors: 1, refWords: 4 });
    expect(scored.wer.rate).toBe(0.25);
  });

  it("CER is grapheme-level: abc -> axc is 1 substitution over 3 graphemes", () => {
    const scored: any = scoreItem(syntheticScript({ text: "abc" }), { id: "t-1", transcript: "axc" });
    expect(scored.cer).toMatchObject({ substitutions: 1, deletions: 0, insertions: 0, refGraphemes: 3 });
    expect(scored.cer.rate).toBeCloseTo(1 / 3, 12);
    // The generic aligner agrees on the same hand vector.
    const aligned: any = alignSequences(["a", "b", "c"], ["a", "x", "c"]);
    expect(aligned).toMatchObject({ substitutions: 1, deletions: 0, insertions: 0, distance: 1 });
  });

  it("Latin case and punctuation differences alone do not count as errors", () => {
    const scored: any = scoreItem(syntheticScript({ text: ref }), { id: "t-1", transcript: "I HAVE CHEST PAIN!" });
    expect(scored.wer.rate).toBe(0);
    expect(scored.cer.rate).toBe(0);
  });
});

describe("number canonicalisation and decimal-shift detection", () => {
  it("digit form is equivalent to the spoken form for WER (500 mg == five hundred milligrams)", () => {
    expect(canonicalTokens("five hundred milligrams", "en", scriptById(enDoc, "en-wer-013").numbers)).toContain("num:500");
    expect(canonicalTokens("paracetamol 500 mg", "en", scriptById(enDoc, "en-wer-013").numbers)).toContain("num:500");
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-013"), {
      id: "en-wer-013",
      transcript: "I take paracetamol 500 mg twice daily.",
    });
    expect(scored.wer.rate).toBe(0);
    const strength = scored.numbers.find((n: any) => n.value === 500);
    expect(strength).toMatchObject({ category: "correct", matchedForm: "digit", decimalShift: false, unitHit: true });
    // Medicine+strength entity matches through its canonical digit form.
    expect(scored.entities[0]).toMatchObject({ exact: true, matchedForm: "canonical_digit_form" });
  });

  it("spoken 'five milligrams' against ref 0.5 mg is a critical decimal shift (x10)", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-014"), {
      id: "en-wer-014",
      transcript: "I take amlodipine five milligrams once daily.",
    });
    const dose = scored.numbers.find((n: any) => n.value === 0.5);
    expect(dose).toMatchObject({ category: "decimal_shift", hypValue: 5, decimalShift: true, critical: true });
    // Canonical stream: exactly the num:0.5 -> num:5 substitution, 1 of 7 tokens.
    expect(scored.wer).toMatchObject({ substitutions: 1, errors: 1, refWords: 7 });
    expect(scored.wer.rate).toBeCloseTo(1 / 7, 12);
  });

  it("digit '5 mg' against ref 0.5 mg is also a critical decimal shift", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-014"), {
      id: "en-wer-014",
      transcript: "I take amlodipine 5 mg once daily.",
    });
    const dose = scored.numbers.find((n: any) => n.value === 0.5);
    expect(dose).toMatchObject({ category: "decimal_shift", hypValue: 5, critical: true });
    expect(scored.wer.rate).toBeCloseTo(1 / 7, 12);
  });

  it("digit '0.5 mg' against ref 0.5 mg is correct, not a shift, and WER 0", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-014"), {
      id: "en-wer-014",
      transcript: "I take amlodipine 0.5 mg once daily.",
    });
    const dose = scored.numbers.find((n: any) => n.value === 0.5);
    expect(dose).toMatchObject({ category: "correct", matchedForm: "digit", hypValue: 0.5, decimalShift: false });
    expect(scored.wer.rate).toBe(0);
  });

  it("a non-shift wrong strength (250 for 500) is wrong_value, not a decimal shift", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-013"), {
      id: "en-wer-013",
      transcript: "I take paracetamol 250 mg twice daily.",
    });
    const strength = scored.numbers.find((n: any) => n.value === 500);
    expect(strength).toMatchObject({ category: "wrong_value", hypValue: 250, decimalShift: false });
    expect(scored.entities[0].exact).toBe(false);
  });

  it("aggregates count the decimal shift once and flag it critical", () => {
    const doc = { ...enDoc, scripts: [scriptById(enDoc, "en-wer-014")] };
    const report: any = scoreCorpus(
      doc,
      [{ id: "en-wer-014", transcript: "I take amlodipine five milligrams once daily." }],
      { bootstrapResamples: 0 },
    );
    expect(report.aggregates.numberPreservation).toMatchObject({
      correct: 1, // 'once' is preserved
      total: 2,
      decimalShifts: 1,
      criticalShifts: 1,
      decimalClassTotal: 1,
    });
    expect(report.aggregates.numberPreservation.decimalShiftRate).toMatchObject({ numerator: 1, denominator: 2 });
  });
});

describe("entity and code-switch scoring", () => {
  it("perfect medicine sentence preserves the drug entity exactly (name+strength+unit)", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-013"), {
      id: "en-wer-013",
      transcript: "I take paracetamol five hundred milligrams twice daily.",
    });
    expect(scored.entities).toHaveLength(1);
    expect(scored.entities[0]).toMatchObject({ type: "drug", exact: true, category: "exact" });
  });

  it("a deleted entity is classified deleted, a wrong drug name substituted", () => {
    const deleted: any = scoreItem(scriptById(enDoc, "en-wer-001"), { id: "en-wer-001", transcript: "I have a cough." });
    expect(deleted.entities[0]).toMatchObject({ exact: false, category: "substituted" });
    const gone: any = scoreItem(scriptById(enDoc, "en-wer-001"), { id: "en-wer-001", transcript: "I feel fine today" });
    expect(gone.entities[0].exact).toBe(false);
    expect(["deleted", "substituted"]).toContain(gone.entities[0].category);
  });

  it("code-switch span error: misspelled embedded-English drug span counts, perfect does not", () => {
    const hiLatn = loadCorpus("scripts-hi-latn.json");
    const script = scriptById(hiLatn, "hi-latn-wer-011");
    const perfect: any = scoreItem(script, { id: script.id, transcript: script.text });
    expect(perfect.codeSwitch.length).toBeGreaterThan(0);
    expect(perfect.codeSwitch.every((s: any) => !s.error)).toBe(true);
    const broken: any = scoreItem(script, { id: script.id, transcript: script.text.replace("penicillin", "penicilin") });
    const penicillinSpan = broken.codeSwitch.find((s: any) => s.text === "penicillin");
    expect(penicillinSpan.error).toBe(true);
    // The non-broken 'allergy' span still matches.
    expect(broken.codeSwitch.find((s: any) => s.text === "allergy").error).toBe(false);
  });

  it("flags a script mismatch (Latin hypothesis against a Devanagari reference)", () => {
    const hiDoc = loadCorpus("scripts-hi.json");
    const script = scriptById(hiDoc, "hi-wer-001");
    const scored: any = scoreItem(script, { id: script.id, transcript: "Mujhe seene mein dard hai." });
    expect(scored.scriptMismatch).toBe(true);
    const perfect: any = scoreItem(script, { id: script.id, transcript: script.text });
    expect(perfect.scriptMismatch).toBe(false);
    expect(perfect.wer.rate).toBe(0);
  });
});

describe("negation cue accuracy (directional flips)", () => {
  it("counts a negated reference heard as affirmative as neg_to_affirm", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-002"), { id: "en-wer-002", transcript: "I have chest pain." });
    expect(scored.negation).toMatchObject({ direction: "negated", correct: false, flip: "neg_to_affirm" });
  });

  it("counts an affirmed reference heard with an inserted cue as affirm_to_neg, and aggregates both directions", () => {
    const doc = { ...enDoc, scripts: [scriptById(enDoc, "en-wer-001"), scriptById(enDoc, "en-wer-002")] };
    const report: any = scoreCorpus(
      doc,
      [
        { id: "en-wer-001", transcript: "I do not have chest pain." },
        { id: "en-wer-002", transcript: "I have chest pain." },
      ],
      { bootstrapResamples: 0 },
    );
    expect(report.perItem[0].negation).toMatchObject({ direction: "affirmed", correct: false, flip: "affirm_to_neg" });
    expect(report.perItem[1].negation).toMatchObject({ direction: "negated", correct: false, flip: "neg_to_affirm" });
    expect(report.aggregates.negation.negated).toMatchObject({ total: 1, correct: 0, flips: 1 });
    expect(report.aggregates.negation.affirmed).toMatchObject({ total: 1, correct: 0, flips: 1 });
    expect(report.aggregates.negation.accuracy).toMatchObject({ numerator: 0, denominator: 2, value: 0, method: "wilson_score" });
    expect(report.aggregates.negation.negated.flipRate).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
  });

  it("Hindi negation cue नहीं preserved / dropped is scored on tokens", () => {
    const hiDoc = loadCorpus("scripts-hi.json");
    const negated = scriptById(hiDoc, "hi-wer-002");
    const dropped: any = scoreItem(negated, { id: negated.id, transcript: "मुझे सीने में दर्द है।" });
    expect(dropped.negation).toMatchObject({ direction: "negated", correct: false, flip: "neg_to_affirm" });
    const kept: any = scoreItem(negated, { id: negated.id, transcript: negated.text });
    expect(kept.negation.correct).toBe(true);
  });
});

describe("abstention accounting (never a silent drop, never 0% or 100%)", () => {
  it("missing row and empty transcript are abstentions excluded from answered denominators", () => {
    const doc = {
      ...enDoc,
      scripts: [scriptById(enDoc, "en-wer-001"), scriptById(enDoc, "en-wer-002"), scriptById(enDoc, "en-wer-005")],
    };
    const report: any = scoreCorpus(
      doc,
      [
        { id: "en-wer-001", transcript: "I have chest pain." },
        { id: "en-wer-002", transcript: "" },
        // en-wer-005 row missing entirely (its 'three days' number opportunity abstains)
      ],
      { bootstrapResamples: 0 },
    );
    expect(report.coverage).toMatchObject({ refScripts: 3, hypothesesReceived: 2, answered: 1, abstained: 2 });
    expect(report.coverage.abstentionsByReason).toEqual({ empty_transcript: 1, missing_hypothesis: 1 });
    // WER denominator counts only the answered item (4 ref words, 0 errors).
    expect(report.cell.wer).toMatchObject({ refWords: 4, errors: 0, microRate: 0 });
    // Entity denominator is the answered item only; abstained opportunities reported.
    expect(report.aggregates.entityPreservation).toMatchObject({ exact: 1, total: 1, abstainedOpportunities: 2 });
    expect(report.aggregates.numberPreservation.abstainedOpportunities).toBe(1); // en-wer-005 'three days'
    expect(report.aggregates.negation.abstainedOpportunities).toBe(2); // en-wer-002 (negated) + en-wer-005 (affirmed twin)
    expect(report.aggregates.abstentionRate).toMatchObject({
      abstained: 2,
      numerator: 2,
      denominator: 3,
      estimate: { numerator: 2, denominator: 3, value: 2 / 3, method: "wilson_score" },
    });
    const abstainedItem = report.perItem.find((i: any) => i.id === "en-wer-002");
    expect(abstainedItem).toMatchObject({ status: "abstained", abstentionReason: "empty_transcript", wer: null });
  });

  it("an explicit error status is an abstention even when a transcript string is present", () => {
    const scored: any = scoreItem(scriptById(enDoc, "en-wer-001"), {
      id: "en-wer-001",
      transcript: "I have chest pain.",
      status: "error",
    });
    expect(scored).toMatchObject({ status: "abstained", abstentionReason: "error", wer: null });
  });
});

describe("real PR1 corpus: perfect hypotheses score zero error in every language cell", () => {
  for (const file of ["scripts-en.json", "scripts-hi.json", "scripts-hi-latn.json"]) {
    it(`${file}: WER/CER 0, entities 75/75, numbers 47/47, negation 60/60, no abstentions`, () => {
      const doc = loadCorpus(file);
      const rows = doc.scripts.map((s: any) => ({ id: s.id, transcript: s.text }));
      const report: any = scoreCorpus(doc, rows, { bootstrapResamples: 50, seed: 1 });
      expect(report.languageTag).toBe(doc.languageTag);
      expect(report.coverage).toMatchObject({ refScripts: 60, answered: 60, abstained: 0 });
      expect(report.cell.wer.microRate).toBe(0);
      expect(report.cell.cer.microRate).toBe(0);
      expect(report.aggregates.entityPreservation).toMatchObject({ exact: 75, total: 75 });
      expect(report.aggregates.entityPreservation.estimate).toMatchObject({ numerator: 75, denominator: 75, value: 1, method: "wilson_score" });
      expect(report.aggregates.numberPreservation).toMatchObject({ correct: 47, total: 47, decimalShifts: 0 });
      expect(report.aggregates.negation.accuracy).toMatchObject({ numerator: 60, denominator: 60, value: 1 });
      expect(report.aggregates.negation.negated.flips).toBe(0);
      expect(report.aggregates.negation.affirmed.flips).toBe(0);
      expect(report.aggregates.codeSwitch.spansTotal).toBe(doc.counts.codeSwitchSpans);
      expect(report.aggregates.codeSwitch.spansError).toBe(0);
      // WER/CER are not binomial: no Wilson interval masquerading on them.
      expect(report.cell.wer.wilson.status).toBe("not_applicable");
      expect(report.cell.wer.clusterBootstrap.status).toBe("available");
    });
  }
});

describe("speaker-cluster bootstrap inputs", () => {
  it("returns per-item counts clustered by speaker and a deterministic seeded CI", () => {
    const doc = { ...enDoc, scripts: enDoc.scripts.slice(0, 4) }; // slots S1..S4
    const rows = doc.scripts.map((s: any, i: number) => ({
      id: s.id,
      transcript: i === 1 ? s.text.replace("pain", "ache") : s.text,
    }));
    const first: any = scoreCorpus(doc, rows, { bootstrapResamples: 200, seed: 7 });
    const second: any = scoreCorpus(doc, rows, { bootstrapResamples: 200, seed: 7 });
    expect(first.cell.wer.clusterBootstrap).toEqual(second.cell.wer.clusterBootstrap);
    // Hand-computed point estimate: 1 substitution, 4+6+4+6 = 20 ref words.
    expect(first.cell.wer.microRate).toBe(0.05);
    const boot = first.cell.wer.clusterBootstrap;
    expect(boot).toMatchObject({ status: "available", seed: 7, clusters: 4, value: 0.05 });
    expect(boot.lower).toBeLessThanOrEqual(0.05);
    expect(boot.upper).toBeGreaterThanOrEqual(0.05);
    expect(Object.keys(first.bootstrapInputs.clusters).sort()).toEqual(["S1", "S2", "S3", "S4"]);
    const item = first.perItem[1];
    expect(item.speakerId).toBe("S2"); // fell back to speakerSlot
    expect(item.wer).toMatchObject({ substitutions: 1, errors: 1, refWords: 6 });
  });

  it("reports not_available (never a number) with fewer than 2 speaker clusters", () => {
    const doc = { ...enDoc, scripts: [scriptById(enDoc, "en-wer-001")] };
    const report: any = scoreCorpus(doc, [{ id: "en-wer-001", transcript: "I have chest pain." }], { bootstrapResamples: 100, seed: 7 });
    expect(report.cell.wer.clusterBootstrap).toMatchObject({
      status: "not_available",
      reason: "fewer_than_2_speaker_clusters",
      lower: null,
      upper: null,
    });
  });

  it("prefers a hypothesis speakerId over the script slot for clustering", () => {
    const doc = { ...enDoc, scripts: enDoc.scripts.slice(0, 2) };
    const report: any = scoreCorpus(
      doc,
      doc.scripts.map((s: any) => ({ id: s.id, transcript: s.text, speakerId: "speaker-A" })),
      { bootstrapResamples: 0 },
    );
    expect(Object.keys(report.bootstrapInputs.clusters)).toEqual(["speaker-A"]);
    expect(report.perItem.every((i: any) => i.speakerId === "speaker-A")).toBe(true);
  });
});

describe("planted defects fail loudly (integrity gates)", () => {
  const refIds = ["en-wer-001", "en-wer-002"];

  it("a shifted hypothesis file (unknown id en-wer-061) throws instead of scoring", () => {
    const text = [
      JSON.stringify({ id: "en-wer-002", transcript: "I do not have chest pain." }),
      JSON.stringify({ id: "en-wer-061", transcript: "I have a cough." }),
    ].join("\n");
    expect(() => parseHypothesesJsonl(text, refIds)).toThrow(/unknown hypothesis id: en-wer-061/);
  });

  it("duplicate hypothesis ids throw", () => {
    const rows = [
      { id: "en-wer-001", transcript: "I have chest pain." },
      { id: "en-wer-001", transcript: "I have chest pain." },
    ];
    expect(() => indexHypotheses(rows, refIds)).toThrow(/duplicate hypothesis id/);
  });

  it("out-of-reference-order hypothesis ids throw", () => {
    const rows = [
      { id: "en-wer-002", transcript: "I do not have chest pain." },
      { id: "en-wer-001", transcript: "I have chest pain." },
    ];
    expect(() => indexHypotheses(rows, refIds)).toThrow(/out of reference order/);
  });

  it("a malformed JSONL line throws with its line number", () => {
    const text = `${JSON.stringify({ id: "en-wer-001", transcript: "I have chest pain." })}\n{not json}\n`;
    expect(() => parseHypothesesJsonl(text, refIds)).toThrow(/line 2: invalid JSON/);
  });

  it("a mixed-languageTag reference document is refused (never pooled)", () => {
    const hiDoc = loadCorpus("scripts-hi.json");
    const doc = { ...enDoc, scripts: [scriptById(enDoc, "en-wer-001"), scriptById(hiDoc, "hi-wer-001")] };
    expect(() => scoreCorpus(doc, [], { bootstrapResamples: 0 })).toThrow(/never pooled/);
  });

  it("CLI: shifted hypothesis file exits non-zero with the integrity error on stderr", () => {
    const dir = mkdtempSync(join(tmpdir(), "wer-scorer-"));
    try {
      const hypPath = join(dir, "shifted.jsonl");
      writeFileSync(hypPath, [
        JSON.stringify({ id: "en-wer-002", transcript: "I do not have chest pain." }),
        JSON.stringify({ id: "en-wer-061", transcript: "shifted row" }),
      ].join("\n") + "\n");
      let caught: any = null;
      try {
        execFileSync(process.execPath, [
          resolve(root, "evaluation/wer/score.mjs"), "score",
          "--ref", join(corpusDir, "scripts-en.json"),
          "--hyp", hypPath,
          "--out", join(dir, "report.json"),
        ], { encoding: "utf8" });
      } catch (error) {
        caught = error;
      }
      expect(caught).not.toBeNull();
      expect(caught.status).toBe(1);
      expect(String(caught.stderr)).toMatch(/unknown hypothesis id: en-wer-061/);
      expect(existsSync(join(dir, "report.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("CLI: a valid run writes the report file and summarises WER/CER/abstentions", () => {
    const dir = mkdtempSync(join(tmpdir(), "wer-scorer-"));
    try {
      const hypPath = join(dir, "hyp.jsonl");
      const outPath = join(dir, "report.json");
      writeFileSync(hypPath, [
        JSON.stringify({ id: "en-wer-001", transcript: "I have chest pain." }),
        JSON.stringify({ id: "en-wer-002", transcript: "" }),
      ].join("\n") + "\n");
      const stdout = execFileSync(process.execPath, [
        resolve(root, "evaluation/wer/score.mjs"), "score",
        "--ref", join(corpusDir, "scripts-en.json"),
        "--hyp", hypPath,
        "--out", outPath,
        "--bootstrap", "10",
      ], { encoding: "utf8" });
      const summary = JSON.parse(stdout);
      expect(summary).toMatchObject({ languageTag: "en", wer: 0, cer: 0, answered: 1, abstained: 59 });
      const report = JSON.parse(readFileSync(outPath, "utf8"));
      expect(report.schemaVersion).toBe("WER-SCORER-1");
      expect(report.normVersion).toBe("wer-norm-v1");
      expect(report.coverage.abstentionsByReason).toMatchObject({ empty_transcript: 1, missing_hypothesis: 58 });
      expect(report.cell.wer.microRate).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
