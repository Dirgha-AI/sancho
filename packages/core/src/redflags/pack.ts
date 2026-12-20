import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import { normaliseLanguageTag, parentTag } from "../language/tags.js";
import { ReviewStatus } from "../language/registry.js";
import { NonEmpty } from "../case/primitives.js";
import redFlagData from "./data/red-flags.json" with { type: "json" };

const CanonicalTag = NonEmpty.refine((tag) => normaliseLanguageTag(tag) === tag, "must be canonical");

export const RedFlagQuestion = z.strictObject({
  id: NonEmpty,
  /** Question text keyed by canonical language tag. */
  text: z.record(CanonicalTag, NonEmpty),
  review: ReviewStatus,
});
export type RedFlagQuestion = z.infer<typeof RedFlagQuestion>;

export const RedFlagPhraseList = z.strictObject({
  language: CanonicalTag,
  /** `spaces` requires whole-word matches. `none` (for example Thai or Japanese) matches substrings. */
  wordSegmentation: z.enum(["spaces", "none"]),
  phrases: z.array(NonEmpty).min(1),
  review: ReviewStatus,
});
export type RedFlagPhraseList = z.infer<typeof RedFlagPhraseList>;

export const RedFlagPackSchema = z
  .strictObject({
    questions: z.array(RedFlagQuestion).min(1),
    phrases: z.array(RedFlagPhraseList),
  })
  .superRefine((pack, context) => {
    const questionIds = new Set<string>();
    pack.questions.forEach((question, index) => {
      if (questionIds.has(question.id)) {
        context.addIssue({ code: "custom", message: "duplicate question id", path: ["questions", index, "id"] });
      }
      questionIds.add(question.id);
    });
    const languages = new Set<string>();
    pack.phrases.forEach((list, index) => {
      if (languages.has(list.language)) {
        context.addIssue({ code: "custom", message: "duplicate phrase language", path: ["phrases", index] });
      }
      languages.add(list.language);
    });
  });

export type RedFlagPack = z.infer<typeof RedFlagPackSchema>;

/**
 * Validates raw red-flag data. Throws `CoreValidationError` with a fixed message when the data is malformed.
 */
export function loadRedFlagPack(raw: unknown): RedFlagPack {
  const result = RedFlagPackSchema.safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Red-flag pack");
  }
  return result.data;
}

/**
 * A language's red-flag screen counts as reviewed only when its phrase list is reviewed and every question has
 * reviewed text in that language. Any other state is treated as an unreviewed pack.
 *
 * When `reviewedLocales` is supplied, it is the authoritative sign-off set derived from persisted,
 * signature-verified clinician review records: only listed locales count as reviewed, regardless of the
 * pack's declared `review` flags. Production callers pass this gate; omitting it keeps the raw pack-flag
 * behaviour used by low-level unit fixtures.
 */
export function isLanguageReviewed(
  pack: RedFlagPack,
  language: string,
  reviewedLocales?: readonly string[],
): boolean {
  const phraseList = pack.phrases.find((list) => list.language === language);
  if (phraseList === undefined) {
    return false;
  }
  if (reviewedLocales !== undefined) {
    const approved = new Set(reviewedLocales.map((tag) => normaliseLanguageTag(tag)));
    return approved.has(language) && pack.questions.every((question) => question.text[language] !== undefined);
  }
  if (phraseList.review !== "reviewed") {
    return false;
  }
  return pack.questions.every(
    (question) => question.review === "reviewed" && question.text[language] !== undefined,
  );
}

/** Returns the phrase list for a language, matching the canonical tag exactly. Parent tags are not used. */
export function phraseListFor(pack: RedFlagPack, language: string): RedFlagPhraseList | undefined {
  return pack.phrases.find((list) => list.language === language);
}

/**
 * Returns the tag itself, then each parent tag (region, then script), that has a phrase list. The first match wins,
 * so `hi-IN` resolves to `hi`. When no tag has a list, the normalised input is returned.
 */
export function resolvePhraseLanguage(pack: RedFlagPack, tag: string): string {
  const normalised = normaliseLanguageTag(tag);
  let candidate: string | undefined = normalised;
  while (candidate !== undefined) {
    if (phraseListFor(pack, candidate) !== undefined) {
      return candidate;
    }
    candidate = parentTag(candidate);
  }
  return normalised;
}

/**
 * Returns every reviewed phrase list a transcript is matched against. For each tag, the list includes the exact tag,
 * each parent tag (so a Hindi-tagged transcript also reads the `hi` base list) and English. Unreviewed lists are
 * never returned.
 */
export function reviewedPhraseListsFor(
  pack: RedFlagPack,
  tags: readonly string[],
  reviewedLocales?: readonly string[],
): RedFlagPhraseList[] {
  const gate = reviewedLocales === undefined ? undefined : new Set(reviewedLocales.map((tag) => normaliseLanguageTag(tag)));
  const selected = new Set<RedFlagPhraseList>();
  for (const tag of tags) {
    let candidate: string | undefined = normaliseLanguageTag(tag);
    while (candidate !== undefined) {
      const list = phraseListFor(pack, candidate);
      const enabled = list !== undefined && (gate === undefined ? list.review === "reviewed" : gate.has(list.language));
      if (list !== undefined && enabled) {
        selected.add(list);
      }
      candidate = parentTag(candidate);
    }
  }
  return [...selected];
}

/** The reviewed-status pack bundled with the package. Machine drafts keep clinical content disabled. */
export const bundledRedFlagPack: RedFlagPack = loadRedFlagPack(redFlagData);
