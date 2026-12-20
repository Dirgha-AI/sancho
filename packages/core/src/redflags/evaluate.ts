import { normaliseLanguageTag } from "../language/tags.js";
import {
  isLanguageReviewed,
  resolvePhraseLanguage,
  reviewedPhraseListsFor,
  type RedFlagPack,
} from "./pack.js";
import { findPhraseMatches, type PhraseEvidence } from "./match.js";
import type { RedFlagAnswer, RedFlagEvidence, RedFlagState } from "./types.js";

export interface RedFlagInput {
  /** Language of the transcript. Normalised before lookup. */
  readonly language: string;
  /**
   * Every language the patient spoke in this case. A transcript is matched against the reviewed phrase lists of its
   * tag, that tag's parents, English and each of these languages, because patients code-switch.
   */
  readonly languagesSpoken?: readonly string[];
  /** Original-language transcript, if one exists. */
  readonly transcript?: string;
  /** Explicit answers keyed by question ID. A missing key means the question was not answered. */
  readonly answers: Readonly<Record<string, RedFlagAnswer>>;
  readonly pack: RedFlagPack;
  /**
   * Canonical locales whose pack content has a signature-verified clinician sign-off for this exact
   * pack. When supplied it is authoritative: only these locales may phrase-match or return
   * `negative_by_explicit_answer`, regardless of the pack's declared `review` flags. Omitted keeps
   * raw pack-flag behaviour for low-level fixtures; production callers always pass this gate.
   */
  readonly reviewedLocales?: readonly string[];
}

export interface RedFlagResult {
  readonly state: RedFlagState;
  readonly evidence: readonly RedFlagEvidence[];
}

/** Removes duplicate phrase matches that two lists found at the same place, and sorts the rest by position. */
function uniquePhraseEvidence(matches: readonly PhraseEvidence[]): PhraseEvidence[] {
  const seen = new Map<string, PhraseEvidence>();
  for (const match of matches) {
    seen.set(`${match.start}:${match.end}`, match);
  }
  return [...seen.values()].sort((left, right) => left.start - right.start);
}

/**
 * Evaluates red flags from already-loaded data. The function is synchronous and performs no I/O, so the caller
 * can act on a triggered result without waiting for any other subsystem.
 *
 * Precedence: any explicit `yes`, or any reviewed phrase in the transcript, returns `triggered`. Only when nothing
 * triggered does the function return `negative_by_explicit_answer`, and only when every question is an explicit `no`
 * and the transcript's language pack is reviewed. Every other input returns `unclear`.
 */
export function evaluateRedFlags(input: RedFlagInput): RedFlagResult {
  const language = normaliseLanguageTag(input.language);
  const evidence: RedFlagEvidence[] = input.pack.questions
    .filter((question) => input.answers[question.id] === "yes")
    .map((question) => ({ kind: "question" as const, questionId: question.id }));

  if (input.transcript !== undefined) {
    const tags = [language, ...(input.languagesSpoken ?? []), "en"];
    const phraseMatches = reviewedPhraseListsFor(input.pack, tags, input.reviewedLocales).flatMap((list) =>
      findPhraseMatches(input.transcript ?? "", list.phrases, list.wordSegmentation),
    );
    evidence.push(...uniquePhraseEvidence(phraseMatches));
  }

  if (evidence.length > 0) {
    return { state: "triggered", evidence };
  }

  const allExplicitNo =
    input.pack.questions.length > 0 && input.pack.questions.every((question) => input.answers[question.id] === "no");
  if (
    allExplicitNo &&
    isLanguageReviewed(input.pack, resolvePhraseLanguage(input.pack, language), input.reviewedLocales)
  ) {
    return { state: "negative_by_explicit_answer", evidence: [] };
  }
  return { state: "unclear", evidence: [] };
}
