import { lookupLanguage, type LanguageEntry, type ReviewStatus } from "@sancho/core";
import type { Catalog, ClinicalKind } from "./catalog";

export interface ResolvedString {
  readonly text: string;
  readonly lang: string;
  readonly dir: "ltr" | "rtl";
  readonly source: "active" | "english" | "hindi" | "missing";
  /** True when clinical text is shown from a fallback language, so the UI shows the notice. */
  readonly notReviewed: boolean;
  /** True when non-clinical text is a machine draft, so the UI labels it as a draft. */
  readonly draft: boolean;
}

/** Fallback order for clinical text: reviewed English first, then reviewed Hindi (design D2). */
const CLINICAL_FALLBACK_TAGS = ["en", "hi"] as const;

const FLAG_FIELD: Readonly<Record<ClinicalKind, keyof LanguageEntry["review"]>> = {
  consent: "consent",
  redFlag: "redFlags",
  medicine: "medicineInstructions",
};

/** The registry review flag that applies to one clinical kind in one language. */
function flagFor(entry: LanguageEntry, kind: ClinicalKind): ReviewStatus {
  return entry.review[FLAG_FIELD[kind]];
}

/**
 * Picks the text to show for one key in the active language.
 *
 * Non-clinical keys use the active text when it is present, otherwise English. A machine draft is marked
 * `draft`. Clinical keys use the active text only when both the catalog entry and the registry flag are
 * `reviewed`. Otherwise they fall back to reviewed English or Hindi with `notReviewed` set, and they never
 * show machine text as reviewed. A key missing from the active catalog calls `onMissing`.
 */
export function resolveString(
  key: string,
  active: LanguageEntry,
  registry: readonly LanguageEntry[],
  catalogs: ReadonlyMap<string, Catalog>,
  onMissing: (key: string, tag: string) => void,
): ResolvedString {
  const base = { lang: active.bcp47, dir: active.dir } as const;
  const activeCatalog = catalogs.get(active.bcp47) ?? catalogs.get(active.bcp47.split("-")[0] ?? "");
  const activeEntry = activeCatalog?.[key];
  const englishEntry = catalogs.get("en")?.[key];
  const kind = (activeEntry ?? englishEntry)?.clinical ?? null;

  if (activeEntry === undefined) {
    onMissing(key, active.bcp47);
  }

  if (kind === null) {
    if (activeEntry !== undefined && activeEntry.text !== "") {
      return {
        ...base,
        text: activeEntry.text,
        source: "active",
        notReviewed: false,
        draft: activeEntry.review === "machine_draft",
      };
    }
    if (englishEntry !== undefined && englishEntry.text !== "") {
      return {
        ...base,
        text: englishEntry.text,
        source: "english",
        notReviewed: false,
        draft: englishEntry.review === "machine_draft",
      };
    }
    return { ...base, text: "", source: "missing", notReviewed: false, draft: false };
  }

  if (
    activeEntry !== undefined &&
    activeEntry.review === "reviewed" &&
    activeEntry.text !== "" &&
    flagFor(active, kind) === "reviewed"
  ) {
    return { ...base, text: activeEntry.text, source: "active", notReviewed: false, draft: false };
  }

  for (const tag of CLINICAL_FALLBACK_TAGS) {
    const entry = catalogs.get(tag)?.[key];
    const language = lookupLanguage(registry, tag);
    if (entry !== undefined && entry.review === "reviewed" && entry.text !== "" && flagFor(language, kind) === "reviewed") {
      return {
        ...base,
        text: entry.text,
        source: tag === "en" ? "english" : "hindi",
        notReviewed: true,
        draft: false,
      };
    }
  }

  return { ...base, text: "", source: "missing", notReviewed: true, draft: false };
}

/** The `lang` and `dir` attribute values for one language entry. */
export function documentAttributes(entry: LanguageEntry): { lang: string; dir: "ltr" | "rtl" } {
  return { lang: entry.bcp47, dir: entry.dir };
}

/** Sets `lang` and `dir` on the document root from the registry entry. */
export function applyDocumentLanguage(root: Pick<HTMLElement, "setAttribute">, entry: LanguageEntry): void {
  const { lang, dir } = documentAttributes(entry);
  root.setAttribute("lang", lang);
  root.setAttribute("dir", dir);
}
