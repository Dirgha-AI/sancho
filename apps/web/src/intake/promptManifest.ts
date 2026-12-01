/**
 * Which pre-generated prompt recordings exist, as `"<bcp47>/<questionId>"`.
 *
 * Prompt audio is generated and clinically reviewed before it is listed here (design
 * D6). A question with no entry is spoken by the on-device TTS fallback instead of
 * fetching a file that is not there — which, offline, would be a failed request on
 * every question. Empty until the first reviewed recordings land.
 */
export const PROMPT_AUDIO: ReadonlySet<string> = new Set<string>();

/** The URL of a pre-generated prompt recording, or null when none is listed. */
export function promptAudioUrl(languageTag: string, questionId: string): string | null {
  return PROMPT_AUDIO.has(`${languageTag}/${questionId}`)
    ? `/prompts/${languageTag}/${questionId}.webm`
    : null;
}
