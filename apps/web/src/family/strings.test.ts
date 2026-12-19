import { describe, expect, it } from "vitest";
import { CATALOGS } from "../i18n/catalogs";
import { parseCatalog } from "../i18n/catalog";
import arStrings from "./strings/ar.json";
import enStrings from "./strings/en.json";
import esStrings from "./strings/es.json";
import frStrings from "./strings/fr.json";
import hiStrings from "./strings/hi.json";
import hiLatnStrings from "./strings/hi-Latn.json";
import taStrings from "./strings/ta.json";

const RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

describe("family catalog split (size fix)", () => {
  it("asserts key parity across the seven family locale modules", () => {
    const keySets = Object.entries(RAW).map(([tag, raw]) => {
      const catalog = parseCatalog(tag, raw);
      return Object.keys(catalog).sort();
    });
    const [first, ...rest] = keySets;
    for (const keys of rest) expect(keys).toEqual(first);
    expect(first?.length).toBeGreaterThan(0);
  });

  it("keeps family keys out of the main catalogs until registration", () => {
    // Registration is a module side effect of the family screens; this file
    // deliberately does not import them, so main catalogs stay family-free…
    const en = CATALOGS.get("en");
    expect(en?.["family.title"]).toBeUndefined();
    expect(en?.["share.title"]).toBeUndefined();
  });

  it("registers family keys into the shared catalogs on import", async () => {
    await import("./strings");
    const en = CATALOGS.get("en");
    expect(en?.["family.title"]?.text).toBe("Family");
    expect(en?.["share.title"]).toBeDefined();
    expect(en?.["contribute.title"]).toBeDefined();
    // …and the main catalogs remain disjoint (no duplicate keys).
    expect(
      Object.keys(en ?? {}).filter(
        (key) => key.startsWith("family.") || key.startsWith("share.") || key.startsWith("contribute."),
      ),
    ).toHaveLength(Object.keys(enStrings).length);
  });
});
