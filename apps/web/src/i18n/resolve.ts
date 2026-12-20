import { lookupLanguage, type LanguageEntry, type ReviewStatus } from "@sancho/core/language/registry";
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
 * `draft`; an English fallback in a non-English locale is marked both `draft` and `notReviewed` so it is
 * never a silent English fallback. Clinical keys use the active text only when both the catalog entry and
 * the registry flag are `reviewed`. Otherwise they fall back to reviewed English or Hindi with
 * `notReviewed` set, and they never show machine text as reviewed. A key missing from the active catalog
 * calls `onMissing`.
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
      const fellBack = active.bcp47 !== "en";
      return {
        ...base,
        text: englishEntry.text,
        source: "english",
        notReviewed: fellBack,
        draft: englishEntry.review === "machine_draft" || fellBack,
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

/** Values for `formatMessage`: numbers are locale-formatted, strings inserted as-is. */
export type MessageValues = Readonly<Record<string, string | number>>;

function formatNumber(value: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale).format(value);
  } catch {
    return new Intl.NumberFormat("en").format(value);
  }
}

function pluralCategory(value: number, locale: string): string {
  try {
    return new Intl.PluralRules(locale).select(value);
  } catch {
    return new Intl.PluralRules("en").select(value);
  }
}

/** Index of the `}` matching the `{` at `open`, or -1 when the template is unbalanced. */
function matchingBrace(template: string, open: number): number {
  let depth = 0;
  for (let index = open; index < template.length; index += 1) {
    const char = template[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * Minimal ICU MessageFormat subset, so catalog copy never needs manual
 * `.replace("{days}", ...)` calls at the render site:
 * - `{name}` — a string value, or a number formatted for `locale`;
 * - `{name, plural, one {...} other {...}}` — the arm for the locale's
 *   plural category of the numeric value (`other` required, `zero`/`two`/
 *   `few`/`many` arms honoured when present), with `#` replaced by the
 *   locale-formatted number. Arms may themselves contain simple `{name}`
 *   placeholders.
 * Anything unrecognised (unknown name, non-numeric plural value, plural
 * without an `other` arm, unbalanced braces) is left untouched as written.
 */
export function formatMessage(template: string, values: MessageValues = {}, locale = "en"): string {
  let out = "";
  let index = 0;
  while (index < template.length) {
    const open = template.indexOf("{", index);
    if (open === -1) {
      out += template.slice(index);
      break;
    }
    out += template.slice(index, open);
    const close = matchingBrace(template, open);
    if (close === -1) {
      out += template.slice(open);
      break;
    }
    const token = template.slice(open, close + 1);
    out += formatPlaceholder(template.slice(open + 1, close), token, values, locale);
    index = close + 1;
  }
  return out;
}

function formatPlaceholder(inner: string, token: string, values: MessageValues, locale: string): string {
  const body = inner.trim();
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(body)) {
    const value = values[body];
    if (value === undefined) return token;
    return typeof value === "number" ? formatNumber(value, locale) : value;
  }
  const plural = body.match(/^([A-Za-z][A-Za-z0-9_]*)\s*,\s*plural\s*,\s*([\s\S]*)$/);
  if (plural === null) return token;
  const name = plural[1];
  const armsSource = plural[2];
  if (name === undefined || armsSource === undefined) return token;
  const value = values[name];
  if (typeof value !== "number" || !Number.isFinite(value)) return token;
  const arms = new Map<string, string>();
  let at = 0;
  while (at < armsSource.length) {
    while (at < armsSource.length && /[\s,]/.test(armsSource[at] ?? "")) at += 1;
    if (at >= armsSource.length) break;
    const category = armsSource.slice(at).match(/^[A-Za-z]+/)?.[0];
    if (category === undefined) return token;
    at += category.length;
    while (at < armsSource.length && /\s/.test(armsSource[at] ?? "")) at += 1;
    if (armsSource[at] !== "{") return token;
    const armClose = matchingBrace(armsSource, at);
    if (armClose === -1) return token;
    arms.set(category, armsSource.slice(at + 1, armClose));
    at = armClose + 1;
  }
  const arm = arms.get(pluralCategory(value, locale)) ?? arms.get("other");
  if (arm === undefined) return token;
  const substituted = arm.replaceAll("#", formatNumber(value, locale));
  return formatMessage(substituted, values, locale);
}

export interface EnglishDraftText {
  readonly text: string;
  readonly clinical: ClinicalKind | null;
}

/**
 * The English catalog text for `key`, for screens that must show something
 * (labelled as a draft, never as reviewed) when `resolveString` returns no
 * text — e.g. a clinical key whose English registry flag is still
 * `machine_draft`. Returns undefined when English has no usable text either.
 */
export function englishDraftText(
  key: string,
  catalogs: ReadonlyMap<string, Catalog>,
): EnglishDraftText | undefined {
  const entry = catalogs.get("en")?.[key];
  if (entry === undefined || entry.text === "") return undefined;
  return { text: entry.text, clinical: entry.clinical };
}

/** Chat key prefixes of the main patient catalog. Keep in sync with `CHAT_KEY_PREFIXES` in scripts/check-docs.mjs. */
export const CHAT_KEY_PREFIXES = ["intake.", "choice.", "tier.", "voice."] as const;

/**
 * Locales whose free-text chat screen renders localized copy. Chat keys are
 * translated for every registry locale, but Settings must not offer a chat
 * language whose chat screen would still silently render English. Keep in
 * sync with `CHAT_SCREEN_LOCALES` in scripts/check-docs.mjs.
 */
export const CHAT_SCREEN_LOCALES = ["en", "hi", "hi-Latn"] as const;

/**
 * True when `tag` (or its base-language catalog) carries real copy for
 * every chat key: non-empty and not byte-identical to English (`en` itself
 * is the reference, so its own non-empty text counts). Mirrors
 * `chatListedTags` in scripts/check-docs.mjs — keep both in sync.
 */
export function chatCopyComplete(tag: string, catalogs: ReadonlyMap<string, Catalog>): boolean {
  const english = catalogs.get("en");
  if (english === undefined) return false;
  const catalog = catalogs.get(tag) ?? catalogs.get(tag.split("-")[0] ?? "");
  if (catalog === undefined) return false;
  return Object.entries(english)
    .filter(([key]) => CHAT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)))
    .every(([key, englishEntry]) => {
      const entry = catalog[key];
      if (entry === undefined || entry.text === "") return false;
      return tag === "en" ? true : entry.text !== englishEntry.text;
    });
}

/** Registry entries Settings may offer for chat: only locales with complete real chat copy. */
export function chatListedLanguages(
  registry: readonly LanguageEntry[],
  catalogs: ReadonlyMap<string, Catalog>,
): LanguageEntry[] {
  return registry.filter(
    (entry) =>
      (CHAT_SCREEN_LOCALES as readonly string[]).includes(entry.bcp47) &&
      chatCopyComplete(entry.bcp47, catalogs),
  );
}
