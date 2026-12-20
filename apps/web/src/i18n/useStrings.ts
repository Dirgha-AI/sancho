import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core/language/registry";
import { useEffect, useMemo, useState } from "react";
import { CATALOGS } from "./catalogs";
import { loadScriptFont } from "./fonts";
import { browserStorage } from "./prefs";
import {
  applyDocumentLanguage,
  englishDraftText,
  formatMessage,
  resolveString,
  type MessageValues,
  type ResolvedString,
} from "./resolve";

export const LANGUAGE_CHANGE_EVENT = "vc-language-change";

function readLanguageTag(): string {
  return browserStorage()?.getItem("vc.lang") ?? "en";
}

function catalogTag(entry: LanguageEntry): string {
  return CATALOGS.has(entry.bcp47) ? entry.bcp47 : entry.bcp47.split("-")[0] ?? "en";
}

/** Publishes one language to every useStrings consumer, so no screen can drift from the active language. */
export function setAppLanguage(tag: string): void {
  browserStorage()?.setItem("vc.lang", tag);
  window.dispatchEvent(new Event(LANGUAGE_CHANGE_EVENT));
}

export function useStrings(): {
  language: LanguageEntry;
  text: (key: string, values?: MessageValues) => string;
  resolve: (key: string, values?: MessageValues) => ResolvedString;
} {
  const [tag, setTag] = useState(readLanguageTag);
  useEffect(() => {
    const onLanguageChange = () => setTag(readLanguageTag());
    window.addEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
    return () => window.removeEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
  }, []);
  const language = useMemo(() => lookupLanguage(bundledRegistry, tag), [tag]);
  useEffect(() => {
    applyDocumentLanguage(document.documentElement, language);
    // Lazy per-script font (separate chunk, never in the initial bundle).
    void loadScriptFont(language.script);
  }, [language]);
  /**
   * Resolved text for `key`, formatted with `values` (minimal ICU: `{name}`
   * and `{name, plural, ...}`). When resolution yields no text (a clinical
   * key still machine-draft in every reviewed fallback, or a key with no
   * usable locale copy), the English catalog text is shown instead —
   * labelled draft via `draft`/`notReviewed` so a screen can show the
   * "still being checked" notice — and the raw key is never shown to the
   * patient. A key missing everywhere renders as empty text.
   */
  const resolve = (key: string, values?: MessageValues): ResolvedString => {
    const resolved = resolveString(key, language, bundledRegistry, CATALOGS, () => undefined);
    if (resolved.text !== "") {
      return { ...resolved, text: formatMessage(resolved.text, values, language.bcp47) };
    }
    const english = englishDraftText(key, CATALOGS);
    if (english === undefined) return resolved;
    return {
      ...resolved,
      text: formatMessage(english.text, values, "en"),
      source: "english",
      draft: true,
      notReviewed: resolved.notReviewed || english.clinical !== null,
    };
  };
  const text = (key: string, values?: MessageValues): string => resolve(key, values).text;
  return { language, text, resolve };
}

export function catalogForLanguage(entry: LanguageEntry): string {
  return catalogTag(entry);
}
