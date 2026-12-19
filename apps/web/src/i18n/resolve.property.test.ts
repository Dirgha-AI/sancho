import { bundledRegistry, lookupLanguage, type LanguageEntry, type ReviewStatus } from "@sancho/core";
import fc from "fast-check";
import { describe, it } from "vitest";
import { CLINICAL_KINDS, parseCatalog, type Catalog, type ClinicalKind } from "./catalog";
import { applyDocumentLanguage, documentAttributes, resolveString } from "./resolve";

const reviewArb = fc.constantFrom<ReviewStatus>("reviewed", "machine_draft", "missing");
const kindArb = fc.constantFrom<ClinicalKind | null>(null, ...CLINICAL_KINDS);
const textArb = fc.string({ minLength: 1, maxLength: 40 });
const KEY = "test.key";

/** An English-based registry entry, with every review flag set to `reviewed`. */
function fullyReviewed(tag: string): LanguageEntry {
  const base = lookupLanguage(bundledRegistry, "en");
  return {
    ...base,
    bcp47: tag,
    review: { consent: "reviewed", redFlags: "reviewed", medicineInstructions: "reviewed", tts: "reviewed" },
  };
}

function catalogWith(tag: string, text: string, review: ReviewStatus, clinical: ClinicalKind | null): Catalog {
  // A missing entry must have empty text, so an arbitrary text is only kept for the other reviews.
  const entryText = review === "missing" ? "" : text;
  return parseCatalog(tag, { [KEY]: { text: entryText, review, clinical } });
}

// Property 1: a reviewed catalog entry, with a matching registry flag, is shown in the active language.
// Validates Requirement 4.5.
describe("Property 1: reviewed active text is shown", () => {
  it("returns the active text with no notice and no draft flag", () => {
    fc.assert(
      fc.property(textArb, kindArb, (text, kind) => {
        const active = fullyReviewed("xx-Test");
        const catalogs = new Map([["xx-Test", catalogWith("xx-Test", text, "reviewed", kind)]]);
        const result = resolveString(KEY, active, [active], catalogs, () => undefined);
        return result.text === text && result.source === "active" && !result.notReviewed && !result.draft;
      }),
    );
  });
});

// Property 2: an unreviewed clinical text never shows as reviewed. Validates Requirement 4.5.
describe("Property 2: unreviewed clinical text is never shown as reviewed", () => {
  it("falls back to reviewed text with the notice, or shows no text", () => {
    fc.assert(
      fc.property(
        textArb,
        reviewArb,
        reviewArb,
        reviewArb,
        fc.constantFrom<ClinicalKind>(...CLINICAL_KINDS),
        (text, activeReview, englishReview, hindiReview, kind) => {
          const active = lookupLanguage(bundledRegistry, "ta");
          const catalogs = new Map<string, Catalog>([
            ["ta", catalogWith("ta", text, activeReview, kind)],
            ["en", catalogWith("en", `${text}-en`, englishReview, kind)],
            ["hi", catalogWith("hi", `${text}-hi`, hindiReview, kind)],
          ]);
          const result = resolveString(KEY, active, bundledRegistry, catalogs, () => undefined);
          if (result.draft) {
            return false;
          }
          if (result.text === "") {
            return result.source === "missing" && result.notReviewed;
          }
          return result.notReviewed && (result.source === "english" || result.source === "hindi");
        },
      ),
    );
  });
});

// Property 3: a key missing from the active catalog is reported, and English is shown when it has text.
// Validates Requirement 4.6.
describe("Property 3: missing keys are reported and fall back to English", () => {
  it("calls onMissing with the key and tag, and uses English non-clinical text", () => {
    fc.assert(
      fc.property(textArb, fc.constantFrom<ReviewStatus>("reviewed", "machine_draft"), (text, englishReview) => {
        const active = lookupLanguage(bundledRegistry, "hi");
        const catalogs = new Map<string, Catalog>([
          ["hi", parseCatalog("hi", {})],
          ["en", catalogWith("en", text, englishReview, null)],
        ]);
        const missing: [string, string][] = [];
        const result = resolveString(KEY, active, bundledRegistry, catalogs, (key, tag) => missing.push([key, tag]));
        return (
          missing.length === 1 &&
          missing[0]?.[0] === KEY &&
          missing[0]?.[1] === "hi" &&
          result.text === text &&
          result.source === "english" &&
          result.draft === true &&
          result.notReviewed === true
        );
      }),
    );
  });
});

// Property 4: the document attributes match the registry entry, for any registry entry.
// Validates Requirement 4.1.
describe("Property 4: document attributes match the registry entry", () => {
  it("returns the tag as lang and the direction, and sets both on the root", () => {
    fc.assert(
      fc.property(fc.constantFrom(...bundledRegistry), (entry) => {
        const expected = { lang: entry.bcp47, dir: entry.dir };
        const attributes = new Map<string, string>();
        applyDocumentLanguage({ setAttribute: (name, value) => attributes.set(name, value) }, entry);
        return (
          JSON.stringify(documentAttributes(entry)) === JSON.stringify(expected) &&
          attributes.get("lang") === expected.lang &&
          attributes.get("dir") === expected.dir
        );
      }),
    );
  });
});
