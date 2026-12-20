/**
 * Docs lint + i18n catalog coverage (queue item X9). Self-contained and
 * offline: it reads markdown and JSON catalogs from this tree only, never
 * the network. External links (http/https/mailto/tel) are not fetched.
 *
 * Checks, each reported as { file, line, kind, message }:
 *  1. Links — every inline/reference markdown link (and image) in
 *     README.md, CONTRIBUTING.md, SECURITY.md and docs/**.md resolves to an
 *     existing file; a `#anchor` on a markdown target must match a heading
 *     slug in that file (GitHub slug rules, duplicate headings suffixed -1,
 *     -2...). Links inside fenced code blocks or inline code are not links.
 *  2. Stale version — the project is pre-1.0 (see SECURITY.md), so a
 *     `v0.Y.Z` token outside fenced code is a Sancho release-tag claim and
 *     must equal `v` + the version in package.json. External versions such
 *     as the NRCeS IG v6.5.0 are a different major line and are not flagged.
 *  3. i18n key parity — catalog surfaces are directories named `strings`
 *     holding one JSON file per locale under apps/web/src. Every locale in
 *     a surface must carry exactly the English key set, and every entry
 *     must have string `text`, a known `review` status and `clinical`
 *     string-or-null (the same shape apps/web/src/i18n/catalog.ts enforces).
 *  4. Coverage freshness — docs/i18n-coverage.md must byte-match the
 *     coverage generated from the current catalogs + language registry.
 *     Regenerate with: node scripts/check-docs.mjs --write-coverage
 *  5. Reviewed-copy honesty — a non-English entry marked `reviewed` whose
 *     text is byte-identical to English is a failure (identical-to-en copy
 *     is not localized text, whatever its flag says; mark it
 *     `machine_draft`), and a non-English clinical entry marked `reviewed`
 *     is a failure until native-reviewer sign-off is recorded. Coverage
 *     also reports which registry locales are listed for chat (complete
 *     real chat copy only).
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT_DOC_FILES = Object.freeze(["README.md", "CONTRIBUTING.md", "SECURITY.md"]);
export const COVERAGE_PATH = "docs/i18n-coverage.md";
export const REGISTRY_PATH = "packages/core/src/language/data/languages.json";
/** Main patient catalog; its guided intake/chat keys get a dedicated table. */
export const PATIENT_CATALOG_SURFACE = "apps/web/src/i18n/strings";
export const CHAT_KEY_PREFIXES = Object.freeze(["intake.", "choice.", "tier.", "voice."]);
/**
 * Locales whose free-text chat screen renders localized copy. The guided
 * intake/chat catalog keys are translated for every registry locale, but
 * Settings must not offer a chat language whose chat screen would silently
 * show English. Keep in sync with `CHAT_SCREEN_LOCALES` in
 * apps/web/src/i18n/resolve.ts.
 */
export const CHAT_SCREEN_LOCALES = Object.freeze(["en", "hi", "hi-Latn"]);
const KNOWN_REVIEW = new Set(["reviewed", "machine_draft", "missing"]);
const SIGNOFF_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A clinical non-English entry may be `reviewed` only with an explicit sign-off record. */
function validSignoff(signoff) {
  return (
    signoff !== null &&
    typeof signoff === "object" &&
    !Array.isArray(signoff) &&
    typeof signoff.reviewer === "string" &&
    signoff.reviewer.trim() !== "" &&
    typeof signoff.date === "string" &&
    SIGNOFF_DATE.test(signoff.date)
  );
}
const EXTERNAL_TARGET = /^([a-z][a-z0-9+.-]*:)?\/\//i;
const SCHEME_TARGET = /^(mailto|tel|data|javascript):/i;

function toPosix(value) {
  return value.replaceAll("\\", "/");
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Lines outside fenced code blocks, with original 1-based line numbers. */
export function nonFencedLines(markdown) {
  const lines = [];
  let fenceChar = null;
  const raw = markdown.split(/\r?\n/);
  for (let index = 0; index < raw.length; index += 1) {
    const line = raw[index];
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const marker = trimmed[0];
      if (fenceChar === null) fenceChar = marker;
      else if (fenceChar === marker) fenceChar = null;
      continue;
    }
    if (fenceChar === null) lines.push({ line: index + 1, text: line });
  }
  return lines;
}

function stripInlineMarkdown(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/`+([^`]*)`+/g, "$1")
    .trim();
}

/** GitHub heading slug for one heading's raw text (no duplicate suffix). */
export function slugifyHeading(text) {
  const plain = stripInlineMarkdown(text).toLowerCase();
  return plain.replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "").replace(/ /g, "-");
}

/** The set of anchor slugs a markdown document's ATX headings produce. */
export function headingAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  for (const { text } of nonFencedLines(markdown)) {
    const match = text.match(/^#{1,6}\s+(.*?)(?:\s+#+)?\s*$/);
    if (match === null) continue;
    const base = slugifyHeading(match[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

function parseDestination(raw) {
  const value = raw.trim();
  if (value.startsWith("<")) {
    const close = value.indexOf(">");
    return close === -1 ? value.slice(1) : value.slice(1, close);
  }
  return value.split(/\s+/)[0] ?? "";
}

/**
 * Markdown link targets in document order: inline links/images and
 * reference definitions. Fenced code and inline code spans are ignored.
 */
export function extractMarkdownLinks(markdown) {
  const links = [];
  for (const { line, text } of nonFencedLines(markdown)) {
    const withoutCode = text.replace(/`+[^`]*`+/g, "");
    for (const match of withoutCode.matchAll(/!?\[[^\]]*\]\(([^)]*)\)/g)) {
      const target = parseDestination(match[1]);
      if (target !== "") links.push({ target, line, kind: "inline" });
    }
    const reference = withoutCode.match(/^\s{0,3}\[[^\]]+\]:\s*(<[^>]+>|\S+)/);
    if (reference !== null) {
      links.push({ target: parseDestination(reference[1]), line, kind: "reference" });
    }
  }
  return links;
}

export function isExternalTarget(target) {
  return EXTERNAL_TARGET.test(target) || SCHEME_TARGET.test(target);
}

/** Stale `v0.Y.Z` release-tag claims (see header rule 2). */
export function findStaleVersionTokens(markdown, currentVersion) {
  const found = [];
  const expected = `v${currentVersion}`;
  for (const { line, text } of nonFencedLines(markdown)) {
    for (const match of text.matchAll(/\bv0\.\d+\.\d+\b/g)) {
      if (match[0] !== expected) found.push({ line, token: match[0] });
    }
  }
  return found;
}

function countLocale(enEntries, localeEntries, locale, keyFilter = null) {
  const summary = {
    locale,
    total: 0,
    reviewed: 0,
    machineDraft: 0,
    missing: 0,
    identicalToEn: 0,
    reviewedIdenticalToEn: 0,
    realCopy: 0,
  };
  for (const key of Object.keys(enEntries)) {
    if (keyFilter !== null && !keyFilter(key)) continue;
    summary.total += 1;
    const entry = localeEntries?.[key];
    const usable = entry !== null && typeof entry === "object" && typeof entry?.text === "string" && entry.text !== "";
    if (entry?.review === "reviewed") summary.reviewed += 1;
    else if (entry?.review === "machine_draft") summary.machineDraft += 1;
    if (!usable || entry.review === "missing") {
      summary.missing += 1;
    } else {
      if (locale !== "en" && entry.text === enEntries[key].text) {
        summary.identicalToEn += 1;
        if (entry.review === "reviewed") summary.reviewedIdenticalToEn += 1;
      }
      if (locale === "en" || entry.text !== enEntries[key].text) summary.realCopy += 1;
    }
  }
  return summary;
}

function localeOrder(locales) {
  return [...locales].sort((a, b) => {
    if (a === b) return 0;
    if (a === "en") return -1;
    if (b === "en") return 1;
    return a < b ? -1 : 1;
  });
}

/**
 * Key-parity and entry-shape problems for catalog surfaces shaped as
 * [{ surface, locales: { en: { key: { text, review, clinical } } } }].
 * Also returns per-locale count summaries over the English key set.
 */
export function analyzeCatalogSurfaces(surfaces) {
  const problems = [];
  const summaries = [];
  for (const { surface, locales } of surfaces) {
    const enEntries = locales.en;
    if (enEntries === undefined) {
      problems.push({
        file: surface,
        line: 0,
        kind: "i18n-parity",
        message: "catalog surface has no en.json reference catalog",
      });
      continue;
    }
    const enKeys = Object.keys(enEntries).sort();
    for (const locale of localeOrder(Object.keys(locales))) {
      const entries = locales[locale];
      if (entries === null || typeof entries !== "object" || Array.isArray(entries)) {
        problems.push({
          file: surface,
          line: 0,
          kind: "i18n-parity",
          message: `${locale}.json is not a catalog object`,
        });
        continue;
      }
      for (const [key, entry] of Object.entries(entries)) {
        const shapeOk =
          entry !== null &&
          typeof entry === "object" &&
          typeof entry.text === "string" &&
          KNOWN_REVIEW.has(entry.review) &&
          (entry.clinical === null || typeof entry.clinical === "string") &&
          (entry.signoff === undefined || validSignoff(entry.signoff));
        if (!shapeOk) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-shape",
            message: `${locale} key ${key} is not a {text, review, clinical} entry`,
          });
        } else if (entry.review === "missing" || entry.text === "") {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-missing",
            message: `${locale} key ${key} is missing or empty; every registry locale needs localized copy`,
          });
        }
      }
      if (locale !== "en") {
        const localeKeys = new Set(Object.keys(entries));
        const missing = enKeys.filter((key) => !localeKeys.has(key));
        const extra = [...localeKeys].filter((key) => !(key in enEntries)).sort();
        if (missing.length > 0) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-parity",
            message: `${locale} is missing ${missing.length} key(s) vs en: ${missing.slice(0, 5).join(", ")}`,
          });
        }
        if (extra.length > 0) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-parity",
            message: `${locale} has ${extra.length} extra key(s) vs en: ${extra.slice(0, 5).join(", ")}`,
          });
        }
        const identicalReviewed = enKeys.filter((key) => {
          const candidate = entries[key];
          return (
            candidate?.review === "reviewed" &&
            typeof candidate?.text === "string" &&
            candidate.text !== "" &&
            candidate.text === enEntries[key].text
          );
        });
        if (identicalReviewed.length > 0) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-reviewed-identical",
            message:
              `${locale} has ${identicalReviewed.length} entr${identicalReviewed.length === 1 ? "y" : "ies"} ` +
              `marked reviewed but identical to en (${identicalReviewed.slice(0, 5).join(", ")}); ` +
              "identical-to-en copy cannot be reviewed — mark machine_draft until localized text exists",
          });
        }
        const clinicalReviewed = enKeys.filter((key) => {
          const candidate = entries[key];
          return (
            candidate?.review === "reviewed" &&
            typeof candidate?.clinical === "string" &&
            !validSignoff(candidate?.signoff)
          );
        });
        if (clinicalReviewed.length > 0) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-clinical-reviewed",
            message:
              `${locale} has ${clinicalReviewed.length} clinical entr${clinicalReviewed.length === 1 ? "y" : "ies"} ` +
              `marked reviewed without native-reviewer sign-off (${clinicalReviewed.slice(0, 5).join(", ")}); ` +
              "clinical packs stay machine_draft until native-reviewer sign-off is recorded",
          });
        }
        const clinicalKindMismatch = enKeys.filter((key) => {
          const candidate = entries[key];
          return (
            candidate !== null &&
            typeof candidate === "object" &&
            "clinical" in candidate &&
            candidate.clinical !== enEntries[key].clinical
          );
        });
        if (clinicalKindMismatch.length > 0) {
          problems.push({
            file: surface,
            line: 0,
            kind: "i18n-clinical-kind",
            message:
              `${locale} has ${clinicalKindMismatch.length} entr${clinicalKindMismatch.length === 1 ? "y" : "ies"} ` +
              `whose clinical kind differs from en (${clinicalKindMismatch.slice(0, 5).join(", ")})`,
          });
        }
      }
      summaries.push({ surface, ...countLocale(enEntries, entries, locale) });
    }
  }
  return { problems, summaries };
}

function summaryTable(rows, keyFilter = null, surfacesByName = null) {
  const lines = [
    "| Surface | Locale | Keys | Reviewed | Machine draft | Missing/empty | Identical to en | Reviewed identical to en | Real copy |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    let { total, reviewed, machineDraft, missing, identicalToEn, reviewedIdenticalToEn, realCopy } = row;
    if (keyFilter !== null) {
      const enEntries = surfacesByName.get(row.surface).locales.en;
      const localeEntries = surfacesByName.get(row.surface).locales[row.locale];
      ({ total, reviewed, machineDraft, missing, identicalToEn, reviewedIdenticalToEn, realCopy } = countLocale(
        enEntries,
        localeEntries,
        row.locale,
        keyFilter,
      ));
    }
    lines.push(
      `| ${row.surface} | ${row.locale} | ${total} | ${reviewed} | ${machineDraft} | ${missing} | ${row.locale === "en" ? "—" : identicalToEn} | ${row.locale === "en" ? "—" : reviewedIdenticalToEn} | ${realCopy} |`,
    );
  }
  return lines.join("\n");
}

/** Real chat-copy count for one registry locale over the patient catalog chat keys. */
function chatRealCopyCount(patientSurface, tag) {
  const enEntries = patientSurface?.locales.en;
  if (enEntries === undefined) return { real: 0, total: 0 };
  const base = tag.split("-")[0];
  const localeEntries = patientSurface.locales[tag] ?? patientSurface.locales[base];
  let real = 0;
  let total = 0;
  for (const key of Object.keys(enEntries)) {
    if (!CHAT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    total += 1;
    if (tag === "en") {
      if (typeof enEntries[key]?.text === "string" && enEntries[key].text !== "") real += 1;
      continue;
    }
    const entry = localeEntries?.[key];
    if (typeof entry?.text === "string" && entry.text !== "" && entry.text !== enEntries[key].text) real += 1;
  }
  return { real, total };
}

/**
 * Registry tags listed for chat (Settings offers a language for the guided
 * intake/chat flow) only when the locale has real copy for every chat key
 * of the main patient catalog; `en` is the reference. Mirrors
 * `chatListedLanguages` in apps/web/src/i18n/resolve.ts — keep both in sync.
 */
export function chatListedTags(surfaces, registryEntries) {
  const patient = surfaces.find((entry) => entry.surface === PATIENT_CATALOG_SURFACE);
  if (patient === undefined) return [];
  return registryEntries
    .filter((entry) => {
      if (!CHAT_SCREEN_LOCALES.includes(entry.bcp47)) return false;
      const { real, total } = chatRealCopyCount(patient, entry.bcp47);
      return total > 0 && real === total;
    })
    .map((entry) => entry.bcp47);
}

/**
 * The generated docs/i18n-coverage.md content. Deterministic: sorted
 * surfaces/locales, no dates, catalog text values never quoted.
 */
export function buildCoverageReport(surfaces, registryEntries) {
  const sorted = [...surfaces].sort((a, b) => (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0));
  const bySurface = new Map(sorted.map((entry) => [entry.surface, entry]));
  const { summaries } = analyzeCatalogSurfaces(sorted);
  const catalogLocales = new Set(sorted.flatMap((entry) => Object.keys(entry.locales)));

  const lines = [
    "# i18n coverage (generated)",
    "",
    "<!-- Generated by scripts/check-docs.mjs. Do not edit by hand; regenerate with: node scripts/check-docs.mjs --write-coverage -->",
    "",
    "Counts come from the catalog JSON files in this tree, never from a run-time",
    "claim. Definitions per locale row, over the English key set of that surface:",
    "",
    "- `Reviewed` / `Machine draft` — entries whose `review` field says so.",
    "- `Missing/empty` — entries absent, with `review: missing`, or with empty text.",
    "  That is a gate failure: every registry locale needs localized copy.",
    "- `Identical to en` — (non-English locales) entries whose text is byte-identical",
    "  to the English entry. The catalog holds English copy for that key; it is not",
    "  localized text in that locale, whatever its review flag says.",
    "- `Real copy` — entries with non-empty text that is actual locale text",
    "  (for English, simply non-empty).",
    "- `Reviewed identical to en` — (non-English locales) entries marked",
    "  `reviewed` whose text is byte-identical to English. That is a gate",
    "  failure: identical-to-en copy cannot be reviewed, so the check fails",
    "  until those entries are marked `machine_draft` (or given real",
    "  localized text). Clinical entries in non-English locales likewise",
    "  stay `machine_draft`: a `reviewed` clinical entry fails the gate",
    "  until an explicit native-reviewer sign-off record (`signoff: {reviewer, date}`)",
    "  is present on the entry.",
    "",
    "At runtime a missing or clinical-unreviewed string falls back per",
    "`apps/web/src/i18n/resolve.ts` (English first for clinical text, then Hindi).",
    "An English fallback in a non-English locale is marked `draft` and `notReviewed`",
    "so it is never a silent English fallback. This table reports catalog state only;",
    "it does not rerun that resolution.",
    "",
    "## Catalog coverage by surface and locale",
    "",
    summaryTable(summaries),
    "",
    "## Chat surface",
    "",
    "The guided intake/chat flow reads the main patient catalog",
    `(${PATIENT_CATALOG_SURFACE}). Its chat keys are those starting with`,
    `${CHAT_KEY_PREFIXES.join(" ")} The free-text chat screen does not read`,
    "these catalogs today, so it has no keys in this table.",
    "",
  ];

  const patient = bySurface.get(PATIENT_CATALOG_SURFACE);
  if (patient !== undefined) {
    const chatRows = summaries.filter((row) => row.surface === PATIENT_CATALOG_SURFACE);
    lines.push(summaryTable(chatRows, (key) => CHAT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)), bySurface));
  } else {
    lines.push("Main patient catalog not found in this tree.");
  }
  lines.push(
    "",
    "Reading the chat rows: a locale with real copy in a review state shown above",
    "has its own text for those keys; a locale whose real-copy count is 0 there has",
    "no localized chat text in the catalog (English copies and/or missing entries",
    "only), so its chat strings come from the English fallback.",
    "",
    "## Languages listed for chat (Settings)",
    "",
    "Settings offers a language for the guided intake/chat flow only when",
    "the free-text chat screen is wired for that locale",
    `(${CHAT_SCREEN_LOCALES.join(", ")}) and the locale has real copy for every`,
    "chat key in the main patient catalog (non-empty and not identical to",
    "English; `en` is the reference). A locale with only partial or",
    "English-copied chat keys is not listed until its chat copy is real; a",
    "locale whose chat screen still renders English is not listed even when",
    "its catalog is complete. This mirrors `chatListedLanguages` in",
    "`apps/web/src/i18n/resolve.ts`, which Settings uses at runtime.",
    "",
    "| BCP47 | Chat keys with real copy | Chat keys | Listed for chat in Settings |",
    "| :--- | ---: | ---: | :--- |",
  );
  const listed = new Set(chatListedTags(sorted, registryEntries));
  for (const entry of registryEntries) {
    const { real, total } = chatRealCopyCount(patient, entry.bcp47);
    lines.push(`| ${entry.bcp47} | ${real} | ${total} | ${listed.has(entry.bcp47) ? "yes" : "no"} |`);
  }
  lines.push(
    "",
    "## Language registry locales",
    "",
    "| BCP47 | Tier | Catalog in this tree |",
    "| :--- | :--- | :--- |",
  );
  for (const entry of registryEntries) {
    const exact = catalogLocales.has(entry.bcp47) ? `yes (${entry.bcp47}.json)` : "no";
    const base = entry.bcp47.split("-")[0];
    const baseText =
      exact === "no" && catalogLocales.has(base) ? `no — base ${base} catalog exists` : exact;
    lines.push(`| ${entry.bcp47} | ${entry.tier} | ${baseText} |`);
  }
  lines.push(
    "",
    "A registry locale with no catalog file has no localized strings in this tree;",
    "every surface falls back for it. Registry tier and review flags live in",
    `\`${REGISTRY_PATH}\`.`,
    "",
  );
  return lines.join("\n");
}

function discoverCatalogSurfaces(rootDir) {
  const webSrc = path.join(rootDir, "apps/web/src");
  const surfaces = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === "strings") {
        const locales = {};
        const files = readdirSync(full)
          .filter((name) => name.endsWith(".json"))
          .sort();
        for (const file of files) {
          locales[file.slice(0, -".json".length)] = JSON.parse(readFileSync(path.join(full, file), "utf8"));
        }
        if (Object.keys(locales).length > 0) {
          surfaces.push({ surface: toPosix(path.relative(rootDir, full)), locales });
        }
      } else {
        walk(full);
      }
    }
  };
  walk(webSrc);
  return surfaces.sort((a, b) => (a.surface < b.surface ? -1 : 1));
}

function docFilesUnder(rootDir) {
  const files = ROOT_DOC_FILES.filter((name) => existsSync(path.join(rootDir, name)));
  const docsDir = path.join(rootDir, "docs");
  if (existsSync(docsDir)) {
    const collected = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith(".md")) collected.push(full);
      }
    };
    walk(docsDir);
    files.push(...collected.map((full) => toPosix(path.relative(rootDir, full))).sort());
  }
  return files;
}

/** Full check over a checkout rooted at rootDir. Pure file reads, no network. */
export function analyzeDocs(rootDir) {
  const problems = [];
  const anchorCache = new Map();
  const anchorsFor = (absolutePath) => {
    if (!anchorCache.has(absolutePath)) {
      anchorCache.set(absolutePath, headingAnchors(readFileSync(absolutePath, "utf8")));
    }
    return anchorCache.get(absolutePath);
  };

  let currentVersion = "";
  try {
    const pkg = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
    currentVersion = typeof pkg.version === "string" ? pkg.version : "";
  } catch {
    problems.push({
      file: "package.json",
      line: 0,
      kind: "version-read",
      message: "could not read version from package.json",
    });
  }

  const files = docFilesUnder(rootDir);
  let linksChecked = 0;
  for (const relativeFile of files) {
    const absoluteFile = path.join(rootDir, relativeFile);
    const markdown = readFileSync(absoluteFile, "utf8");

    for (const { target, line } of extractMarkdownLinks(markdown)) {
      if (isExternalTarget(target)) continue;
      linksChecked += 1;
      const hashAt = target.indexOf("#");
      const rawPath = (hashAt === -1 ? target : target.slice(0, hashAt)).split("?")[0];
      const anchor = hashAt === -1 ? "" : target.slice(hashAt + 1);
      const decodedPath = safeDecode(rawPath);
      const destination = decodedPath === "" ? absoluteFile : path.resolve(path.dirname(absoluteFile), decodedPath);
      if (!existsSync(destination)) {
        problems.push({
          file: relativeFile,
          line,
          kind: "missing-file",
          message: `link target does not resolve: ${target}`,
        });
        continue;
      }
      if (anchor !== "" && (decodedPath === "" || decodedPath.endsWith(".md"))) {
        if (!anchorsFor(destination).has(safeDecode(anchor))) {
          problems.push({
            file: relativeFile,
            line,
            kind: "missing-anchor",
            message: `link anchor not found in target headings: ${target}`,
          });
        }
      }
    }

    if (currentVersion !== "") {
      for (const { line, token } of findStaleVersionTokens(markdown, currentVersion)) {
        problems.push({
          file: relativeFile,
          line,
          kind: "stale-version",
          message: `stale release tag ${token}; package.json version is v${currentVersion}`,
        });
      }
    }
  }

  let surfaces = [];
  let registryEntries = [];
  try {
    surfaces = discoverCatalogSurfaces(rootDir);
    const { problems: catalogProblems } = analyzeCatalogSurfaces(surfaces);
    problems.push(...catalogProblems);
  } catch {
    problems.push({
      file: "apps/web/src",
      line: 0,
      kind: "i18n-read",
      message: "could not read i18n catalogs under apps/web/src",
    });
  }
  try {
    const raw = JSON.parse(readFileSync(path.join(rootDir, REGISTRY_PATH), "utf8"));
    registryEntries = Array.isArray(raw)
      ? raw.filter((e) => typeof e?.bcp47 === "string" && typeof e?.tier === "string")
      : [];
    if (registryEntries.length === 0) {
      problems.push({
        file: REGISTRY_PATH,
        line: 0,
        kind: "i18n-registry",
        message: "language registry has no usable {bcp47, tier} entries",
      });
    }
  } catch {
    problems.push({
      file: REGISTRY_PATH,
      line: 0,
      kind: "i18n-registry",
      message: "could not read language registry",
    });
  }

  const coverage = buildCoverageReport(surfaces, registryEntries);
  const coverageAbsolute = path.join(rootDir, COVERAGE_PATH);
  if (!existsSync(coverageAbsolute)) {
    problems.push({
      file: COVERAGE_PATH,
      line: 0,
      kind: "coverage-missing",
      message: "generated coverage file is missing; run node scripts/check-docs.mjs --write-coverage",
    });
  } else if (readFileSync(coverageAbsolute, "utf8") !== coverage) {
    problems.push({
      file: COVERAGE_PATH,
      line: 0,
      kind: "coverage-stale",
      message: "generated coverage is out of date; run node scripts/check-docs.mjs --write-coverage",
    });
  }

  problems.sort(
    (a, b) =>
      a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind) || a.message.localeCompare(b.message),
  );
  return { problems, filesScanned: files.length, linksChecked, systems: surfaces.length, coverage };
}

function usage() {
  return [
    "Usage: node scripts/check-docs.mjs [--write-coverage]",
    "Checks markdown links/anchors, stale v0.x release tags, i18n key parity,",
    "and that docs/i18n-coverage.md matches the catalogs. Offline; no fetching.",
    "--write-coverage  regenerate docs/i18n-coverage.md, then run the same checks.",
  ].join("\n");
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  let writeCoverage = false;
  let usageError = false;
  for (const arg of args) {
    if (arg === "--write-coverage") writeCoverage = true;
    else if (arg === "--help" || arg === "-h") console.log(usage());
    else {
      console.error(`unknown argument: ${arg}`);
      usageError = true;
    }
  }
  if (usageError) {
    console.error(usage());
    process.exitCode = 2;
  } else if (!args.includes("--help") && !args.includes("-h")) {
    const repoRoot = path.resolve(import.meta.dirname, "..");
    if (writeCoverage) {
      // Generate + write first so the freshness check below compares equal.
      const surfaces = discoverCatalogSurfaces(repoRoot);
      let registryEntries = [];
      try {
        registryEntries = JSON.parse(readFileSync(path.join(repoRoot, REGISTRY_PATH), "utf8"));
      } catch {
        registryEntries = [];
      }
      writeFileSync(path.join(repoRoot, COVERAGE_PATH), buildCoverageReport(surfaces, registryEntries));
      console.log(`check-docs: wrote ${COVERAGE_PATH}`);
    }
    const report = analyzeDocs(repoRoot);
    if (report.problems.length > 0) {
      for (const problem of report.problems) {
        console.error(`${problem.file}:${problem.line} [${problem.kind}] ${problem.message}`);
      }
      console.error(`check-docs: ${report.problems.length} problem(s)`);
      process.exitCode = 1;
    } else {
      console.log(
        `check-docs: ${report.filesScanned} markdown files, ${report.linksChecked} local links, ${report.systems} catalog surfaces — ok`,
      );
    }
  }
}
