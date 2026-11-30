import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  bundledRegistry,
  loadRegistry,
  lookupLanguage,
  type LanguageEntry,
} from "../src/language/registry.js";
import { normaliseLanguageTag } from "../src/language/tags.js";

const SEED = 20241118;
const RUNS = 200;

const syntheticEntry = {
  bcp47: "qq-Qqqq",
  iso6393: "qqq",
  script: "Qqqq",
  dir: "rtl",
  nativeName: "Synthetic",
  englishName: "Synthetic",
  tier: "text_only",
  review: { consent: "missing", redFlags: "missing", medicineInstructions: "missing", tts: "missing" },
} as const;

const knownBases = new Set(bundledRegistry.map((entry) => entry.bcp47.split("-")[0]));

describe("language registry", () => {
  it("loads the bundled registry with every required demo and test language", () => {
    const tags = bundledRegistry.map((entry) => entry.bcp47);
    for (const tag of ["hi", "hi-Latn", "ta", "en", "ar", "fr", "es"]) {
      expect(tags).toContain(tag);
    }
  });

  it("rejects malformed data with a fixed message that omits the raw values", () => {
    const bad = [{ ...syntheticEntry, bcp47: "Qq_Qqqq", secretNote: "synthetic-marker" }];
    let caught: unknown;
    try {
      loadRegistry(bad);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Language registry failed validation");
    expect((caught as Error).message).not.toContain("synthetic-marker");
  });

  it("rejects duplicate tags and non-canonical tags", () => {
    expect(() => loadRegistry([syntheticEntry, syntheticEntry])).toThrow("Language registry failed validation");
    expect(() => loadRegistry([{ ...syntheticEntry, bcp47: "QQ-qqqq" }])).toThrow();
  });

  it("normalises case and underscores to canonical BCP-47", () => {
    expect(normaliseLanguageTag("HI_latn")).toBe("hi-Latn");
    expect(normaliseLanguageTag("en_in")).toBe("en-IN");
    expect(normaliseLanguageTag("  ta  ")).toBe("ta");
  });

  it("returns the Tamil entry as full_voice and the Hinglish entry as its own tag", () => {
    expect(lookupLanguage(bundledRegistry, "ta").tier).toBe("full_voice");
    expect(lookupLanguage(bundledRegistry, "hi_Latn").bcp47).toBe("hi-Latn");
  });

  it("F9: a base entry is not returned when the requested script differs from its script", () => {
    const taLatn = lookupLanguage(bundledRegistry, "ta-Latn");
    expect(taLatn.tier).toBe("record_only");
    expect(taLatn.bcp47).toBe("ta-Latn");
    const arLatn = lookupLanguage(bundledRegistry, "ar-Latn");
    expect(arLatn.tier).toBe("record_only");
    expect(arLatn.dir).toBe("ltr");
  });

  it("F9: region and matching script subtags still resolve to the registry entry", () => {
    expect(lookupLanguage(bundledRegistry, "hi-Latn-IN").bcp47).toBe("hi-Latn");
    expect(lookupLanguage(bundledRegistry, "ta-Taml").bcp47).toBe("ta");
    expect(lookupLanguage(bundledRegistry, "hi-IN").bcp47).toBe("hi");
    expect(lookupLanguage(bundledRegistry, "en-Latn-GB").bcp47).toBe("en");
  });
});

describe("language properties", () => {
  it("P1: every valid registry entry parses and looks up to itself", () => {
    fc.assert(
      fc.property(fc.constantFrom(...bundledRegistry), (entry: LanguageEntry) => {
        expect(loadRegistry([entry])).toEqual([entry]);
        expect(lookupLanguage(bundledRegistry, entry.bcp47)).toEqual(entry);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P2a: case and underscore variants of a registry tag find the same entry", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...bundledRegistry.map((entry) => entry.bcp47)),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        fc.boolean(),
        (tag, flips, useUnderscore) => {
          const variant = [...tag]
            .map((char, index) => {
              const flip = flips[index % flips.length] ?? false;
              return flip ? char.toUpperCase() : char.toLowerCase();
            })
            .join("")
            .replaceAll("-", useUnderscore ? "_" : "-");
          expect(lookupLanguage(bundledRegistry, variant).bcp47).toBe(tag);
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P2b: a region variant of a known language falls back to the base entry", () => {
    const bases = bundledRegistry.filter((entry) => !entry.bcp47.includes("-")).map((entry) => entry.bcp47);
    fc.assert(
      fc.property(fc.constantFrom(...bases), fc.stringMatching(/^[A-Z]{2}$/), (base, region) => {
        expect(lookupLanguage(bundledRegistry, `${base}-${region}`).bcp47).toBe(base);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P2c: an unknown tag returns record-only with its exact spelling and never English", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{2,3}$/),
        fc.option(fc.stringMatching(/^[A-Z]{2}$/), { nil: undefined }),
        (base, region) => {
          fc.pre(!knownBases.has(base));
          const requested = region === undefined ? base : `${base}-${region}`;
          const entry = lookupLanguage(bundledRegistry, requested);
          expect(entry.tier).toBe("record_only");
          expect(entry.bcp47).toBe(requested);
          expect(entry.englishName).not.toBe("English");
          expect(entry.iso6393).toBe("und");
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
