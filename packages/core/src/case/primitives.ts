import { z } from "zod";

/** A string with at least one non-space character. */
export const NonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be blank");

/** RFC 4122 version 4 UUID, the only ID form the package generates. */
export const UuidV4 = z.uuid({ version: "v4" });

export const IsoInstant = z.iso.datetime();

/** Where a fact came from. Model output is always a draft that keeps one of these sources. */
export const FactSource = z.enum(["patient_audio", "patient_text", "caregiver", "ocr_candidate", "clinician"]);
export type FactSource = z.infer<typeof FactSource>;

/** Sources whose facts must keep the original-language text beside any translation. */
export const SOURCES_REQUIRING_ORIGINAL_TEXT: readonly FactSource[] = [
  "patient_audio",
  "patient_text",
  "caregiver",
  "ocr_candidate",
];

/** Label on every item the model produced. */
export const AI_DRAFT_LABEL = "AI-drafted" as const;

/**
 * Fact keys that would present clinical judgement. The app never diagnoses, so no fact may use these names, in any
 * letter case. Clinician and model facts both pass through this check.
 */
export const FORBIDDEN_FACT_KEYS: ReadonlySet<string> = new Set([
  "assessment",
  "diagnosis",
  "diagnoses",
  "impression",
  "differential",
  "plan",
  "triage",
  "urgency",
]);

/** True when a fact key names clinical judgement and must be rejected. */
export function isForbiddenFactKey(key: string): boolean {
  return FORBIDDEN_FACT_KEYS.has(key.trim().toLowerCase());
}
