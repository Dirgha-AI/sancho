/**
 * Answer read-back (demo-change #2): after a spoken answer is transcribed, the patient
 * sees what was heard and picks exactly one of three large tap choices. This is the
 * ternary replacement for any score: confirm, didn't-catch (say again), or not sure.
 * Decisions here are pure; the intake machine owns applying them.
 */

/** How many times "didn't catch - say again" may re-prompt before the answer goes to clinician review. */
export const MAX_READBACK_RETRIES = 2;

export const READBACK_CHOICES = ["confirm", "retry", "unsure"] as const;
export type ReadBackChoice = (typeof READBACK_CHOICES)[number];

export type ReadBackOutcome = "confirmed" | "reprompt" | "clinician_review";
export type ReadBackStatus = "pending" | "confirmed" | "clinician_review";
export type ReadBackReason = "not_sure" | "didnt_catch_after_retries";

export interface ReadBackDecision {
  readonly outcome: ReadBackOutcome;
  /** Retries used after this decision (only a retry that re-prompts increments the count). */
  readonly retriesUsed: number;
  readonly reason?: ReadBackReason;
}

export function decideReadBack(retriesUsed: number, choice: ReadBackChoice): ReadBackDecision {
  if (choice === "confirm") return { outcome: "confirmed", retriesUsed };
  if (choice === "unsure") return { outcome: "clinician_review", retriesUsed, reason: "not_sure" };
  if (retriesUsed < MAX_READBACK_RETRIES) return { outcome: "reprompt", retriesUsed: retriesUsed + 1 };
  return { outcome: "clinician_review", retriesUsed, reason: "didnt_catch_after_retries" };
}

/** The slice of an intake answer the mirror needs; tap answers never satisfy this. */
export interface ReadBackAnswerLike {
  readonly inputMode: "button" | "voice";
  readonly transcriptStatus: "none" | "waiting" | "done" | "failed";
  readonly transcriptOriginal?: string;
  readonly readBackStatus?: ReadBackStatus;
}

/**
 * The mirror shows only for a spoken answer whose final transcript is available and
 * which has not already been resolved. Button (tap) answers are deterministic and
 * bypass the mirror entirely; a transcript still waiting or failed shows nothing
 * here because there are no final words to read back.
 */
export function shouldShowReadBackMirror(answer: ReadBackAnswerLike | undefined): boolean {
  return (
    answer !== undefined &&
    answer.inputMode === "voice" &&
    answer.transcriptStatus === "done" &&
    (answer.transcriptOriginal?.trim().length ?? 0) > 0 &&
    answer.readBackStatus !== "confirmed" &&
    answer.readBackStatus !== "clinician_review"
  );
}

export function needsReadBackClinicianReview(answer: ReadBackAnswerLike | undefined): boolean {
  return answer !== undefined && answer.inputMode === "voice" && answer.readBackStatus === "clinician_review";
}

/**
 * An entity span optionally supplied by a transcription provider. Offsets, when
 * present, win; otherwise the span text is located in the transcript. Spans are
 * only ever a visual check cue — they never change the words that are posted.
 */
export interface EntitySpan {
  readonly text: string;
  readonly kind?: "medicine" | "number" | "other";
  readonly start?: number;
  readonly end?: number;
}

export interface HighlightSegment {
  readonly text: string;
  readonly highRisk: boolean;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

const DOSE_PATTERN = /[0-9\u0966-\u096F]+(?:[.,][0-9\u0966-\u096F]+)?(?:\s*(?:mg|mcg|ml|grams?|gm|g|tablets?|goli)(?![\p{L}]))?/giu;

/** The word immediately before a position (skipping spaces), as a start offset, if any. */
function precedingWordStart(transcript: string, before: number): number | undefined {
  let end = before;
  while (end > 0 && transcript[end - 1] === " ") end -= 1;
  let start = end;
  while (start > 0 && !/\s/.test(transcript[start - 1] ?? "")) start -= 1;
  if (start === end) return undefined;
  const word = transcript.slice(start, end);
  return /[\p{L}]/u.test(word) ? start : undefined;
}

function entityRanges(transcript: string, spans: readonly EntitySpan[]): Range[] {
  const ranges: Range[] = [];
  const lower = transcript.toLocaleLowerCase();
  for (const span of spans) {
    if (span.start !== undefined && span.end !== undefined && span.start >= 0 && span.end > span.start && span.end <= transcript.length) {
      ranges.push({ start: span.start, end: span.end });
      continue;
    }
    if (span.text.trim() === "") continue;
    const needle = span.text.toLocaleLowerCase();
    let from = 0;
    for (;;) {
      const found = lower.indexOf(needle, from);
      if (found === -1) break;
      ranges.push({ start: found, end: found + span.text.length });
      from = found + Math.max(1, span.text.length);
    }
  }
  return ranges;
}

function heuristicRanges(transcript: string): Range[] {
  const ranges: Range[] = [];
  for (const match of transcript.matchAll(DOSE_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    const hasUnit = /(mg|mcg|ml|grams?|gm|g|tablets?|goli)\s*$/i.test(match[0].trim());
    // A likely medicine name is the word right before a dose ("paracetamol 500 mg").
    const wordStart = hasUnit ? precedingWordStart(transcript, start) : undefined;
    ranges.push({ start: wordStart ?? start, end });
  }
  return ranges;
}

/**
 * Splits the final transcript into plain and high-risk segments (medicine names,
 * doses and numbers). Provider entity spans are honoured first; otherwise a
 * dose/number heuristic runs. This is visual only: unhighlighted words are NOT
 * implied correct, which is why the mirror carries a plain caveat line.
 * Joining the segment texts always reproduces the transcript exactly.
 */
export function splitHighRiskTranscript(transcript: string, entitySpans: readonly EntitySpan[] = []): HighlightSegment[] {
  if (transcript === "") return [];
  const ranges = [...entityRanges(transcript, entitySpans), ...heuristicRanges(transcript)]
    .filter((range) => range.start >= 0 && range.end > range.start && range.end <= transcript.length)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push(range);
  }
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of merged) {
    if (range.start > cursor) segments.push({ text: transcript.slice(cursor, range.start), highRisk: false });
    segments.push({ text: transcript.slice(range.start, range.end), highRisk: true });
    cursor = range.end;
  }
  if (cursor < transcript.length) segments.push({ text: transcript.slice(cursor), highRisk: false });
  return segments;
}

/** The distinct high-risk token texts, for the mirror's "check medicine names" line. */
export function highRiskTokens(segments: readonly HighlightSegment[]): string[] {
  const tokens: string[] = [];
  for (const segment of segments) {
    const token = segment.text.trim();
    if (segment.highRisk && token !== "" && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}
