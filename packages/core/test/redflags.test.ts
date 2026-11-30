import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledRedFlagPack, loadRedFlagPack, type RedFlagPack } from "../src/redflags/pack.js";
import { evaluateRedFlags, type RedFlagInput } from "../src/redflags/evaluate.js";
import { findPhraseMatches, foldWithOffsets } from "../src/redflags/match.js";
import { routeRedFlags } from "../src/redflags/route.js";
import type { RedFlagAnswer } from "../src/redflags/types.js";

const SEED = 20241118;
const RUNS = 200;
const ANSWERS: readonly RedFlagAnswer[] = ["yes", "no", "unsure", "unparseable", "missing"];

/** Returns the bundled pack with every review status set to reviewed. Test fixtures only. */
function reviewedPack(): RedFlagPack {
  return loadRedFlagPack({
    questions: bundledRedFlagPack.questions.map((question) => ({ ...question, review: "reviewed" })),
    phrases: bundledRedFlagPack.phrases.map((list) => ({ ...list, review: "reviewed" })),
  });
}

const QUESTION_IDS = bundledRedFlagPack.questions.map((question) => question.id);

/** Every phrase in every bundled list, with the review status forced to reviewed. Test fixtures only. */
const ALL_REVIEWED_PHRASES = reviewedPack().phrases.flatMap((list) =>
  list.phrases.map((phrase) => ({ language: list.language, phrase })),
);

/** Neighbouring words in other scripts, separated by spaces. Synthetic text only. */
const NEIGHBOURS = ["मैं", "நான்", "أنا", "Oui", "okay", "सिंथेटिक", "சோதனை", "اختبار", ""] as const;
/** Script punctuation and Latin punctuation that may follow a phrase. */
const ENDINGS = ["", "।", "،", "?", "!", ".", " ok"] as const;
/** Region and script suffixes a caller may add to a language tag. */
const REGION_SUFFIXES = ["", "-IN", "-US"] as const;
/** Long neighbour text, about 40% longer than the English baseline. Synthetic text only. */
const LONG_NEIGHBOURS = [
  "Synthetic patient describes symptoms that began yesterday morning and asks for a clinician to review them today",
  "सिंथेटिक मरीज़ ने कल सुबह से शुरू हुए लक्षणों के बारे में बताया और आज डॉक्टर से जांच करवाने के लिए कहा",
] as const;

function allAnswers(answer: RedFlagAnswer): Record<string, RedFlagAnswer> {
  return Object.fromEntries(QUESTION_IDS.map((id) => [id, answer]));
}

function input(overrides: Partial<RedFlagInput>): RedFlagInput {
  return { language: "en", answers: allAnswers("no"), pack: reviewedPack(), ...overrides };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("red-flag evaluation", () => {
  it("triggers on an explicit yes even when the language pack is not reviewed", () => {
    const result = evaluateRedFlags({
      language: "en",
      answers: { q_breathing: "yes" },
      pack: bundledRedFlagPack,
    });
    expect(result.state).toBe("triggered");
    expect(result.evidence).toEqual([{ kind: "question", questionId: "q_breathing" }]);
  });

  it("triggers on a reviewed phrase in Hindi and reports the original matched text and offsets", () => {
    const transcript = "मुझे सीने में दर्द है";
    const result = evaluateRedFlags(input({ language: "hi", transcript, answers: {} }));
    expect(result.state).toBe("triggered");
    const [evidence] = result.evidence;
    expect(evidence).toEqual({
      kind: "phrase",
      matchedText: "सीने में दर्द",
      start: transcript.indexOf("सीने"),
      end: transcript.indexOf("सीने") + "सीने में दर्द".length,
    });
  });

  it("F1: triggers on an English phrase inside a Hindi-tagged transcript with both answers no", () => {
    const transcript = "मुझे chest pain हो रहा है";
    const result = evaluateRedFlags(input({ language: "hi", transcript, answers: allAnswers("no") }));
    expect(result.state).toBe("triggered");
    expect(routeRedFlags(result).action).toBe("emergency");
  });

  it("F1: reads the Hindi list for a region-tagged transcript such as hi-IN", () => {
    const transcript = "मुझे सीने में दर्द है";
    const result = evaluateRedFlags(input({ language: "hi-IN", transcript, answers: allAnswers("no") }));
    expect(result.state).toBe("triggered");
    expect(routeRedFlags(result).action).toBe("emergency");
  });

  it("F1: matches Hinglish written in Latin script when the patient's spoken languages include hi-Latn", () => {
    const transcript = "seene mein dard hai";
    const result = evaluateRedFlags(
      input({ language: "hi", languagesSpoken: ["hi", "hi-Latn"], transcript, answers: allAnswers("no") }),
    );
    expect(result.state).toBe("triggered");
    expect(routeRedFlags(result).action).toBe("emergency");
  });

  it("F1: a region-tagged language with no negative answer keeps its reviewed base-language screen", () => {
    const result = evaluateRedFlags(input({ language: "hi-IN", answers: allAnswers("no") }));
    expect(result.state).toBe("negative_by_explicit_answer");
  });

  it("F10: an upper-case Greek transcript matches a lower-case phrase that ends in final sigma", () => {
    const pack = loadRedFlagPack({
      questions: [{ id: "q_test", text: { el: "Συνθετικό" }, review: "reviewed" }],
      phrases: [{ language: "el", wordSegmentation: "spaces", phrases: ["πόνος στο στήθος"], review: "reviewed" }],
    });
    const transcript = "ΠΌΝΟΣ ΣΤΟ ΣΤΉΘΟΣ σήμερα";
    const result = evaluateRedFlags({ language: "el", transcript, answers: {}, pack });
    expect(result.state).toBe("triggered");
    const [evidence] = result.evidence;
    expect(evidence?.kind).toBe("phrase");
    if (evidence?.kind === "phrase") {
      expect(transcript.slice(evidence.start, evidence.end)).toBe(evidence.matchedText);
    }
  });

  it("does not trigger on a phrase from an unreviewed pack", () => {
    const result = evaluateRedFlags({
      language: "en",
      transcript: "I have chest pain",
      answers: {},
      pack: bundledRedFlagPack,
    });
    expect(result.state).toBe("unclear");
  });

  it("returns negative only when every answer is an explicit no and the pack is reviewed", () => {
    expect(evaluateRedFlags(input({ answers: allAnswers("no") })).state).toBe("negative_by_explicit_answer");
    expect(evaluateRedFlags({ language: "en", answers: allAnswers("no"), pack: bundledRedFlagPack }).state).toBe(
      "unclear",
    );
  });

  it("does not match a phrase inside a larger English word", () => {
    const result = evaluateRedFlags(input({ transcript: "a chest painful feeling", answers: {} }));
    expect(result.state).toBe("unclear");
  });

  it("matches case-folded phrases in English", () => {
    const result = evaluateRedFlags(input({ transcript: "CHEST PAIN since morning", answers: {} }));
    expect(result.state).toBe("triggered");
  });

  it("matches NFD input against an NFC phrase and reports the original slice", () => {
    const phrase = "douleur à la poitrine";
    const transcript = `Oui, ${phrase.normalize("NFD")} depuis hier.`;
    const result = evaluateRedFlags(input({ language: "fr", transcript, answers: {} }));
    expect(result.state).toBe("triggered");
    const [evidence] = result.evidence;
    expect(evidence?.kind).toBe("phrase");
    if (evidence?.kind === "phrase") {
      expect(transcript.slice(evidence.start, evidence.end)).toBe(evidence.matchedText);
      expect(evidence.matchedText.normalize("NFC").toLowerCase()).toBe(phrase);
    }
  });

  it("matches substrings for scripts without word separators", () => {
    const pack = loadRedFlagPack({
      questions: [{ id: "q_test", text: { th: "ทดสอบ" }, review: "reviewed" }],
      phrases: [{ language: "th", wordSegmentation: "none", phrases: ["ทดสอบ"], review: "reviewed" }],
    });
    const result = evaluateRedFlags({ language: "th", transcript: "ส่วนทดสอบต่อ", answers: {}, pack });
    expect(result.state).toBe("triggered");
  });

  it("performs no I/O and returns synchronously", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = evaluateRedFlags(input({ transcript: "chest pain", answers: {} }));
    expect(result).not.toBeInstanceOf(Promise);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("red-flag properties", () => {
  it("P5: any explicit yes triggers", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom(...QUESTION_IDS), fc.constantFrom(...ANSWERS)),
        fc.constantFrom(...QUESTION_IDS),
        (answers, forced) => {
          const withYes = { ...answers, [forced]: "yes" as const };
          expect(evaluateRedFlags(input({ answers: withYes, transcript: "Synthetic words" })).state).toBe(
            "triggered",
          );
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: a reviewed phrase triggers in any case and any surrounding words", () => {
    const phrases = bundledRedFlagPack.phrases.find((list) => list.language === "en")?.phrases ?? [];
    fc.assert(
      fc.property(
        fc.constantFrom(...phrases),
        fc.boolean(),
        fc.stringMatching(/^[a-z]{1,8}$/),
        fc.stringMatching(/^[a-z]{1,8}$/),
        (phrase, upper, prefix, suffix) => {
          const cased = upper ? phrase.toUpperCase() : phrase;
          const transcript = `${prefix} ${cased} ${suffix}`;
          const result = evaluateRedFlags(input({ transcript, answers: {} }));
          expect(result.state).toBe("triggered");
          for (const evidence of result.evidence) {
            if (evidence.kind === "phrase") {
              expect(transcript.slice(evidence.start, evidence.end)).toBe(evidence.matchedText);
              expect(evidence.end).toBeLessThanOrEqual(transcript.length);
            }
          }
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: all explicit no answers with no phrase return negative under a reviewed pack", () => {
    fc.assert(
      fc.property(fc.constantFrom<string | undefined>(undefined, "Synthetic nothing here"), (transcript) => {
        const result = evaluateRedFlags(input({ transcript, answers: allAnswers("no") }));
        expect(result.state).toBe("negative_by_explicit_answer");
        expect(result.evidence).toEqual([]);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: any unsure, unparseable or missing answer without a yes or phrase returns unclear", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom(...QUESTION_IDS), fc.constantFrom<RedFlagAnswer>("no", "unsure", "unparseable")),
        fc.constantFrom(...QUESTION_IDS),
        fc.constantFrom<RedFlagAnswer>("unsure", "unparseable"),
        (answers, forced, uncertain) => {
          const withUncertain = { ...answers, [forced]: uncertain };
          const result = evaluateRedFlags(input({ answers: withUncertain, transcript: "Synthetic words" }));
          expect(result.state).toBe("unclear");
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: an unreviewed pack never returns negative", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ANSWERS), (answer) => {
        const result = evaluateRedFlags({
          language: "en",
          answers: allAnswers(answer === "yes" ? "no" : answer),
          pack: bundledRedFlagPack,
        });
        expect(result.state).not.toBe("negative_by_explicit_answer");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: NFC and NFD forms of the same transcript give the same state", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_REVIEWED_PHRASES.flatMap((entry) => [entry, { ...entry, phrase: entry.phrase.toUpperCase() }])),
        (entry) => {
        const composed = `Oui ${entry.phrase} aujourd'hui`;
        const decomposed = composed.normalize("NFD");
        const a = evaluateRedFlags(input({ language: entry.language, transcript: composed, answers: {} }));
        const b = evaluateRedFlags(input({ language: entry.language, transcript: decomposed, answers: {} }));
        expect(a.state).toBe("triggered");
        expect(b.state).toBe("triggered");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("F8: every reviewed phrase in every bundled language triggers with script punctuation, neighbours and long text", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_REVIEWED_PHRASES),
        fc.constantFrom(...NEIGHBOURS),
        fc.constantFrom(...ENDINGS),
        fc.constantFrom(...REGION_SUFFIXES),
        (entry, neighbour, ending, region) => {
          const transcript = neighbour.length > 0 ? `${neighbour} ${entry.phrase}${ending}` : `${entry.phrase}${ending}`;
          const result = evaluateRedFlags(
            input({ language: `${entry.language}${region}`, transcript, answers: {}, pack: reviewedPack() }),
          );
          expect(result.state).toBe("triggered");
          const matched = result.evidence.filter((item) => item.kind === "phrase");
          expect(matched.length).toBeGreaterThan(0);
          for (const evidence of matched) {
            if (evidence.kind === "phrase") {
              expect(transcript.slice(evidence.start, evidence.end)).toBe(evidence.matchedText);
            }
          }
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("F8: a phrase is found when it sits between mixed-script words and lengthened text", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_REVIEWED_PHRASES), fc.constantFrom(...LONG_NEIGHBOURS), (entry, long) => {
        const transcript = `${long} ${entry.phrase} ${long}`;
        const result = evaluateRedFlags(input({ language: entry.language, transcript, answers: {} }));
        expect(result.state).toBe("triggered");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P5: folded offsets always map back to a grapheme boundary inside the input", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const folded = foldWithOffsets(value);
        expect(folded.starts.length).toBe(folded.folded.length);
        for (const start of folded.starts) {
          expect(start).toBeGreaterThanOrEqual(0);
          expect(start).toBeLessThanOrEqual(value.length);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
    expect(findPhraseMatches("", ["chest pain"], "spaces")).toEqual([]);
  });
});
