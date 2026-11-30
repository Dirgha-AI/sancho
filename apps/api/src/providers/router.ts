import type { CapabilityTier, LanguageEntry } from "@sancho/core";
import { lookupLanguage } from "@sancho/core";
import { ApiError } from "../errors.js";

export type Route = "asr" | "translate" | "tts" | "ocr" | "extract" | "lid" | "chat";

/**
 * Which capability tiers each route needs (design D6). The same table applies in demo and live mode, so demo mode
 * refuses the same languages that live mode refuses.
 */
const SUPPORTED_TIERS: Readonly<Record<Route, readonly CapabilityTier[]>> = {
  asr: ["full_voice", "voice_no_tts", "transcribe_only"],
  translate: ["full_voice"],
  tts: ["full_voice"],
  ocr: ["full_voice", "voice_no_tts", "transcribe_only", "record_only", "text_only"],
  extract: ["full_voice", "voice_no_tts", "transcribe_only", "record_only", "text_only"],
  chat: ["full_voice", "text_only"],
  lid: ["full_voice", "voice_no_tts", "transcribe_only", "record_only", "text_only"],
};

export function supportsRoute(route: Route, tier: CapabilityTier): boolean {
  return SUPPORTED_TIERS[route].includes(tier);
}

/**
 * Finds the registry entry for a tag and checks that the route supports its tier. A language that is not supported
 * is refused with `unsupported_language`. The router never sends the request to a different language.
 */
export function selectLanguage(
  registry: readonly LanguageEntry[],
  route: Route,
  languageTag: string,
): LanguageEntry {
  const entry = lookupLanguage(registry, languageTag);
  if (!supportsRoute(route, entry.tier)) {
    throw new ApiError("unsupported_language");
  }
  return entry;
}
