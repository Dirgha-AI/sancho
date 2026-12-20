import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core/language/registry";
import { use, useEffect, useMemo, useState } from "react";
import { CATALOGS, catalogTag, isCatalogLoaded, loadCatalog } from "./catalogs";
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

/** The stored UI language tag, defaulting to English. Read before the first render. */
export function startupLanguageTag(): string {
  return readLanguageTag();
}

/**
 * Publishes one language to every useStrings consumer, so no screen can drift
 * from the active language. The locale catalog is loaded first, so the switch
 * is atomic: no screen renders the new language against the old catalog.
 * Callers may fire and forget; the app-level Suspense boundary covers any
 * consumer that renders before the load settles.
 */
export function setAppLanguage(tag: string): Promise<void> {
  return loadCatalog(tag).then(() => {
    browserStorage()?.setItem("vc.lang", tag);
    window.dispatchEvent(new Event(LANGUAGE_CHANGE_EVENT));
  });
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
  // The active catalog is eager (en/hi), preloaded by setAppLanguage, or
  // fetched here. `use` suspends only in that last case, and the app-level
  // Suspense boundary keeps the UI on a loading screen instead of mixing
  // languages.
  if (!isCatalogLoaded(language.bcp47)) {
    use(loadCatalog(language.bcp47));
  }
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
  return catalogTag(entry.bcp47);
}
