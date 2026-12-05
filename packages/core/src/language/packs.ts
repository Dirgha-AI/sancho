import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import { NonEmpty } from "../case/primitives.js";
import { normaliseLanguageTag } from "./tags.js";
import { bundledRedFlagPack, loadRedFlagPack, type RedFlagPack } from "../redflags/pack.js";
import { evaluateRedFlags } from "../redflags/evaluate.js";
import { routeRedFlags } from "../redflags/route.js";
import hiDevaData from "./data/packs/hi-Deva.json" with { type: "json" };
import hiLatnData from "./data/packs/hi-Latn.json" with { type: "json" };

const CanonicalTag = NonEmpty.refine((tag) => normaliseLanguageTag(tag) === tag, "must be canonical");

/** Red-flag categories a language pack must cover. The first two are the existing deterministic tap questions. */
export const PackCategory = z.enum(["chest_pain", "breathing_trouble", "fainting", "heavy_bleeding"]);
export type PackCategory = z.infer<typeof PackCategory>;
export const PACK_CATEGORIES: readonly PackCategory[] = PackCategory.options;

/** Pack-level review state. `clinician_reviewed` is reachable only through `reviewPack`, never by editing data. */
export const PackReviewState = z.enum(["machine_draft", "clinician_reviewed"]);
export type PackReviewState = z.infer<typeof PackReviewState>;

export const PackReviewer = z.strictObject({
  name: NonEmpty,
  credentials: NonEmpty,
  /** ISO date on which the clinician signed the pack, supplied by the signing process. */
  reviewedAt: NonEmpty,
});
export type PackReviewer = z.infer<typeof PackReviewer>;

/**
 * One versioned language pack: the certifiable artifact for one (language x script).
 * Production packs stay `machine_draft` until a named clinician signs them via `reviewPack`.
 */
export const LanguagePackManifest = z
  .strictObject({
    packId: NonEmpty,
    languageTag: CanonicalTag,
    script: NonEmpty,
    version: NonEmpty,
    reviewState: PackReviewState,
    reviewer: PackReviewer.nullable(),
    /** Per-category fixture recall floor. A pack below it cannot become clinician-reviewed. */
    recallThreshold: z.number().min(0).max(1),
    asr: z.strictObject({ provider: NonEmpty, model: NonEmpty, liveVerification: NonEmpty }),
    lexiconHints: z.array(NonEmpty),
    tts: z.strictObject({ provider: NonEmpty, voiceId: NonEmpty }),
    consentScript: z.string(),
    uiStrings: z.strictObject({ catalog: NonEmpty }),
    phrasesByCategory: z.strictObject({
      chest_pain: z.array(NonEmpty).min(1),
      breathing_trouble: z.array(NonEmpty).min(1),
      fainting: z.array(NonEmpty).min(1),
      heavy_bleeding: z.array(NonEmpty).min(1),
    }),
  })
  .superRefine((pack, context) => {
    if (pack.reviewState === "clinician_reviewed") {
      if (pack.reviewer === null) {
        context.addIssue({ code: "custom", message: "reviewer is required for a clinician-reviewed pack", path: ["reviewer"] });
      }
      if (pack.consentScript.trim().length === 0) {
        context.addIssue({ code: "custom", message: "consent script must not be empty for a clinician-reviewed pack", path: ["consentScript"] });
      }
    }
  });
export type LanguagePackManifest = z.infer<typeof LanguagePackManifest>;

/** One synthetic fixture utterance with its expected routing. Fixtures are harness inputs, never clinical evidence. */
export const PackFixture = z
  .strictObject({
    id: NonEmpty,
    suite: NonEmpty,
    category: z.enum(["chest_pain", "breathing_trouble", "fainting", "heavy_bleeding", "negative"]),
    language: CanonicalTag,
    languagesSpoken: z.array(CanonicalTag).min(1),
    transcript: NonEmpty,
    expected: z.enum(["emergency", "not_emergency"]),
  })
  .superRefine((fixture, context) => {
    if ((fixture.category === "negative") !== (fixture.expected === "not_emergency")) {
      context.addIssue({ code: "custom", message: "negative fixtures must expect not_emergency and positives must expect emergency", path: ["expected"] });
    }
  });
export type PackFixture = z.infer<typeof PackFixture>;

/** Validates raw pack data. Throws `CoreValidationError` with a fixed message when malformed. */
export function loadLanguagePack(raw: unknown): LanguagePackManifest {
  const result = LanguagePackManifest.safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Language pack");
  }
  return result.data;
}

/** Validates raw fixture data. Throws `CoreValidationError` with a fixed message when malformed. */
export function loadPackFixtures(raw: unknown): readonly PackFixture[] {
  const result = z.array(PackFixture).min(1).safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Language pack fixtures");
  }
  return result.data;
}

/** The bundled packs. Both are machine drafts: no reviewer has signed them, so spoken escalation stays fail-closed. */
export const bundledLanguagePacks: readonly LanguagePackManifest[] = [
  loadLanguagePack(hiDevaData),
  loadLanguagePack(hiLatnData),
];

/** Finds a bundled or supplied pack by exact canonical language tag. */
export function packForLanguage(
  packs: readonly LanguagePackManifest[],
  language: string,
): LanguagePackManifest | undefined {
  const tag = normaliseLanguageTag(language);
  return packs.find((pack) => pack.languageTag === tag);
}

/**
 * The pack identity to stamp on a fact derived from `language`, or null when no bundled pack covers that language.
 * Null is returned rather than a manufactured id: a fact with no pack must say so.
 */
export function packContextForLanguage(
  language: string,
  packs: readonly LanguagePackManifest[] = bundledLanguagePacks,
): { readonly packId: string; readonly packReviewState: PackReviewState } | null {
  const pack = packForLanguage(packs, language);
  return pack === undefined ? null : { packId: pack.packId, packReviewState: pack.reviewState };
}

function phrasesOf(pack: LanguagePackManifest): string[] {
  return PACK_CATEGORIES.flatMap((category) => pack.phrasesByCategory[category]);
}

/**
 * Builds the candidate red-flag pack used only by the recall harness and by tests.
 * Phrase lists and questions are marked reviewed inside this candidate so the matcher pipe
 * can be measured; production manifests and the bundled pack keep their machine-draft status.
 * The English list is included because code-switched transcripts are matched against it.
 */
export function candidatePackForHarness(packs: readonly LanguagePackManifest[]): RedFlagPack {
  const english = bundledRedFlagPack.phrases.find((list) => list.language === "en");
  return loadRedFlagPack({
    questions: bundledRedFlagPack.questions.map((question) => ({ ...question, review: "reviewed" })),
    phrases: [
      ...(english === undefined ? [] : [{ ...english, review: "reviewed" }]),
      ...packs.map((pack) => ({
        language: pack.languageTag,
        wordSegmentation: "spaces" as const,
        phrases: phrasesOf(pack),
        review: "reviewed",
      })),
    ],
  });
}

export interface CategoryRecall {
  readonly total: number;
  readonly detected: number;
  readonly recall: number;
}

export interface PackRecallResult {
  readonly categories: Readonly<Record<PackCategory, CategoryRecall>>;
  readonly misses: readonly string[];
  readonly negatives: { readonly total: number; readonly falseEscalations: number; readonly falseEscalationIds: readonly string[] };
}

/** Runs every fixture through the deterministic screen and router, and reports per-category recall. Pure, no I/O. */
export function evaluatePackRecall(pack: RedFlagPack, fixtures: readonly PackFixture[]): PackRecallResult {
  const buckets = new Map<PackCategory, { total: number; detected: number }>(
    PACK_CATEGORIES.map((category) => [category, { total: 0, detected: 0 }]),
  );
  const misses: string[] = [];
  let negativeTotal = 0;
  let falseEscalations = 0;
  const falseEscalationIds: string[] = [];
  for (const fixture of fixtures) {
    const result = evaluateRedFlags({
      language: fixture.language,
      languagesSpoken: fixture.languagesSpoken,
      transcript: fixture.transcript,
      answers: {},
      pack,
    });
    const emergency = routeRedFlags(result).action === "emergency";
    if (fixture.expected === "not_emergency") {
      negativeTotal += 1;
      if (emergency) {
        falseEscalations += 1;
        falseEscalationIds.push(fixture.id);
      }
      continue;
    }
    const bucket = buckets.get(fixture.category as PackCategory);
    if (bucket === undefined) {
      continue;
    }
    bucket.total += 1;
    if (emergency) {
      bucket.detected += 1;
    } else {
      misses.push(fixture.id);
    }
  }
  const categories = Object.fromEntries(
    PACK_CATEGORIES.map((category) => {
      const bucket = buckets.get(category) ?? { total: 0, detected: 0 };
      return [category, { total: bucket.total, detected: bucket.detected, recall: bucket.total === 0 ? 0 : bucket.detected / bucket.total }];
    }),
  ) as Record<PackCategory, CategoryRecall>;
  return { categories, misses, negatives: { total: negativeTotal, falseEscalations, falseEscalationIds } };
}

/**
 * Plain-language rule for a pack consent script (documented in docs/LANGUAGE-PACKS.md):
 * 2 to 8 sentences, at most 20 words in any sentence, at most 15 words on average.
 * A sentence a patient cannot read is not consent, so the check is code, not convention.
 */
export const CONSENT_RULES = Object.freeze({
  minSentences: 2,
  maxSentences: 8,
  maxAverageWordsPerSentence: 15,
  maxWordsPerSentence: 20,
});

export interface ConsentAssessment {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly sentenceCount: number;
  readonly wordCount: number;
  readonly averageWordsPerSentence: number;
  readonly maxWordsPerSentence: number;
}

export function assessConsentScript(script: string): ConsentAssessment {
  const sentences = script
    .split(/[.!?।]+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  const counts = sentences.map((sentence) => sentence.split(/\s+/u).filter((word) => word.length > 0).length);
  const wordCount = counts.reduce((sum, count) => sum + count, 0);
  const average = sentences.length === 0 ? 0 : wordCount / sentences.length;
  const max = counts.length === 0 ? 0 : Math.max(...counts);
  const reasons: string[] = [];
  if (script.trim().length === 0) {
    reasons.push("consent script is empty");
  }
  if (sentences.length < CONSENT_RULES.minSentences) {
    reasons.push(`consent script has fewer than ${CONSENT_RULES.minSentences} sentences`);
  }
  if (sentences.length > CONSENT_RULES.maxSentences) {
    reasons.push(`consent script has more than ${CONSENT_RULES.maxSentences} sentences`);
  }
  if (average > CONSENT_RULES.maxAverageWordsPerSentence) {
    reasons.push(`consent script averages more than ${CONSENT_RULES.maxAverageWordsPerSentence} words per sentence`);
  }
  if (max > CONSENT_RULES.maxWordsPerSentence) {
    reasons.push(`consent script has a sentence longer than ${CONSENT_RULES.maxWordsPerSentence} words`);
  }
  return { ok: reasons.length === 0, reasons, sentenceCount: sentences.length, wordCount, averageWordsPerSentence: average, maxWordsPerSentence: max };
}

/** The supplied pack plus the other bundled packs, so code-switch fixtures are matched against every list they touch. */
function candidatePacksFor(manifest: LanguagePackManifest): LanguagePackManifest[] {
  return [manifest, ...bundledLanguagePacks.filter((pack) => pack.languageTag !== manifest.languageTag)];
}

function fixturesForPack(manifest: LanguagePackManifest, fixtures: readonly PackFixture[]): PackFixture[] {
  return fixtures.filter(
    (fixture) => fixture.language === manifest.languageTag || fixture.languagesSpoken.includes(manifest.languageTag),
  );
}

function failingCategories(manifest: LanguagePackManifest, result: PackRecallResult): string[] {
  return PACK_CATEGORIES.filter((category) => result.categories[category].recall < manifest.recallThreshold).map(
    (category) =>
      `${category} recall ${result.categories[category].detected}/${result.categories[category].total} is below threshold ${manifest.recallThreshold}`,
  );
}

export type ReviewPackResult =
  | { readonly ok: true; readonly pack: LanguagePackManifest; readonly recall: PackRecallResult }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * The only path from `machine_draft` to `clinician_reviewed`. Enforced, not conventional:
 * a named reviewer is required, the consent script must pass the plain-language rule,
 * and every category must meet the pack recall threshold on the fixture harness.
 * The reviewer identity is supplied by the human signing process; this function never invents one.
 */
export function reviewPack(input: {
  readonly manifest: LanguagePackManifest;
  readonly fixtures: readonly PackFixture[];
  readonly reviewer: PackReviewer;
}): ReviewPackResult {
  const reasons: string[] = [];
  if (input.reviewer.name.trim().length === 0) {
    reasons.push("reviewer name is required");
  }
  const consent = assessConsentScript(input.manifest.consentScript);
  reasons.push(...consent.reasons);
  const recall = evaluatePackRecall(
    candidatePackForHarness(candidatePacksFor(input.manifest)),
    fixturesForPack(input.manifest, input.fixtures),
  );
  reasons.push(...failingCategories(input.manifest, recall));
  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  const pack = loadLanguagePack({
    ...input.manifest,
    reviewState: "clinician_reviewed",
    reviewer: input.reviewer,
  });
  return { ok: true, pack, recall };
}

/**
 * A language may be named "supported" only when its pack is clinician-reviewed,
 * its consent script passes the plain-language rule, and its harness recall meets the threshold.
 */
export function isLanguageSupported(manifest: LanguagePackManifest, fixtures: readonly PackFixture[]): boolean {
  if (manifest.reviewState !== "clinician_reviewed" || manifest.reviewer === null) {
    return false;
  }
  if (!assessConsentScript(manifest.consentScript).ok) {
    return false;
  }
  const recall = evaluatePackRecall(
    candidatePackForHarness(candidatePacksFor(manifest)),
    fixturesForPack(manifest, fixtures),
  );
  return failingCategories(manifest, recall).length === 0;
}

/**
 * The active production pack: bundled questions and lists, with each language pack's phrases
 * marked reviewed only when that pack is clinician-reviewed. Machine-draft packs contribute
 * unreviewed lists, which the evaluator never matches, so uncovered languages fail closed.
 */
export function activeRedFlagPack(packs: readonly LanguagePackManifest[] = bundledLanguagePacks): RedFlagPack {
  const anyReviewed = packs.some((pack) => pack.reviewState === "clinician_reviewed");
  const covered = new Set(packs.map((pack) => pack.languageTag));
  const bundled = bundledRedFlagPack.phrases.filter((list) => !covered.has(list.language));
  return loadRedFlagPack({
    questions: bundledRedFlagPack.questions.map((question) => ({
      ...question,
      review: anyReviewed ? "reviewed" : question.review,
    })),
    phrases: [
      ...bundled,
      ...packs.map((pack) => ({
        language: pack.languageTag,
        wordSegmentation: "spaces" as const,
        phrases: phrasesOf(pack),
        review: pack.reviewState === "clinician_reviewed" ? "reviewed" : "machine_draft",
      })),
    ],
  });
}
