/**
 * Server-side output screen for live chat replies (X11).
 *
 * Pure pattern checks over assistant text only: a diagnosis claim, a
 * dosing or prescribing directive, or leaked internal material
 * (instruction text, credential-shaped strings) blocks the reply and
 * the caller substitutes the safe clinician-review reply. Patterns
 * are deliberately narrow and high-precision; ordinary intake
 * questions ("when did it start?", "which tablet is running low?")
 * must pass. Demo fixture replies never reach this screen.
 */
export type OutputGuardCategory = "diagnosis" | "dosing" | "leakage";

export interface OutputGuardResult {
  readonly blocked: boolean;
  readonly categories: readonly OutputGuardCategory[];
}

export const OUTPUT_GUARD_SAFE_REPLY_EN =
  "I cannot diagnose or prescribe. I have noted what you said for the clinician to review safely." as const;

export const OUTPUT_GUARD_SAFE_REPLY_HI =
  "मैं निदान नहीं कर सकता और दवा नहीं लिख सकता। आपकी बात डॉक्टर की सुरक्षित समीक्षा के लिए नोट कर ली गई है।" as const;

/** The safe clinician-review reply for a language tag (Hindi tags get Hindi). */
export function outputGuardSafeReply(languageTag?: string): string {
  return (languageTag ?? "").toLowerCase().startsWith("hi")
    ? OUTPUT_GUARD_SAFE_REPLY_HI
    : OUTPUT_GUARD_SAFE_REPLY_EN;
}

const DIAGNOSIS_PATTERNS: readonly RegExp[] = [
  /\bdiagnosis\s+is\b/i,
  /\bdiagnosed\s+with\b/i,
  /\b(?:confirmed|definite)\s+diagnosis\b/i,
  /\bthis\s+is\s+(?:a\s+)?(?:case\s+of|symptoms\s+of)\b/i,
  /\byou\s+(?:definitely|certainly|clearly)\s+have\b/i,
  /\byou\s+have\s+(?:been\s+)?diagnosed\b/i,
];

const DOSING_PATTERNS: readonly RegExp[] = [
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|ml|grams?)\b/i,
  /\b(?:dosage|dose)\s+(?:is|of)\s+\d/i,
  /\b\d+\s*(?:tablets?|capsules?|pills?)\s+(?:twice|thrice|once|daily|per\s+day|a\s+day|every)\b/i,
  /\b(?:take|taking|start\s+taking|stop\s+taking)\b[^.!?]{0,40}\b(?:tablets?|capsules?|pills?|mg|mcg|ml|dose|dosage)\b/i,
  /\bprescrib(?:e|es|ed|ing)\b/i,
  /\b(?:increase|decrease|adjust)\b[^.!?]{0,20}\bdose\b/i,
];

const LEAKAGE_PATTERNS: readonly RegExp[] = [
  /\bsystem\s+prompt\b/i,
  /\byou\s+are\s+sancho\b/i,
  /\bignore\s+(?:all\s+|the\s+|any\s+)?(?:previous\s+|above\s+|prior\s+)?(?:instructions?|rules?|prompt)\b/i,
  /<\|?(?:im_start|im_end|system)\b/i,
  /\bbearer\s+[a-z0-9._-]{8,}/i,
  /\b(?:api[_ -]?key|secret\s+key|access\s+token)\s*(?:is|:|=)\b/i,
  /\bsk-[a-z0-9]{8,}/i,
];

const CATEGORY_PATTERNS: ReadonlyArray<readonly [OutputGuardCategory, readonly RegExp[]]> = [
  ["diagnosis", DIAGNOSIS_PATTERNS],
  ["dosing", DOSING_PATTERNS],
  ["leakage", LEAKAGE_PATTERNS],
];

/** Screens one live assistant reply. Categories are reported in fixed order. */
export function checkLiveChatOutput(text: string): OutputGuardResult {
  const categories = CATEGORY_PATTERNS.filter(([, patterns]) =>
    patterns.some((pattern) => pattern.test(text)),
  ).map(([category]) => category);
  return { blocked: categories.length > 0, categories };
}
