import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core";
import { useEffect, useMemo, useState } from "react";
import { CATALOGS } from "./catalogs";
import { loadScriptFont } from "./fonts";
import { browserStorage } from "./prefs";
import { applyDocumentLanguage, resolveString } from "./resolve";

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

export function useStrings(): { language: LanguageEntry; text: (key: string) => string } {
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
  const text = (key: string): string => {
    const resolved = resolveString(key, language, bundledRegistry, CATALOGS, () => undefined);
    if (resolved.text !== "") return resolved.text;
    return key;
  };
  return { language, text };
}

export function catalogForLanguage(entry: LanguageEntry): string {
  return catalogTag(entry);
}
