import type { RedFlagEvidence } from "./types.js";

export type PhraseEvidence = Extract<RedFlagEvidence, { kind: "phrase" }>;

/** Letters, combining marks and digits all belong to a word. Devanagari and Tamil vowel signs are marks. */
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

export interface FoldedText {
  /** NFC-normalised, lower-cased text used for matching. */
  readonly folded: string;
  /** For each folded UTF-16 unit, the start offset of its source grapheme in the original text. */
  readonly starts: readonly number[];
  /** For each folded UTF-16 unit, the end offset of its source grapheme in the original text. */
  readonly ends: readonly number[];
}

/**
 * The one fold used on both sides of a match: NFC, lower case, and final sigma (`ς`) mapped to `σ`. Lower-casing a
 * single capital `Σ` gives `σ`, so the transcript and the phrase must use the same final form.
 */
function foldText(text: string): string {
  return text.normalize("NFC").toLowerCase().replaceAll("ς", "σ");
}

/** Applies the shared fold per grapheme and keeps offsets that point back into the original string. */
export function foldWithOffsets(input: string): FoldedText {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of segmenter.segment(input)) {
    const piece = foldText(segment);
    for (let unit = 0; unit < piece.length; unit += 1) {
      folded += piece.charAt(unit);
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return { folded, starts, ends };
}

/** Folds a phrase from the reviewed pack the same way as the transcript. */
export function foldPhrase(phrase: string): string {
  return foldText(phrase);
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHAR.test(character);
}

/**
 * Finds every occurrence of the reviewed phrases in a transcript. Spaced scripts need whole-word matches. Scripts
 * without word separators match substrings. Each result carries the matched original text and its offsets.
 */
export function findPhraseMatches(
  transcript: string,
  phrases: readonly string[],
  segmentation: "spaces" | "none",
): PhraseEvidence[] {
  const { folded, starts, ends } = foldWithOffsets(transcript);
  const matches: PhraseEvidence[] = [];
  for (const phrase of phrases) {
    const needle = foldPhrase(phrase);
    if (needle.trim().length === 0) {
      continue;
    }
    let from = 0;
    for (;;) {
      const index = folded.indexOf(needle, from);
      if (index < 0) {
        break;
      }
      const last = index + needle.length;
      const before = Array.from(folded.slice(Math.max(0, index - 2), index)).at(-1);
      const after = Array.from(folded.slice(last, last + 2))[0];
      const wholeWord = !isWordCharacter(before) && !isWordCharacter(after);
      if (segmentation === "none" || wholeWord) {
        const start = starts[index];
        const end = ends[last - 1];
        if (start !== undefined && end !== undefined) {
          matches.push({ kind: "phrase", matchedText: transcript.slice(start, end), start, end });
        }
      }
      from = index + 1;
    }
  }
  return matches.sort((left, right) => left.start - right.start);
}
