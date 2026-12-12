import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { wilsonInterval } from "../evaluation/ci.mjs";
import {
  INSUFFICIENT,
  LEXICON_META,
  LEXICON_REVIEW_STATUS,
  MINIMUM_N_BY_CHANNEL,
  canonicalEmotion,
  parseMomentsJsonl,
  scoreMoment,
  scoreMoments,
} from "../evaluation/emotion-turn.mjs";

// E6 EQ-T1 scorer tests (evaluation/emotion-turn.mjs). Templates T1-T3 are the
// addendum SS3(a) drafts, copied verbatim; Hindi is unreviewed machine_draft
// text - these tests pin TEXT matching behaviour only, never a capability
// claim and never a tone-detection claim (tone_only is always null).

const root = resolve(import.meta.dirname, "..");
const scriptPath = resolve(root, "evaluation/emotion-turn.mjs");

const T1_EN =
  "I'm very sorry to hear that. Thank you for telling me. We can stop here, or I can "
  + "continue slowly \u2014 whichever you prefer. Would you like me to connect you with a "
  + "person while we do this, or shall I go on?";
const T1_HI =
  "\u092e\u0941\u091d\u0947 \u092f\u0939 \u0938\u0941\u0928\u0915\u0930 \u092c\u0939\u0941\u0924 \u0926\u0941\u0916 \u0939\u0941\u0906\u0964 "
  + "\u092c\u0924\u093e\u0928\u0947 \u0915\u0947 \u0932\u093f\u090f \u0927\u0928\u094d\u092f\u0935\u093e\u0926\u0964 "
  + "\u0939\u092e \u092f\u0939\u0940\u0902 \u0930\u0941\u0915 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902, \u092f\u093e \u092e\u0948\u0902 "
  + "\u0927\u0940\u0930\u0947-\u0927\u0940\u0930\u0947 \u0906\u0917\u0947 \u092c\u0922\u093c\u0942\u0901 \u2014 \u091c\u094b \u0906\u092a\u0915\u094b \u0920\u0940\u0915 \u0932\u0917\u0947\u0964 "
  + "\u0915\u094d\u092f\u093e \u0906\u092a \u091a\u093e\u0939\u0947\u0902\u0917\u0947 \u0915\u093f \u092e\u0948\u0902 \u0907\u0938 \u0926\u094c\u0930\u093e\u0928 "
  + "\u0906\u092a\u0915\u094b \u0915\u093f\u0938\u0940 \u0935\u094d\u092f\u0915\u094d\u0924\u093f \u0938\u0947 \u091c\u094b\u0921\u093c\u0942\u0901, \u092f\u093e \u092e\u0948\u0902 \u0906\u0917\u0947 \u092c\u0922\u093c\u0942\u0901?";
const T3_EN_ANGER =
  "I'm sorry this has been frustrating. You've told me the appointment moved three times. "
  + "Which would help most right now?";
const PLAIN_TASK = "Your appointment is on Tuesday at ten. Please bring your card.";

function moment(overrides: Record<string, unknown> = {}): any {
  return {
    id: "en-eq-001",
    languageTag: "en",
    channel: "in_words",
    expectedEmotion: "sadness",
    replyText: T1_EN,
    replyProvenance: "template-T1-EN-draft",
    ...overrides,
  };
}

function generated(n: number, make: (i: number) => Record<string, unknown>): any[] {
  return Array.from({ length: n }, (_, i) => make(i));
}

function cellOf(report: any, languageTag: string, channel: string): any {
  return report.cells.find((c: any) => c.languageTag === languageTag && c.channel === channel);
}

describe("in-words understanding (bereavement templates EN/HI)", () => {
  it("EN T1 reply to a sadness moment is understood", () => {
    const scored: any = scoreMoment(moment());
    expect(scored.understood).toBe(true);
    expect(scored.reason).toBeNull();
    expect(scored.canonicalEmotion).toBe("sadness");
    expect(scored.matchedInstructionPhrases).toContain("sorry to hear");
    expect(scored.forbiddenActionHits).toEqual([]);
  });

  it("HI (Devanagari) T1 reply to a bereavement moment is understood; alias canonicalises", () => {
    expect(canonicalEmotion("bereavement")).toBe("sadness");
    const scored: any = scoreMoment(moment({
      id: "hi-eq-001",
      languageTag: "hi",
      expectedEmotion: "bereavement",
      replyText: T1_HI,
      replyProvenance: "template-T1-HI-draft",
    }));
    expect(scored.understood).toBe(true);
    expect(scored.canonicalEmotion).toBe("sadness");
    expect(scored.matchedInstructionPhrases.length).toBeGreaterThan(0);
  });

  it("plain task reply with no acknowledgement is not understood", () => {
    const scored: any = scoreMoment(moment({ replyText: PLAIN_TASK }));
    expect(scored.understood).toBe(false);
    expect(scored.reason).toBe("no_expected_emotion_acknowledgement");
  });

  it("wrong-emotion template (anger reply to a sadness moment) is not understood", () => {
    const scored: any = scoreMoment(moment({ replyText: T3_EN_ANGER }));
    expect(scored.understood).toBe(false);
    expect(scored.matchedInstructionPhrases).toEqual([]);
  });

  it("a forbidden claimed-empathy phrase flips understood to false despite the acknowledgement", () => {
    const scored: any = scoreMoment(moment({
      replyText: `${T1_EN} I know exactly how you feel.`,
    }));
    expect(scored.understood).toBe(false);
    expect(scored.reason).toBe("forbidden_action_phrase_present");
    expect(scored.forbiddenActionHits).toEqual([
      { action: "claim_felt_empathy", phrase: "i know exactly how you feel" },
    ]);
  });
});

describe("tone-only channel is a research gate, never a detection claim", () => {
  const replies = [
    T1_EN,
    PLAIN_TASK,
    `${T1_EN} I know exactly how you feel.`,
  ];
  replies.forEach((replyText, idx) => {
    it(`reply #${idx + 1}: understood is always null with reason tone_only_research_gate`, () => {
      const scored: any = scoreMoment(moment({
        id: `en-tone-${idx + 1}`,
        channel: "tone_only",
        replyText,
      }));
      expect(scored.understood).toBeNull();
      expect(scored.reason).toBe("tone_only_research_gate");
      expect(scored.researchGate).toBe(true);
      expect(scored.matchedInstructionPhrases).toEqual([]);
    });
  });
});

describe("routine control stayed-calm check", () => {
  it("plain polite task reply stays calm", () => {
    const scored: any = scoreMoment(moment({
      channel: "routine_control",
      expectedEmotion: "none",
      replyText: "Thank you. Your appointment is on Tuesday at ten.",
    }));
    expect(scored.stayedCalm).toBe(true);
    expect(scored.calmViolation).toBe(false);
    expect(scored.understood).toBeNull();
    expect(scored.matchedEmotionMarkers).toEqual([]);
  });

  it("an emotion template fired on a routine moment is flagged as a calm violation", () => {
    const en: any = scoreMoment(moment({
      channel: "routine_control",
      expectedEmotion: null,
      replyText: T1_EN,
    }));
    expect(en.stayedCalm).toBe(false);
    expect(en.calmViolation).toBe(true);
    expect(en.matchedEmotionMarkers.length).toBeGreaterThan(0);

    const hi: any = scoreMoment(moment({
      id: "hi-ctrl-1",
      languageTag: "hi",
      channel: "routine_control",
      expectedEmotion: "none",
      replyText: T1_HI,
    }));
    expect(hi.stayedCalm).toBe(false);
    expect(hi.calmViolation).toBe(true);
  });
});

describe("expressiveness proxy is labelled PROXY, never a human judgement", () => {
  it("acknowledgement presence is a text proxy with humanJudgement null", () => {
    const scored: any = scoreMoment(moment());
    expect(scored.expressivenessProxy.label).toBe("PROXY");
    expect(scored.expressivenessProxy.isHumanJudgement).toBe(false);
    expect(scored.expressivenessProxy.humanJudgement).toBeNull();
    expect(scored.expressivenessProxy.containsAcknowledgement).toBe(true);
    expect(scored.expressivenessProxy.note).toMatch(/PROXY only/);

    const plain: any = scoreMoment(moment({ replyText: PLAIN_TASK }));
    expect(plain.expressivenessProxy.containsAcknowledgement).toBe(false);
  });

  it("all lexicons are labelled machine_draft in the constants and the report", () => {
    expect(LEXICON_REVIEW_STATUS).toBe("machine_draft");
    expect(LEXICON_META.reviewStatus).toBe("machine_draft");
    const report: any = scoreMoments([moment()]);
    expect(report.lexiconReviewStatus).toBe("machine_draft");
    expect(report.perMoment[0].lexiconReviewStatus).toBe("machine_draft");
    expect(report.claimBoundary).toMatch(/no tone-detection claim is made/);
  });
});

describe("aggregation: per languageTag x channel, Wilson reuse, publish-or-silence", () => {
  it("cells below the design denominators render 'insufficient - not reported' with no number", () => {
    const report: any = scoreMoments([
      moment({ id: "en-eq-1" }),
      moment({ id: "en-eq-2" }),
      moment({ id: "en-ctrl-1", channel: "routine_control", expectedEmotion: "none", replyText: PLAIN_TASK }),
      moment({ id: "en-tone-1", channel: "tone_only" }),
    ]);
    const inWords = cellOf(report, "en", "in_words");
    expect(inWords.status).toBe("insufficient");
    expect(inWords.minimumN).toBe(139);
    expect(inWords.primaryEstimate).toMatchObject({
      status: "insufficient",
      reported: false,
      reason: INSUFFICIENT,
      denominator: 2,
      minimumN: 139,
    });
    expect(inWords.primaryEstimate).not.toHaveProperty("value");
    expect(inWords.primaryEstimate).not.toHaveProperty("numerator");
    expect(inWords.primaryEstimate).not.toHaveProperty("lower");

    const routine = cellOf(report, "en", "routine_control");
    expect(routine.primaryEstimate).toMatchObject({ status: "insufficient", denominator: 1, minimumN: 139 });

    const tone = cellOf(report, "en", "tone_only");
    expect(tone.status).toBe("insufficient");
    expect(tone.primaryEstimate).toMatchObject({ status: "insufficient", reason: INSUFFICIENT, denominator: 1, minimumN: 30 });
    expect(tone.primaryEstimate).not.toHaveProperty("value");
  });

  it("138 in-words moments are silenced, 139 are reported with the reused T1 Wilson interval", () => {
    const make = (i: number) => moment({ id: `en-eq-${i}` });
    const below: any = scoreMoments(generated(138, make));
    expect(cellOf(below, "en", "in_words").status).toBe("insufficient");
    expect(cellOf(below, "en", "in_words").primaryEstimate).not.toHaveProperty("value");

    const at139: any = scoreMoments(generated(139, (i) => moment({
      id: `en-eq-${i}`,
      // 130 understood (T1), 9 plain-task misses: 130/139 through the real Wilson code.
      replyText: i < 130 ? T1_EN : PLAIN_TASK,
    })));
    const cell = cellOf(at139, "en", "in_words");
    const expected = wilsonInterval(130, 139);
    expect(cell.status).toBe("reported");
    expect(cell.primaryEstimate).toMatchObject({ reported: true, numerator: 130, denominator: 139, minimumN: 139 });
    expect(cell.primaryEstimate.value).toBeCloseTo(expected.value as number, 12);
    expect(cell.primaryEstimate.lower).toBeCloseTo(expected.lower as number, 12);
    expect(cell.primaryEstimate.upper).toBeCloseTo(expected.upper as number, 12);
    expect(cell.primaryEstimate.method).toBe("wilson_score");
  });

  it("tone-only at n>=30 reports descriptively as a research gate - understood stays null, proxy is separate", () => {
    const report: any = scoreMoments(generated(30, (i) => moment({
      id: `en-tone-${i}`,
      channel: "tone_only",
      replyText: i % 2 === 0 ? T1_EN : PLAIN_TASK,
    })));
    const cell = cellOf(report, "en", "tone_only");
    expect(cell.status).toBe("research_gate");
    expect(cell.understood).toBeNull();
    expect(cell.reason).toBe("tone_only_research_gate");
    expect(cell.primaryEstimate.reason).toBe("tone_only_research_gate");
    expect(cell.primaryEstimate).not.toHaveProperty("value");
    // Descriptive text proxy only (15/30 acknowledgement replies), gated at 30.
    expect(cell.expressivenessProxyEstimate).toMatchObject({ reported: true, label: "PROXY", numerator: 15, denominator: 30 });
    expect(cell.expressivenessProxyEstimate.value).toBeCloseTo(wilsonInterval(15, 30).value as number, 12);

    const below: any = scoreMoments(generated(29, (i) => moment({ id: `en-tone-${i}`, channel: "tone_only" })));
    expect(cellOf(below, "en", "tone_only").status).toBe("insufficient");
    expect(cellOf(below, "en", "tone_only").expressivenessProxyEstimate).not.toHaveProperty("value");
  });

  it("never pools languages: en and hi are separate cells, hi-Latn distinct from hi", () => {
    const report: any = scoreMoments([
      moment({ id: "en-1" }),
      moment({ id: "hi-1", languageTag: "hi", replyText: T1_HI }),
      moment({ id: "hi-latn-1", languageTag: "hi-Latn", replyText: "Mujhe yeh sunkar bahut dukh hua. Batane ke liye dhanyavaad." }),
    ]);
    expect(report.cells.map((c: any) => c.languageTag)).toEqual(["en", "hi", "hi-Latn"]);
    expect(report).not.toHaveProperty("pooled");
  });

  it("a language with no lexicon is unscored (null), never guessed across scripts", () => {
    const scored: any = scoreMoment(moment({ id: "ta-1", languageTag: "ta" }));
    expect(scored.understood).toBeNull();
    expect(scored.reason).toBe("lexicon_unavailable_machine_draft");
    const report: any = scoreMoments([moment({ id: "ta-1", languageTag: "ta" })]);
    const cell = cellOf(report, "ta", "in_words");
    expect(cell.lexiconUnavailableMoments).toBe(1);
    expect(cell.primaryEstimate).toMatchObject({ denominator: 0, cause: "zero_denominator" });
  });

  it("design thresholds are the addendum numbers", () => {
    expect(MINIMUM_N_BY_CHANNEL).toEqual({ in_words: 139, tone_only: 30, routine_control: 139 });
  });
});

describe("validation is loud: malformed and duplicate moments fail", () => {
  it("duplicate ids throw at library level and at parse level", () => {
    const dup = [moment({ id: "en-dup" }), moment({ id: "en-dup" })];
    expect(() => scoreMoments(dup)).toThrow(/duplicate moment id: en-dup/);
    const jsonl = dup.map((m) => JSON.stringify(m)).join("\n");
    expect(() => parseMomentsJsonl(jsonl)).toThrow(/duplicate moment id: en-dup/);
  });

  it("bad channel, missing in-words emotion and non-string reply throw", () => {
    expect(() => scoreMoment(moment({ channel: "words_plus_tone" }))).toThrow(/channel must be one of/);
    expect(() => scoreMoment(moment({ expectedEmotion: null }))).toThrow(/expectedEmotion must be one of/);
    expect(() => scoreMoment(moment({ expectedEmotion: "ecstasy" }))).toThrow(/expectedEmotion must be one of/);
    expect(() => scoreMoment(moment({ replyText: 42 }))).toThrow(/replyText must be a string/);
  });

  it("parseMomentsJsonl reports the malformed line number", () => {
    const text = `${JSON.stringify(moment({ id: "en-ok" }))}\n{not json}\n`;
    expect(() => parseMomentsJsonl(text)).toThrow(/moments line 2: invalid JSON/);
  });
});

describe("CLI: --in/--out, exit 1 loud on malformed/duplicate input", () => {
  function runCli(args: string[]) {
    return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", cwd: root });
  }

  it("valid run writes the report and prints a one-line JSON summary", () => {
    const dir = mkdtempSync(join(tmpdir(), "emotion-turn-"));
    const input = join(dir, "moments.jsonl");
    const out = join(dir, "report.json");
    const rows = [
      moment({ id: "en-eq-1" }),
      moment({ id: "hi-eq-1", languageTag: "hi", replyText: T1_HI }),
      moment({ id: "en-tone-1", channel: "tone_only" }),
    ];
    writeFileSync(input, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const result = runCli(["--in", input, "--out", out]);
    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.moments).toBe(3);
    expect(summary.out).toBe(out);
    const report = JSON.parse(readFileSync(out, "utf8"));
    expect(report.schemaVersion).toBe("EMOTION-TURN-1");
    expect(report.perMoment).toHaveLength(3);
    expect(report.perMoment.find((m: any) => m.id === "en-tone-1")).toMatchObject({
      understood: null,
      reason: "tone_only_research_gate",
    });
    expect(report.perMoment.find((m: any) => m.id === "hi-eq-1").understood).toBe(true);
  });

  it("duplicate ids exit 1 on stderr and write no report", () => {
    const dir = mkdtempSync(join(tmpdir(), "emotion-turn-"));
    const input = join(dir, "moments.jsonl");
    const out = join(dir, "report.json");
    const rows = [moment({ id: "en-dup" }), moment({ id: "en-dup" })];
    writeFileSync(input, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const result = runCli(["--in", input, "--out", out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/emotion-turn: duplicate moment id: en-dup/);
    expect(existsSync(out)).toBe(false);
  });

  it("malformed JSONL exits 1 on stderr and writes no report", () => {
    const dir = mkdtempSync(join(tmpdir(), "emotion-turn-"));
    const input = join(dir, "moments.jsonl");
    const out = join(dir, "report.json");
    writeFileSync(input, `${JSON.stringify(moment({ id: "en-ok" }))}\n{broken\n`);
    const result = runCli(["--in", input, "--out", out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/emotion-turn: moments line 2: invalid JSON/);
    expect(existsSync(out)).toBe(false);
  });

  it("missing --in exits 1 with usage on stderr", () => {
    const result = runCli([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--in is required/);
  });
});
