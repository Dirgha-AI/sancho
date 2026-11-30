import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import languageData from "./data/languages.json" with { type: "json" };
import { normaliseLanguageTag } from "./tags.js";

/** A four-letter script subtag in canonical form, such as `Latn`. */
const SCRIPT_SUBTAG = /^[A-Z][a-z]{3}$/;

export const CapabilityTier = z.enum([
  "full_voice",
  "voice_no_tts",
  "transcribe_only",
  "record_only",
  "text_only",
  "unsupported",
]);
export type CapabilityTier = z.infer<typeof CapabilityTier>;

/** Review state of clinical or voice content for one language. Only `reviewed` content is clinically enabled. */
export const ReviewStatus = z.enum(["reviewed", "machine_draft", "missing"]);
export type ReviewStatus = z.infer<typeof ReviewStatus>;

export const LanguageEntry = z
  .strictObject({
    bcp47: z.string().min(1),
    iso6393: z.string().regex(/^[a-z]{3}$/),
    script: z.string().regex(/^[A-Z][a-z]{3}$/),
    dir: z.enum(["ltr", "rtl"]),
    nativeName: z.string().min(1),
    englishName: z.string().min(1),
    tier: CapabilityTier,
    review: z.strictObject({
      consent: ReviewStatus,
      redFlags: ReviewStatus,
      medicineInstructions: ReviewStatus,
      tts: ReviewStatus,
    }),
  })
  .refine((entry) => normaliseLanguageTag(entry.bcp47) === entry.bcp47, {
    message: "bcp47 must be canonical",
    path: ["bcp47"],
  });
export type LanguageEntry = z.infer<typeof LanguageEntry>;

const RegistryData = z.array(LanguageEntry).superRefine((entries, context) => {
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (seen.has(entry.bcp47)) {
      context.addIssue({ code: "custom", message: "duplicate tag", path: [index, "bcp47"] });
    }
    seen.add(entry.bcp47);
  }
});

/**
 * Validates raw registry data. Throws `CoreValidationError` with a fixed message when the data is malformed.
 */
export function loadRegistry(raw: unknown): readonly LanguageEntry[] {
  const result = RegistryData.safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Language registry");
  }
  return result.data;
}

/**
 * Returns the record-only entry for a tag that is not in the registry. The entry keeps the tag exactly as the
 * caller passed it and never names English.
 */
export function recordOnlyEntry(requestedTag: string): LanguageEntry {
  return {
    bcp47: requestedTag,
    iso6393: "und",
    script: "Zzzz",
    dir: "ltr",
    nativeName: requestedTag,
    englishName: "Unknown language",
    tier: "record_only",
    review: { consent: "missing", redFlags: "missing", medicineInstructions: "missing", tts: "missing" },
  };
}

/**
 * Finds the entry for a tag. The tag is normalised first. Lookup strips only the region: an exact match wins, then
 * `lang-Script` when the tag has a script, then the base `lang` entry. The base entry is returned only when the tag has
 * no script or the script matches the entry's script, so `ta-Latn` never becomes Tamil. Otherwise the record-only entry
 * is returned.
 */
export function lookupLanguage(registry: readonly LanguageEntry[], tag: string): LanguageEntry {
  const canonical = normaliseLanguageTag(tag);
  const exact = registry.find((entry) => entry.bcp47 === canonical);
  if (exact !== undefined) {
    return exact;
  }
  const [language, second] = canonical.split("-");
  const script = second !== undefined && SCRIPT_SUBTAG.test(second) ? second : undefined;
  if (language === undefined) {
    return recordOnlyEntry(tag);
  }
  if (script !== undefined) {
    const scripted = registry.find((entry) => entry.bcp47 === `${language}-${script}`);
    if (scripted !== undefined) {
      return scripted;
    }
  }
  const base = registry.find((entry) => entry.bcp47 === language);
  if (base !== undefined && (script === undefined || base.script === script)) {
    return base;
  }
  return recordOnlyEntry(tag);
}

/** The registry bundled with the package, validated at import time. */
export const bundledRegistry: readonly LanguageEntry[] = loadRegistry(languageData);
