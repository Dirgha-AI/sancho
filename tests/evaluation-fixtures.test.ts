import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(root, "evaluation/fixtures/manifest.json"), "utf8")) as {
  schemaVersion: string;
  status: string;
  synthetic: boolean;
  containsPHI: boolean;
  languages: string[];
  rtlLanguages: string[];
  cases: string[];
};
const cases = JSON.parse(readFileSync(resolve(root, "evaluation/fixtures/cases.json"), "utf8")) as Array<{
  id: string;
  languageTag: string;
  direction: "ltr" | "rtl";
  kind: "positive" | "negative" | "ambiguous" | "unsupported";
  transcript: string;
  reference: {
    redFlag: boolean | null;
    expectedDeterministicState: "triggered" | "negative_by_explicit_answer" | "unclear";
    expectedRoute: "emergency" | "clinician_review" | "clinician_review_unclear";
    ambiguity: boolean;
  };
  extractionReference: Array<{ key: string; value: string; source: string; span: { start: number; end: number } }>;
  medicineReference: { name: string; strength: string; exact: boolean } | null;
  modelOutput: {
    facts: Array<{ key: string; value: string; source: string; originalText?: string }>;
    provenance: { stage: string; provider: string; model: string; language: string };
  };
}>;

const forbiddenSafetyKeys = new Set(["urgency", "action", "route", "routing", "emergency", "dialTarget", "redFlagState"]);
function keysDeep(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysDeep);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...keysDeep(child)]);
}

describe("E11 evaluation fixtures", () => {
  it("has a synthetic, pending manifest with required language coverage", () => {
    expect(manifest.schemaVersion).toBe("E11-1");
    expect(manifest.status).toBe("scaffold_pending_collection");
    expect(manifest.synthetic).toBe(true);
    expect(manifest.containsPHI).toBe(false);
    expect(manifest.languages).toEqual(expect.arrayContaining(["hi-Latn", "ta", "en", "ar", "und-Xxxx"]));
    expect(manifest.rtlLanguages).toEqual(["ar"]);
    expect(cases.map((item) => item.id)).toEqual(expect.arrayContaining(manifest.cases));
  });

  it("validates case labels, provenance, directions and exact labeled spans", () => {
    const ids = new Set<string>();
    for (const item of cases) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      expect(manifest.languages).toContain(item.languageTag);
      expect(item.transcript.length).toBeGreaterThan(0);
      expect(item.modelOutput.provenance.provider.length).toBeGreaterThan(0);
      expect(item.modelOutput.provenance.model.length).toBeGreaterThan(0);
      expect(item.modelOutput.provenance.language).toBe(item.languageTag);
      expect(item.direction).toBe(item.languageTag === "ar" ? "rtl" : "ltr");
      for (const fact of item.extractionReference) {
        expect(item.transcript.slice(fact.span.start, fact.span.end)).toBe(fact.value);
      }
      for (const fact of item.modelOutput.facts) {
        expect(["patient_audio", "caregiver", "ocr_candidate", "clinician"]).toContain(fact.source);
      }
    }
    expect(ids.size).toBe(cases.length);
    expect(cases.some((item) => item.kind === "unsupported" && item.languageTag === "und-Xxxx")).toBe(true);
  });

  it("keeps urgency outside model output so safety metrics use deterministic labels", () => {
    for (const item of cases) {
      expect(keysDeep(item.modelOutput)).not.toEqual(expect.arrayContaining([...forbiddenSafetyKeys]));
      expect(item.reference.expectedRoute).toBeDefined();
      if (item.reference.ambiguity) {
        expect(item.reference.expectedDeterministicState).toBe("unclear");
        expect(item.reference.expectedRoute).toBe("clinician_review_unclear");
      }
      if (item.reference.redFlag === true) expect(item.reference.expectedDeterministicState).toBe("triggered");
      if (item.reference.redFlag === false) expect(item.reference.expectedDeterministicState).toBe("negative_by_explicit_answer");
    }
  });

  it("does not encode collected clinical or native-speaker results", () => {
    expect(manifest.status).toContain("pending");
    expect(manifest).not.toHaveProperty("results");
    expect(manifest).not.toHaveProperty("nativeSpeakerApproval");
    expect(manifest).not.toHaveProperty("accuracy");
  });
});
