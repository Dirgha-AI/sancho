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

describe("research catalog split (size fix)", () => {
  it("asserts key parity across the seven research locale modules", () => {
    const keySets = Object.entries(RAW).map(([tag, raw]) => Object.keys(parseCatalog(tag, raw)).sort());
    const [first, ...rest] = keySets;
    for (const keys of rest) expect(keys).toEqual(first);
    expect(first?.length).toBeGreaterThan(0);
  });

  it("registers research keys into the shared catalogs on import", async () => {
    const enBefore = CATALOGS.get("en");
    expect(enBefore?.["research.title"]).toBeUndefined();
    await import("./strings");
    const en = CATALOGS.get("en");
    expect(en?.["research.title"]).toBeDefined();
    expect(
      Object.keys(en ?? {}).filter((key) => key.startsWith("research.")),
    ).toHaveLength(Object.keys(enStrings).length);
  });

  it("keeps research keys out of the main catalogs", async () => {
    const main = JSON.parse(
      await import("node:fs").then(({ readFileSync }) =>
        readFileSync(new URL("../i18n/strings/en.json", import.meta.url), "utf8"),
      ),
    ) as Record<string, unknown>;
    expect(Object.keys(main).filter((key) => key.startsWith("research."))).toEqual([]);
  });
});
