import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCatalog, type Catalog, type CatalogEntry } from "./catalog";
import { CATALOGS } from "./catalogs";
import { englishDraftText, formatMessage, resolveString } from "./resolve";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const webSrc = path.join(repoRoot, "apps/web/src");
const surfaces = ["checkin", "clinician", "explainer", "family", "i18n", "research"];
const registry = bundledRegistry;
const registryTags = registry.map((entry) => entry.bcp47).sort();

function readCatalog(surface: string, locale: string): Record<string, CatalogEntry> {
  return JSON.parse(readFileSync(path.join(webSrc, surface, "strings", `${locale}.json`), "utf8")) as Record<
    string,
    CatalogEntry
  >;
}

function hasValidSignoff(entry: CatalogEntry): boolean {
  const signoff = (entry as CatalogEntry & { signoff?: { reviewer?: unknown; date?: unknown } }).signoff;
  return (
    signoff !== undefined &&
    typeof signoff.reviewer === "string" &&
    signoff.reviewer.trim() !== "" &&
    typeof signoff.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(signoff.date)
  );
}

function pseudoize(text: string): string {
  const map: Record<string, string> = {
    a: "á", e: "é", i: "í", o: "ó", u: "ú", y: "ý",
    A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", Y: "Ý",
  };
  const parts = text.split(/(\{[^{}]*\})/);
  const accented = parts
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .split("")
            .map((char) => map[char] ?? char)
            .join(""),
    )
    .join("");
  return accented + " ···";
}

describe("i18n completeness gate", () => {
  it("ships a catalog for every registry locale in every surface", () => {
    for (const surface of surfaces) {
      const files = readdirSync(path.join(webSrc, surface, "strings"))
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -".json".length))
        .sort();
      expect(files, surface).toEqual(registryTags);
    }
  });

  it("has key parity, no missing/empty entries, and matching clinical kinds across surfaces", () => {
    for (const surface of surfaces) {
      const en = readCatalog(surface, "en");
      const enKeys = Object.keys(en).sort();
      for (const locale of registryTags) {
        const catalog = parseCatalog(locale, readCatalog(surface, locale));
        expect(Object.keys(catalog).sort(), `${surface}/${locale}`).toEqual(enKeys);
        for (const key of enKeys) {
          const entry = catalog[key]!;
          expect(entry.review, `${surface}/${locale}/${key}`).not.toBe("missing");
          expect(entry.text.trim(), `${surface}/${locale}/${key}`).not.toBe("");
          expect(entry.clinical, `${surface}/${locale}/${key}`).toBe(en[key]!.clinical);
        }
      }
    }
  });

  it("has no reviewed-identical-to-English placeholders and no unsigned reviewed clinical copy", () => {
    for (const surface of surfaces) {
      const en = readCatalog(surface, "en");
      for (const locale of registryTags) {
        if (locale === "en") continue;
        const catalog = readCatalog(surface, locale);
        for (const [key, enEntry] of Object.entries(en)) {
          const entry = catalog[key]!;
          if (entry.review === "reviewed") {
            expect(entry.text, `${surface}/${locale}/${key} reviewed but identical to en`).not.toBe(enEntry.text);
          }
          if (entry.clinical !== null && entry.review === "reviewed") {
            expect(hasValidSignoff(entry), `${surface}/${locale}/${key} clinical reviewed without sign-off`).toBe(true);
          }
        }
      }
    }
  });

  it("never resolves a catalog key to a raw key or an empty string for any registry locale", () => {
    const catalogs = new Map<string, Catalog>();
    for (const locale of registryTags) {
      const merged: Record<string, CatalogEntry> = {};
      for (const surface of surfaces) Object.assign(merged, parseCatalog(locale, readCatalog(surface, locale)));
      catalogs.set(locale, parseCatalog(locale, merged));
    }
    const en = catalogs.get("en")!;
    for (const locale of registryTags) {
      const entry = lookupLanguage(registry, locale);
      for (const key of Object.keys(en)) {
        const resolved = resolveString(key, entry, registry, catalogs, () => undefined);
        const text = resolved.text !== "" ? resolved.text : englishDraftText(key, catalogs)?.text ?? "";
        expect(text, `${locale}/${key}`).not.toBe("");
        expect(text, `${locale}/${key}`).not.toBe(key);
      }
    }
  });

  it("renders a pseudo-locale with expansion and preserved ICU placeholders", () => {
    const en = parseCatalog("en", readCatalog("i18n", "en"));
    const pseudoRaw: Record<string, CatalogEntry> = {};
    for (const [key, entry] of Object.entries(en)) {
      pseudoRaw[key] = { ...entry, text: pseudoize(entry.text), review: "reviewed" };
    }
    const pseudo = parseCatalog("pseudo", pseudoRaw);
    const pseudoEntry = { ...lookupLanguage(registry, "en"), bcp47: "pseudo", dir: "ltr" as const };
    const catalogs = new Map<string, Catalog>([
      ["en", en],
      ["pseudo", pseudo],
    ]);
    const resolved = resolveString("choice.yes", pseudoEntry, registry, catalogs, () => undefined);
    expect(resolved.text).toContain("Ýés");
    expect(resolved.text.length).toBeGreaterThan(en["choice.yes"]!.text.length);
    const question = resolveString("intake.questionOf", pseudoEntry, registry, catalogs, () => undefined);
    expect(question.text).toContain("{current}");
    expect(question.text).toContain("{total}");
    expect(formatMessage(question.text, { current: 2, total: 5 })).toContain("2");
  });

  it("keeps every main catalog registered in CATALOGS for the runtime resolver", () => {
    expect([...CATALOGS.keys()].sort()).toEqual(registryTags);
  });
});
