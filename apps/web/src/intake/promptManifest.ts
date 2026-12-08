/**
 * Which pre-generated prompt recordings exist, as `"<bcp47>/<questionId>"`.
 *
 * Prompt audio is generated and clinically reviewed before it is listed here (design
 * D6). A question with no entry is never fetched: the caller asks
 * `promptAudio` for an honest plan instead of requesting a file that is not there,
 * which offline would be a failed request on every question. Empty until the first
 * reviewed recordings land; the file is generated from
 * `apps/web/public/prompts/manifest.json` when that review happens.
 *
 * The key format is the contract, not the URL. `public/prompts/manifest.json`
 * lists `"<tag>/<questionId>"` strings, and both `hasPromptRecording` and
 * `promptAudioUrl` read the same key, so a manifest that gains an entry gains a
 * playable URL in the same change.
 */
export const PROMPT_MANIFEST_VERSION = 1;

/** The manifest key for one recording: `"<bcp47>/<questionId>"`. */
export function promptAudioKey(languageTag: string, questionId: string): string {
  return `${languageTag}/${questionId}`;
}

/** The reviewed recordings that ship with this build. Intentionally empty today. */
export const PROMPT_AUDIO: ReadonlySet<string> = new Set<string>();

/** True when a reviewed recording is listed for this language and question. */
export function hasPromptRecording(
  languageTag: string,
  questionId: string,
  manifest: ReadonlySet<string> = PROMPT_AUDIO,
): boolean {
  return manifest.has(promptAudioKey(languageTag, questionId));
}

/** The URL of a pre-generated prompt recording, or null when none is listed. */
export function promptAudioUrl(
  languageTag: string,
  questionId: string,
  manifest: ReadonlySet<string> = PROMPT_AUDIO,
): string | null {
  return hasPromptRecording(languageTag, questionId, manifest)
    ? `/prompts/${languageTag}/${questionId}.webm`
    : null;
}
