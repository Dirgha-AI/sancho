import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { wilsonInterval } from "../evaluation/ci.mjs";
import {
  HARNESS_VERSION,
  buildReviewedHarnessPack,
  computeMetrics,
  scoreExtraction,
  scoreMedicinePreservation,
  scoreRedFlags,
  stratumOf,
} from "../evaluation/metrics.mjs";

const root = resolve(import.meta.dirname, "..");

type Estimate = {
  value: number | null;
  numerator: number;
  denominator: number;
  lower: number | null;
  upper: number | null;
  halfWidth: number | null;
  status: string;
  reason?: string;
};

function redFlagCase(overrides: Record<string, unknown>) {
  return {
    id: "synthetic-case",
    languageTag: "en",
    direction: "ltr",
    kind: "positive",
    transcript: "Synthetic sample.",
    screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["en"] },
    reference: {
      redFlag: true,
      expectedDeterministicState: "triggered",
      expectedRoute: "emergency",
      ambiguity: false,
    },
    extractionReference: [],
    medicineReference: null,
    modelOutput: { facts: [], provenance: { stage: "asr", provider: "fixture", model: "synthetic-1", language: "en" } },
    ...overrides,
  };
}

describe("Wilson score intervals (evaluation/ci.mjs)", () => {
  it("matches the verified design vectors", () => {
    const a = wilsonInterval(135, 150);
    expect(Math.abs((a.lower as number) - 0.842)).toBeLessThan(0.001);
    expect(Math.abs((a.upper as number) - 0.938)).toBeLessThan(0.001);
    const allPass = wilsonInterval(100, 100);
    expect(Math.abs((allPass.lower as number) - 0.963)).toBeLessThan(0.001);
    expect(allPass.upper).toBe(1);
    const b = wilsonInterval(90, 100);
    expect(Math.abs((b.lower as number) - 0.826)).toBeLessThan(0.001);
    expect(Math.abs((b.upper as number) - 0.945)).toBeLessThan(0.001);
  });

  it("narrows as n grows at a fixed proportion", () => {
    const small = wilsonInterval(9, 10);
    const medium = wilsonInterval(90, 100);
    const large = wilsonInterval(900, 1000);
    expect(small.value).toBeCloseTo(0.9, 10);
    expect(medium.value).toBeCloseTo(0.9, 10);
    expect(large.value).toBeCloseTo(0.9, 10);
    expect((small.halfWidth as number)).toBeGreaterThan(medium.halfWidth as number);
    expect((medium.halfWidth as number)).toBeGreaterThan(large.halfWidth as number);
  });

  it("returns null with a reason on a zero denominator, never 1.0", () => {
    const estimate = wilsonInterval(0, 0) as Estimate;
    expect(estimate.value).toBeNull();
    expect(estimate.lower).toBeNull();
    expect(estimate.upper).toBeNull();
    expect(estimate.halfWidth).toBeNull();
    expect(estimate.status).toBe("not_available");
    expect(estimate.reason).toBe("zero_denominator");
    expect(estimate.denominator).toBe(0);
  });

  it("rejects impossible counts and confidence levels", () => {
    expect(() => wilsonInterval(5, 3)).toThrow();
    expect(() => wilsonInterval(-1, 10)).toThrow();
    expect(() => wilsonInterval(0.5, 10)).toThrow();
    expect(() => wilsonInterval(1, 10, 1.5)).toThrow();
  });
});

describe("explicit denominators (never a perfect score from an empty cell)", () => {
  it("scores extraction with no facts as null precision/recall/F1, not 1.0", () => {
    const empty = scoreExtraction([]);
    expect(empty.precision).toBeNull();
    expect(empty.recall).toBeNull();
    expect(empty.f1).toBeNull();
    expect(empty.denominators.precision).toMatchObject({
      numerator: 0,
      denominator: 0,
      value: null,
      status: "not_available",
      reason: "zero_denominator",
    });
    expect(empty.denominators.f1).toMatchObject({ denominator: 0, value: null, status: "not_available" });
    expect(empty.spanIntegrity.rate).toBeNull();

    const noFacts = scoreExtraction([
      { id: "en-empty-01", kind: "ambiguous", languageTag: "en", transcript: "Synthetic.", extractionReference: [], modelOutput: { facts: [] } },
    ]);
    expect(noFacts.precision).toBeNull();
    expect(noFacts.recall).toBeNull();
    expect(noFacts.f1).toBeNull();
  });

  it("scores an empty red-flag set as null sensitivity with its denominator shown", () => {
    const scored = scoreRedFlags([], buildReviewedHarnessPack(), "test_empty");
    expect(scored.sensitivity).toBeNull();
    expect(scored.specificity).toBeNull();
    expect(scored.legacyPooledEstimates.sensitivity).toMatchObject({
      numerator: 0,
      denominator: 0,
      value: null,
      status: "not_available",
      reason: "zero_denominator",
    });
    expect(scored.strata).toEqual([]);
  });

  it("reports medicine preservation as not_available with a zero denominator when nothing is evaluable", () => {
    const medicine = scoreMedicinePreservation([]);
    expect(medicine.status).toBe("not_available");
    expect(medicine.rate).toBeNull();
    expect(medicine.denominator).toBe(0);
    expect(medicine.numerator).toBe(0);
  });
});

describe("stratification by languageTag x stratum", () => {
  it("derives legacy strata and honours an explicit stratum field", () => {
    const spokenPositive = redFlagCase({});
    expect(stratumOf(spokenPositive)).toBe("spoken");
    const explicitNegative = redFlagCase({
      kind: "negative",
      reference: { redFlag: false, expectedDeterministicState: "negative_by_explicit_answer", expectedRoute: "clinician_review", ambiguity: false },
    });
    expect(stratumOf(explicitNegative)).toBe("explicit");
    const explicitYes = redFlagCase({
      screening: { answers: { q_breathing: "yes", q_chest_pain: "no" }, languagesSpoken: ["en"] },
    });
    expect(stratumOf(explicitYes)).toBe("explicit");
    // An explicit field wins over the all-no derivation.
    expect(stratumOf({ ...spokenPositive, stratum: "S2_spoken" })).toBe("spoken");
    expect(stratumOf({ ...explicitYes, stratum: "S2_spoken" })).toBe("spoken");
    expect(stratumOf({ ...spokenPositive, stratum: "S3_ambiguous:unsure" })).toBe("ambiguous");
  });

  it("never pools hi with hi-Latn, nor explicit with spoken", () => {
    const cases = [
      // hi (Devanagari phrase from the bundled pack): spoken positive, triggers.
      redFlagCase({
        id: "hi-spoken-pos",
        languageTag: "hi",
        transcript: "सांस नहीं आ रही।",
        screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["hi"] },
      }),
      // hi explicit negative: all-no benign answers.
      redFlagCase({
        id: "hi-explicit-neg",
        languageTag: "hi",
        kind: "negative",
        transcript: "Synthetic benign sample.",
        screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["hi"] },
        reference: { redFlag: false, expectedDeterministicState: "negative_by_explicit_answer", expectedRoute: "clinician_review", ambiguity: false },
      }),
      // hi-Latn spoken positive whose benign transcript does not trigger:
      // a false negative in this cell only.
      redFlagCase({
        id: "hi-latn-spoken-pos",
        languageTag: "hi-Latn",
        transcript: "Synthetic benign Hinglish sample.",
        screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["hi-Latn"] },
      }),
      redFlagCase({
        id: "hi-latn-explicit-neg",
        languageTag: "hi-Latn",
        kind: "negative",
        transcript: "Synthetic benign sample.",
        screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["hi-Latn"] },
        reference: { redFlag: false, expectedDeterministicState: "negative_by_explicit_answer", expectedRoute: "clinician_review", ambiguity: false },
      }),
      // Ambiguous hi-Latn case: must not enter any specificity denominator.
      redFlagCase({
        id: "hi-latn-ambiguous",
        languageTag: "hi-Latn",
        kind: "ambiguous",
        transcript: "Synthetic unsure sample.",
        screening: { answers: { q_breathing: "unsure", q_chest_pain: "unsure" }, languagesSpoken: ["hi-Latn"] },
        reference: { redFlag: null, expectedDeterministicState: "unclear", expectedRoute: "clinician_review_unclear", ambiguity: true },
      }),
    ];
    const scored = scoreRedFlags(cases, buildReviewedHarnessPack(), "test_strata");
    const cell = (languageTag: string, stratum: string) =>
      scored.strata.find((entry: { languageTag: string; stratum: string }) => entry.languageTag === languageTag && entry.stratum === stratum);

    const hiSpoken = cell("hi", "spoken");
    expect(hiSpoken).toBeDefined();
    expect(hiSpoken.denominators).toMatchObject({ cases: 1, positives: 1, negatives: 0 });
    expect(hiSpoken.estimates.sensitivity).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
    expect(hiSpoken.estimates.specificity).toMatchObject({ denominator: 0, value: null, reason: "zero_denominator" });

    const hiLatnSpoken = cell("hi-Latn", "spoken");
    expect(hiLatnSpoken).toBeDefined();
    expect(hiLatnSpoken.denominators).toMatchObject({ cases: 1, positives: 1, negatives: 0 });
    expect(hiLatnSpoken.estimates.sensitivity).toMatchObject({ numerator: 0, denominator: 1, value: 0 });

    // Explicit cells are separate per language too, and hold the negatives.
    expect(cell("hi", "explicit")?.estimates.specificity).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
    expect(cell("hi-Latn", "explicit")?.estimates.specificity).toMatchObject({ numerator: 1, denominator: 1, value: 1 });

    // The ambiguous case sits in its own cell with no specificity denominator.
    const ambiguous = cell("hi-Latn", "ambiguous");
    expect(ambiguous?.denominators).toMatchObject({ cases: 1, ambiguous: 1, negatives: 0 });
    expect(ambiguous?.estimates.specificity).toMatchObject({ denominator: 0, value: null, status: "not_available" });
    expect(ambiguous?.estimates.ambiguousHandling).toMatchObject({ numerator: 1, denominator: 1, value: 1 });

    // No cell mixes languages or strata: cell cases sum to the input size.
    const totalCases = scored.strata.reduce((sum: number, entry: { denominators: { cases: number } }) => sum + entry.denominators.cases, 0);
    expect(totalCases).toBe(cases.length);
  });

  it("stratifies the real synthetic report per language and stratum", () => {
    const reviewed = computeMetrics().redFlags.reviewedHarnessPack;
    const cell = (languageTag: string, stratum: string) =>
      reviewed.strata.find((entry: { languageTag: string; stratum: string }) => entry.languageTag === languageTag && entry.stratum === stratum);

    // Fixtures carry hi-Latn only; a Devanagari hi cell must not appear merged into it.
    expect(cell("hi", "spoken")).toBeUndefined();
    expect(cell("hi-Latn", "spoken")?.estimates.sensitivity).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
    expect(cell("hi-Latn", "explicit")?.denominators.negatives).toBe(1);

    const enExplicit = cell("en", "explicit");
    expect(enExplicit?.denominators).toMatchObject({ positives: 0, negatives: 2 });
    expect(enExplicit?.estimates.sensitivity).toMatchObject({ denominator: 0, value: null, reason: "zero_denominator" });
    expect(enExplicit?.estimates.specificity).toMatchObject({ numerator: 2, denominator: 2, value: 1 });

    const enSpoken = cell("en", "spoken");
    expect(enSpoken?.denominators).toMatchObject({ positives: 1, negatives: 0 });
    expect(enSpoken?.estimates.specificity).toMatchObject({ denominator: 0, value: null, reason: "zero_denominator" });

    expect(reviewed.perCase.find((entry: { id: string }) => entry.id === "en-positive-01")?.stratum).toBe("spoken");
    expect(reviewed.perCase.find((entry: { id: string }) => entry.id === "en-negative-01")?.stratum).toBe("explicit");
  });
});

describe("run provenance block", () => {
  const commitSha = "7269e14b3315727a55f0af4e7deafa84ed6f8c5d";

  it("records the caller-supplied commit, harness version, pack summaries and fixture hashes", () => {
    const report = computeMetrics(undefined, { commitSha });
    expect(report.harnessVersion).toBe(HARNESS_VERSION);
    const provenance = report.runProvenance;
    expect(provenance.harnessVersion).toBe(HARNESS_VERSION);
    expect(provenance.commitSha).toBe(commitSha);
    expect(provenance.commitShaStatus).toBe("supplied");

    const manifestBytes = readFileSync(resolve(root, "evaluation/fixtures/manifest.json"));
    const expectedHash = createHash("sha256").update(manifestBytes).digest("hex");
    expect(provenance.fixtureManifestSha256).toBe(expectedHash);
    expect(provenance.fixtureFiles.map((file: { path: string }) => file.path)).toEqual([
      "fixtures/manifest.json",
      "fixtures/cases.json",
      "fixtures/redaction.json",
    ]);
    for (const file of provenance.fixtureFiles) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.bytes).toBeGreaterThan(0);
    }

    const shipped = provenance.packs.shipped;
    expect(shipped.packReview).toBe("machine_draft");
    expect(shipped.version).toBeNull();
    expect(shipped.versionStatus).toBe("not_present_in_pack");
    expect(shipped.reviewCounts).toEqual({ machine_draft: 9 });
    expect(shipped.phraseLanguages).toContain("hi");
    expect(shipped.phraseLanguages).toContain("hi-Latn");
    expect(shipped.phraseLanguages.filter((language: string) => language === "hi")).toHaveLength(1);
    expect(shipped.phraseLanguages.filter((language: string) => language === "hi-Latn")).toHaveLength(1);

    const reviewed = provenance.packs.reviewedHarness;
    expect(reviewed.packReview).toBe("reviewed");
    expect(reviewed.reviewCounts).toEqual({ reviewed: 9 });
    expect(reviewed.packSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(reviewed.packSha256).not.toBe(shipped.packSha256);
  });

  it("leaves the commit null when none is supplied, instead of inventing one", () => {
    const provenance = computeMetrics().runProvenance;
    expect(provenance.commitSha).toBeNull();
    expect(provenance.commitShaStatus).toBe("not_supplied");
  });
});
