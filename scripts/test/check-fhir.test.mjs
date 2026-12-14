import { describe, expect, it } from "vitest";
import { buildSyntheticBundles, parseValidatorSummaries } from "../check-fhir.mjs";
import { validateFhirR4Bundle } from "../../packages/core/dist/index.js";

const URN_UUID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function resourcesOf(bundle, type) {
  return bundle.entry.filter((entry) => entry.resource.resourceType === type).map((entry) => entry.resource);
}

describe("check-fhir synthetic bundle set", () => {
  it("builds the three synthetic cases and every bundle passes the structural check", () => {
    const bundles = buildSyntheticBundles();
    expect(bundles.map(({ name }) => name)).toEqual(["base", "approved-medication", "english-only"]);
    for (const { bundle } of bundles) {
      expect(validateFhirR4Bundle(bundle)).toEqual([]);
    }
  });

  it("emits an absolute valid-UUID fullUrl per entry, no total, and resolvable references", () => {
    for (const { bundle } of buildSyntheticBundles()) {
      expect("total" in bundle).toBe(false);
      const fullUrls = new Set(bundle.entry.map((entry) => entry.fullUrl));
      for (const entry of bundle.entry) expect(entry.fullUrl).toMatch(URN_UUID);
      for (const entry of bundle.entry) {
        const text = JSON.stringify(entry.resource);
        for (const match of text.matchAll(/"reference":"(urn:uuid:[^"]+)"/g)) {
          expect(fullUrls.has(match[1])).toBe(true);
        }
      }
    }
  });

  it("wraps DocumentReference content in an Attachment with the text language", () => {
    const byName = Object.fromEntries(buildSyntheticBundles().map(({ name, bundle }) => [name, bundle]));
    const baseAttachments = resourcesOf(byName["base"], "DocumentReference")[0].content.map(
      (item) => item.attachment,
    );
    expect(baseAttachments.map((a) => [a.title, a.language])).toEqual([
      ["Original-language evidence", "hi"],
      ["English translation", "en"],
    ]);
    const englishAttachments = resourcesOf(byName["english-only"], "DocumentReference")[0].content.map(
      (item) => item.attachment,
    );
    expect(englishAttachments).toHaveLength(1);
    expect(englishAttachments[0].language).toBe("en");
  });

  it("carries the approved medication as a MedicationRequest with a source provenance entity", () => {
    const byName = Object.fromEntries(buildSyntheticBundles().map(({ name, bundle }) => [name, bundle]));
    expect(resourcesOf(byName["base"], "MedicationRequest")).toEqual([]);
    const approved = byName["approved-medication"];
    expect(resourcesOf(approved, "MedicationRequest")).toHaveLength(1);
    const provenance = resourcesOf(approved, "Provenance")[0];
    const medicationFullUrl = approved.entry.find(
      (entry) => entry.resource.resourceType === "MedicationRequest",
    ).fullUrl;
    expect(provenance.entity).toContainEqual({ role: "source", what: { reference: medicationFullUrl } });
    for (const entity of provenance.entity) {
      expect(typeof entity.role).toBe("string");
      expect(entity.what).toEqual({ reference: expect.stringMatching(URN_UUID) });
    }
  });
});

describe("check-fhir validator summary parsing", () => {
  it("parses a success summary", () => {
    expect(parseValidatorSummaries("Success: 0 errors, 7 warnings, 0 notes")).toEqual([
      { errors: 0, warnings: 7 },
    ]);
  });

  it("parses a failure summary and sums multiple summaries", () => {
    const output = "*FAILURE*: 22 errors, 8 warnings, 0 notes\nSuccess: 0 errors, 1 warning, 0 notes";
    expect(parseValidatorSummaries(output)).toEqual([
      { errors: 22, warnings: 8 },
      { errors: 0, warnings: 1 },
    ]);
  });

  it("returns no summaries for unrelated output", () => {
    expect(parseValidatorSummaries("Loaded FHIR - 8265 resources")).toEqual([]);
  });
});
