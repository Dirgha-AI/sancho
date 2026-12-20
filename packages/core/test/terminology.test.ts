import { describe, expect, it } from "vitest";
import {
  CoreValidationError,
  attributionFor,
  buildCodeableConcept,
  buildCoding,
  bundledLocalSubset,
  bundledTerminologyRegister,
  codeSystemBySystem,
  codeableConceptForEntry,
  findCodeSystem,
  loadCachedSubset,
  loadTerminologyRegister,
  mapFactKeyToCode,
  scanForPhi,
  searchCachedSubset,
  type TerminologyCodeSystem,
} from "../src/index.js";

function localFixtureEntry(): TerminologyCodeSystem {
  const entry = findCodeSystem(bundledTerminologyRegister, "local-fixture");
  if (entry === undefined) throw new Error("local-fixture missing");
  return entry;
}

function loincEntry(): TerminologyCodeSystem {
  const entry = findCodeSystem(bundledTerminologyRegister, "loinc");
  if (entry === undefined) throw new Error("loinc missing");
  return entry;
}

function subsetFor(
  codeSystemId: string,
  attribution: string,
  entries: readonly Record<string, unknown>[],
): Record<string, unknown> {
  return {
    format: "sancho-terminology-subset@1",
    fixture: true,
    cleanRoom: true,
    label: "Synthetic test subset",
    codeSystemId,
    source: "synthetic-test",
    licence: "test",
    attribution,
    redistributionAllowed: true,
    entries,
  };
}

describe("terminology licence register", () => {
  it("registers SNOMED CT, LOINC, ICD-10, ICD-11, UCUM and the local clean-room fixture", () => {
    expect(bundledTerminologyRegister.map((entry) => entry.id)).toEqual([
      "snomed-ct",
      "loinc",
      "icd-10",
      "icd-11",
      "ucum",
      "local-fixture",
    ]);
  });

  it("carries licence, source URL, redistribution flag and attribution for every system", () => {
    for (const entry of bundledTerminologyRegister) {
      expect(entry.licence.length).toBeGreaterThan(0);
      expect(entry.licenceUrl).toMatch(/^(https?:\/\/|urn:)/);
      expect(entry.sourceUrl).toMatch(/^(https?:\/\/|urn:)/);
      expect(entry.requiredAttribution.length).toBeGreaterThan(0);
      expect(typeof entry.redistributionAllowed).toBe("boolean");
      if (!entry.redistributionAllowed) expect(entry.maxBundledCodes).toBe(0);
    }
  });

  it("keeps licensed clinical terminologies metadata-only with zero bundled codes", () => {
    for (const id of ["snomed-ct", "icd-10", "icd-11", "ucum"]) {
      const entry = findCodeSystem(bundledTerminologyRegister, id);
      expect(entry).toBeDefined();
      expect(entry?.redistributionAllowed).toBe(false);
      expect(entry?.maxBundledCodes).toBe(0);
      expect(entry?.bundledContent).toBe(false);
    }
    const snomed = findCodeSystem(bundledTerminologyRegister, "snomed-ct");
    expect(snomed?.licence).toMatch(/NRCeS/);
    expect(snomed?.licence).toMatch(/MLDS/);
    expect(snomed?.requiredAttribution).toMatch(/NRCeS\/MLDS/);
    expect(snomed?.system).toBe("http://snomed.info/sct");
  });

  it("records attribution terms for LOINC, ICD-10/11 and UCUM", () => {
    const loinc = loincEntry();
    expect(loinc.system).toBe("http://loinc.org");
    expect(loinc.redistributionAllowed).toBe(true);
    expect(loinc.registrationStatus).toBe("attribution_required");
    expect(loinc.requiredAttribution).toMatch(/Regenstrief/);
    expect(loinc.licenceUrl).toContain("loinc.org/kb/license");

    const icd10 = findCodeSystem(bundledTerminologyRegister, "icd-10");
    expect(icd10?.system).toBe("http://hl7.org/fhir/sid/icd-10");
    expect(icd10?.authority).toMatch(/World Health Organization/);
    expect(icd10?.requiredAttribution).toMatch(/World Health Organization/);

    const icd11 = findCodeSystem(bundledTerminologyRegister, "icd-11");
    expect(icd11?.system).toBe("http://id.who.int/icd/release/11/mms");
    expect(icd11?.licence).toMatch(/CC BY-ND 3\.0 IGO/);
    expect(icd11?.requiredAttribution).toMatch(/CC BY-ND 3\.0 IGO/);

    const ucum = findCodeSystem(bundledTerminologyRegister, "ucum");
    expect(ucum?.system).toBe("http://unitsofmeasure.org");
    expect(ucum?.licenceUrl).toContain("ucum.org");
    expect(ucum?.registrationStatus).toBe("unverified");
  });

  it("looks up code systems by register id or FHIR system URI and returns attribution", () => {
    expect(findCodeSystem(bundledTerminologyRegister, "http://loinc.org")?.id).toBe("loinc");
    expect(codeSystemBySystem(bundledTerminologyRegister, "http://snomed.info/sct")?.id).toBe("snomed-ct");
    expect(attributionFor(bundledTerminologyRegister, "loinc")).toBe(loincEntry().requiredAttribution);
    expect(attributionFor(bundledTerminologyRegister, "urn:unknown")).toBeUndefined();
  });

  it("rejects malformed registers with a fixed error message", () => {
    const base = localFixtureEntry();
    const badCases: unknown[] = [
      "not-an-array",
      [{ ...base, licence: "" }],
      [{ ...base, requiredAttribution: "" }],
      [{ ...base, system: "not a uri" }],
      [{ ...base, redistributionAllowed: false, maxBundledCodes: 1, bundledContent: false }],
      [{ ...base, bundledContent: true, redistributionAllowed: false, maxBundledCodes: 0 }],
      [base, { ...base }],
      [base, { ...loincEntry(), system: base.system }],
    ];
    for (const raw of badCases) {
      expect(() => loadTerminologyRegister(raw)).toThrow(CoreValidationError);
      try {
        loadTerminologyRegister(raw);
      } catch (error) {
        expect((error as Error).message).toBe("Terminology register failed validation");
      }
    }
  });
});

describe("FHIR coding builder", () => {
  it("builds a Coding from a registered system and trims code/display", () => {
    expect(
      buildCoding({ system: "http://loinc.org", code: " 8867-4 ", display: " Heart rate " }),
    ).toEqual({ system: "http://loinc.org", code: "8867-4", display: "Heart rate" });
    expect(buildCoding({ system: "urn:sancho:terminology:local-fixture", code: "LOCAL-FEVER" })).toEqual({
      system: "urn:sancho:terminology:local-fixture",
      code: "LOCAL-FEVER",
    });
  });

  it("fails closed on unknown systems and malformed codes or displays", () => {
    const badInputs = [
      { system: "urn:unknown:system", code: "X" },
      { system: "http://loinc.org", code: "" },
      { system: "http://loinc.org", code: "   " },
      { system: "http://loinc.org", code: "code with space" },
      { system: "http://loinc.org", code: "bad\u0000code" },
      { system: "http://loinc.org", code: "8867-4", display: "  " },
      { system: "http://loinc.org", code: "x".repeat(129) },
    ];
    for (const input of badInputs) {
      expect(() => buildCoding(input)).toThrow(CoreValidationError);
      try {
        buildCoding(input);
      } catch (error) {
        expect((error as Error).message).toBe("Terminology coding failed validation");
      }
    }
  });

  it("builds a CodeableConcept with validated codings and text", () => {
    const concept = buildCodeableConcept({
      codings: [
        { system: "http://loinc.org", code: "8867-4", display: "Heart rate" },
        { system: "urn:sancho:terminology:local-fixture", code: "LOCAL-FEVER" },
      ],
      text: "Vital sign",
    });
    expect(concept).toEqual({
      coding: [
        { system: "http://loinc.org", code: "8867-4", display: "Heart rate" },
        { system: "urn:sancho:terminology:local-fixture", code: "LOCAL-FEVER" },
      ],
      text: "Vital sign",
    });
    expect(buildCodeableConcept({ codings: [], text: "Plain text only" })).toEqual({
      coding: [],
      text: "Plain text only",
    });
    expect(() => buildCodeableConcept({ codings: [] })).toThrow(CoreValidationError);
    expect(() =>
      buildCodeableConcept({ codings: [{ system: "urn:unknown", code: "X" }] }),
    ).toThrow(CoreValidationError);
  });
});

describe("offline cached terminology subset", () => {
  it("loads the bundled clean-room fixture with its attribution and mapping", () => {
    expect(bundledLocalSubset.fixture).toBe(true);
    expect(bundledLocalSubset.cleanRoom).toBe(true);
    expect(bundledLocalSubset.codeSystem.id).toBe("local-fixture");
    expect(bundledLocalSubset.entries).toHaveLength(5);
    expect(bundledLocalSubset.attribution).toBe(localFixtureEntry().requiredAttribution);
    expect(bundledLocalSubset.label).toMatch(/Clean-room/);
    expect(bundledLocalSubset.entries.every((entry) => entry.display.startsWith("Synthetic fixture term:"))).toBe(
      true,
    );
  });

  it("searches case-insensitively by code, display and fact key and honours the limit", () => {
    expect(searchCachedSubset(bundledLocalSubset, "fever").map((entry) => entry.code)).toEqual([
      "LOCAL-FEVER",
    ]);
    expect(searchCachedSubset(bundledLocalSubset, "local-chest").map((entry) => entry.code)).toEqual([
      "LOCAL-CHEST-PAIN",
    ]);
    expect(searchCachedSubset(bundledLocalSubset, "CHEST_PAIN").map((entry) => entry.code)).toEqual([
      "LOCAL-CHEST-PAIN",
    ]);
    expect(searchCachedSubset(bundledLocalSubset, "synthetic", 2)).toHaveLength(2);
    expect(searchCachedSubset(bundledLocalSubset, "zzz")).toEqual([]);
  });

  it("maps local fact keys to cached codes and fails closed on unknown keys", () => {
    expect(mapFactKeyToCode(bundledLocalSubset, "fever")?.code).toBe("LOCAL-FEVER");
    expect(mapFactKeyToCode(bundledLocalSubset, "cough")?.code).toBe("LOCAL-COUGH");
    expect(mapFactKeyToCode(bundledLocalSubset, "chest_pain")?.code).toBe("LOCAL-CHEST-PAIN");
    expect(mapFactKeyToCode(bundledLocalSubset, "headache")?.code).toBe("LOCAL-HEADACHE");
    expect(mapFactKeyToCode(bundledLocalSubset, "diarrhoea")?.code).toBe("LOCAL-DIARRHOEA");
    expect(mapFactKeyToCode(bundledLocalSubset, "not-a-fact")).toBeUndefined();
    expect(mapFactKeyToCode(bundledLocalSubset, "FEVER")).toBeUndefined();
  });

  it("builds a FHIR CodeableConcept for a cached entry using the catalog", () => {
    const entry = mapFactKeyToCode(bundledLocalSubset, "fever");
    expect(entry).toBeDefined();
    expect(codeableConceptForEntry(bundledLocalSubset, entry!)).toEqual({
      coding: [
        {
          system: "urn:sancho:terminology:local-fixture",
          code: "LOCAL-FEVER",
          display: "Synthetic fixture term: fever",
        },
      ],
    });
  });

  it("accepts a minimal attributed LOINC subset within the cap and rejects over-cap or unlicensed systems", () => {
    const loinc = loincEntry();
    const entries = [
      { code: "8867-4", display: "Heart rate" },
      { code: "8310-5", display: "Body temperature" },
    ];
    const loaded = loadCachedSubset(subsetFor("loinc", loinc.requiredAttribution, entries));
    expect(loaded.codeSystem.id).toBe("loinc");
    expect(loaded.attribution).toBe(loinc.requiredAttribution);

    const tooMany = Array.from({ length: loinc.maxBundledCodes + 1 }, (_value, index) => ({
      code: `CODE-${index}`,
      display: `Synthetic ${index}`,
    }));
    expect(() => loadCachedSubset(subsetFor("loinc", loinc.requiredAttribution, tooMany))).toThrow(
      CoreValidationError,
    );

    const snomed = findCodeSystem(bundledTerminologyRegister, "snomed-ct")!;
    expect(() =>
      loadCachedSubset(
        subsetFor("snomed-ct", snomed.requiredAttribution, [{ code: "123", display: "Synthetic" }]),
      ),
    ).toThrow(CoreValidationError);
  });

  it("rejects missing metadata, attribution mismatch, unknown systems, duplicates and extra fields", () => {
    const attribution = localFixtureEntry().requiredAttribution;
    const entry = { code: "LOCAL-X", display: "Synthetic fixture term: x" };
    const valid = subsetFor("local-fixture", attribution, [entry]);
    const badCases: unknown[] = [
      { ...valid, licence: "" },
      { ...valid, attribution: "Wrong attribution" },
      { ...valid, source: "" },
      { ...valid, redistributionAllowed: false },
      { ...valid, fixture: undefined },
      { ...valid, codeSystemId: "urn:unknown" },
      { ...valid, entries: [] },
      { ...valid, entries: [entry, entry] },
      { ...valid, entries: [{ ...entry, patientName: "Synthetic Person" }] },
      { ...valid, patientName: "Synthetic Person" },
      { ...valid, format: "other-format" },
    ];
    for (const raw of badCases) {
      expect(() => loadCachedSubset(raw)).toThrow(CoreValidationError);
      try {
        loadCachedSubset(raw);
      } catch (error) {
        expect((error as Error).message).toBe("Terminology subset failed validation");
      }
    }
  });

  it("keeps the bundled fixture PHI-free", () => {
    const text = bundledLocalSubset.entries
      .flatMap((entry) => [entry.code, entry.display, entry.factKey ?? ""])
      .join("\n");
    expect(scanForPhi(text).clean).toBe(true);
    expect(scanForPhi(bundledLocalSubset.label).clean).toBe(true);
    expect(scanForPhi(bundledLocalSubset.attribution).clean).toBe(true);
  });
});
