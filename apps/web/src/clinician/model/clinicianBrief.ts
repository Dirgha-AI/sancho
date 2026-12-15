/**
 * Audio-brief segment builder for one inbox case (PR1).
 *
 * Allowlist builder: it reads only the named fields below and builds
 * segments solely from those stored field values plus fixed state
 * sentences for the four known red-flag states. Any other field present
 * on the input object is ignored and can never appear in a segment.
 * The patient-words segment quotes the stored patient field verbatim;
 * nothing is paraphrased or generated from it.
 */

export type BriefSegmentKind =
  | "patientWords"
  | "redflag"
  | "confirmed"
  | "uncertain"
  | "questions";

export interface BriefSegment {
  readonly kind: BriefSegmentKind;
  readonly text: string;
}

export interface BriefFactLike {
  readonly reviewStatus?: string;
  readonly confirmed?: boolean;
}

export interface BriefCaseLike {
  /** The patient's exact stored words. Quoted verbatim, never paraphrased. */
  readonly transcriptOriginal?: string;
  readonly redFlagState?: string;
  readonly facts?: readonly BriefFactLike[];
  /** Unknown keys stored on the case, listed as-is. */
  readonly unknowns?: readonly string[];
  /** Stored contradiction questions, quoted verbatim. */
  readonly contradictions?: readonly string[];
}

const RED_FLAG_SENTENCES: Readonly<Record<string, string>> = {
  triggered: "Warning sign answered yes.",
  unclear: "Warning signs unclear.",
  negative_by_explicit_answer: "Explicit No answers recorded for warning signs.",
  not_screened: "Warning signs not asked.",
};

const RED_FLAG_LABELS: Readonly<Record<string, string>> = {
  triggered: "Emergency signs",
  unclear: "Needs doctor review",
  negative_by_explicit_answer: "No emergency signs",
  not_screened: "Not screened yet",
};

/** Short plain label for a stored red-flag state, safe for queue chips. */
export function redFlagStateLabel(state: string | undefined): string {
  if (state === undefined || state === "") return RED_FLAG_LABELS.not_screened!;
  return RED_FLAG_LABELS[state] ?? state.replaceAll("_", " ");
}

function verbatimJoin(items: readonly string[] | undefined): string | null {
  if (items === undefined) return null;
  const kept = items.filter(
    (item) => typeof item === "string" && item.trim().length > 0,
  );
  return kept.length === 0 ? null : kept.join("; ");
}

function confirmedCount(facts: readonly BriefFactLike[]): {
  readonly confirmed: number;
  readonly total: number;
} {
  let confirmed = 0;
  for (const fact of facts) {
    if (
      fact.reviewStatus === "confirmed" ||
      fact.reviewStatus === "edited" ||
      fact.confirmed === true
    ) {
      confirmed += 1;
    }
  }
  return { confirmed, total: facts.length };
}

/**
 * Builds the ordered brief segments for one case:
 * patientWords, redflag, confirmed, uncertain, questions.
 * Empty sources omit their segment, except confirmed, which always
 * reports its count over the stored fact list (0 of 0 when there are none).
 */
export function buildCaseBrief(caseLike: BriefCaseLike): BriefSegment[] {
  const segments: BriefSegment[] = [];

  const patientWords = caseLike.transcriptOriginal?.trim() ?? "";
  if (patientWords.length > 0) {
    segments.push({ kind: "patientWords", text: patientWords });
  }

  const redFlagState = caseLike.redFlagState ?? "";
  const redFlagSentence = RED_FLAG_SENTENCES[redFlagState];
  if (redFlagSentence !== undefined) {
    segments.push({ kind: "redflag", text: redFlagSentence });
  }

  const { confirmed, total } = confirmedCount(caseLike.facts ?? []);
  segments.push({
    kind: "confirmed",
    text: `Facts confirmed: ${confirmed} of ${total}.`,
  });

  const uncertain = verbatimJoin(caseLike.unknowns);
  if (uncertain !== null) {
    segments.push({ kind: "uncertain", text: uncertain });
  }

  const questions = verbatimJoin(caseLike.contradictions);
  if (questions !== null) {
    segments.push({ kind: "questions", text: questions });
  }

  return segments;
}
