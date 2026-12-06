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
  screening: {
    answers: Record<string, "yes" | "no" | "unsure" | "unparseable" | "missing">;
    languagesSpoken: string[];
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

  it("carries structured screening inputs and evaluable medicine mentions for the deterministic harness", () => {
    const validAnswers = new Set(["yes", "no", "unsure", "unparseable", "missing"]);
    const questionIds = new Set(["q_breathing", "q_chest_pain"]);
    for (const item of cases) {
      // Labels are not derived from inputs; inputs are stored explicitly so
      // the harness feeds exactly these answers/languages to evaluateRedFlags.
      expect(item.screening.languagesSpoken).toContain(item.languageTag);
      for (const [questionId, answer] of Object.entries(item.screening.answers)) {
        expect(questionIds.has(questionId)).toBe(true);
        expect(validAnswers.has(answer)).toBe(true);
      }
    }
    // Medicine preservation must be evaluable: four cases mention (name and
    // strength of) their medicineReference in the transcript.
    const mentions = cases.filter(
      (item) =>
        item.medicineReference !== null &&
        item.transcript.includes(item.medicineReference.name) &&
        item.transcript.includes(item.medicineReference.strength),
    );
    expect(mentions.map((item) => item.id)).toEqual([
      "en-medicine-01",
      "hi-medicine-01",
      "ta-medicine-01",
      "ar-medicine-01",
    ]);
    // The manifest declares the synthetic metrics available and keeps
    // real-patient metrics uncollected.
    const availability = (manifest as { metricAvailability: Record<string, string> }).metricAvailability;
    expect(availability.redFlagSensitivity).toBe("available_synthetic");
    expect(availability.medicinePreservation).toBe("available_synthetic");
    expect(availability.redaction).toBe("available_synthetic");
    expect(availability.transcriptQuality).toBe("not_collected_in_prototype");
    expect(availability.nativeSpeakerReview).toBe("not_collected_in_prototype");
  });

  it("plants only synthetic structured identifiers in the DPDP redaction fixtures", () => {
    const corpus = JSON.parse(readFileSync(resolve(root, "evaluation/fixtures/redaction.json"), "utf8")) as {
      schemaVersion: string;
      packReview: string;
      entries: Array<{ id: string; input: string; identifiers: string[]; control: boolean }>;
    };
    expect(corpus.schemaVersion).toBe("E11-redaction-1");
    expect(corpus.packReview).toBe("machine_draft");
    let plantedTotal = 0;
    for (const item of corpus.entries) {
      expect(item.input.length).toBeGreaterThan(0);
      for (const value of item.identifiers) {
        plantedTotal += 1;
        expect(item.input).toContain(value);
      }
      if (item.control) expect(item.identifiers).toEqual([]);
    }
    expect(plantedTotal).toBe(10);
    expect(corpus.entries.filter((item) => item.control)).toHaveLength(5);
  });

  it("does not encode collected clinical or native-speaker results", () => {
    expect(manifest.status).toContain("pending");
    expect(manifest).not.toHaveProperty("results");
    expect(manifest).not.toHaveProperty("nativeSpeakerApproval");
    expect(manifest).not.toHaveProperty("accuracy");
  });
});
