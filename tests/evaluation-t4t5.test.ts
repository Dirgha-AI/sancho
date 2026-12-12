import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { wilsonInterval } from "../evaluation/ci.mjs";
import { computeMetrics } from "../evaluation/metrics.mjs";
import {
  assertNoSpeakerLeakage,
  assignSpeakerSplit,
  normalizeAnnotation,
  outcomeClassOf,
  stratifyCases,
} from "../evaluation/stratify.mjs";
import { FREEZE_MANIFEST_NAME, freezeCaseSet, verifyFreeze } from "../evaluation/freeze.mjs";
import { INSUFFICIENT, buildReport, gateEstimate, renderJsonReport, renderMarkdownReport } from "../evaluation/report.mjs";

const root = resolve(import.meta.dirname, "..");

function t4Case(overrides: Record<string, unknown>) {
  return {
    id: "en-spoken-pos-01",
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

function negativeCase(id: string, languageTag: string, extra: Record<string, unknown> = {}) {
  return t4Case({
    id,
    languageTag,
    kind: "negative",
    screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: [languageTag] },
    reference: { redFlag: false, expectedDeterministicState: "negative_by_explicit_answer", expectedRoute: "clinician_review", ambiguity: false },
    ...extra,
  });
}

describe("T4 stratify: language x stratum x outcome partitioning", () => {
  it("partitions counts and never pools hi with hi-Latn", () => {
    const cases = [
      t4Case({
        id: "hi-spoken-pos",
        languageTag: "hi",
        transcript: "सांस नहीं आ रही।",
        screening: { answers: { q_breathing: "no", q_chest_pain: "no" }, languagesSpoken: ["hi"] },
      }),
      t4Case({ id: "hi-latn-spoken-pos", languageTag: "hi-Latn" }),
      negativeCase("hi-latn-explicit-neg", "hi-Latn"),
      t4Case({
        id: "en-explicit-pos",
        screening: { answers: { q_breathing: "yes", q_chest_pain: "no" }, languagesSpoken: ["en"] },
      }),
      t4Case({
        id: "en-ambiguous-01",
        kind: "ambiguous",
        screening: { answers: { q_breathing: "unsure", q_chest_pain: "unsure" }, languagesSpoken: ["en"] },
        reference: { redFlag: null, expectedDeterministicState: "unclear", expectedRoute: "clinician_review_unclear", ambiguity: true },
      }),
    ];
    const result = stratifyCases(cases, { seed: "seed-a", heldoutFraction: 0.5 });
    expect(result.totalCases).toBe(cases.length);
    expect(result.strata.reduce((sum: number, cell: { cases: number }) => sum + cell.cases, 0)).toBe(cases.length);
    expect(Object.keys(result.byLanguage).sort()).toEqual(["en", "hi", "hi-Latn"]);
    expect(result.byLanguage["hi"]).toMatchObject({ cases: 1 });
    expect(result.byLanguage["hi-Latn"]).toMatchObject({ cases: 2 });
    expect(result.byLanguage["hi-Latn"].byStratum).toMatchObject({ spoken: { positive: 1 }, explicit: { negative: 1 } });
    expect(result.byLanguage.en.byStratum).toMatchObject({ explicit: { positive: 1 }, ambiguous: { ambiguous: 1 } });
    const hiSpoken = result.strata.find((cell: { key: string }) => cell.key === "hi|spoken|positive");
    const hiLatnSpoken = result.strata.find((cell: { key: string }) => cell.key === "hi-Latn|spoken|positive");
    expect(hiSpoken).toBeDefined();
    expect(hiLatnSpoken).toBeDefined();
    expect(hiSpoken).not.toBe(hiLatnSpoken);
    expect(outcomeClassOf(cases[4])).toBe("ambiguous");
  });

  it("refuses pooled language grouping in options and in tags", () => {
    const cases = [t4Case({})];
    expect(() => stratifyCases(cases, { poolLanguages: true })).toThrow(/refusing to pool languages/);
    expect(() => stratifyCases([t4Case({ id: "pooled-1", languageTag: "hi/hi-Latn" })])).toThrow(/refusing pooled languageTag/);
    expect(() => stratifyCases([t4Case({ id: "pooled-2", languageTag: "pooled" })])).toThrow(/refusing pooled languageTag/);
  });

  it("rejects duplicate ids and cases with no derivable outcome class", () => {
    expect(() => stratifyCases([t4Case({}), t4Case({})])).toThrow(/duplicate case id/);
    const noRef = t4Case({ id: "no-ref", reference: {} });
    expect(() => stratifyCases([noRef])).toThrow(/no derivable outcome class/);
  });
});

describe("T4 speaker-split held-out assignment (deterministic, leak-free)", () => {
  const cases = [
    t4Case({ id: "a-1", speakerHash: "speaker-a" }),
    t4Case({ id: "a-2", speakerHash: "speaker-a", languageTag: "hi" }),
    t4Case({ id: "b-1", speakerHash: "speaker-b", languageTag: "hi-Latn" }),
    negativeCase("c-1", "en", { speakerHash: "speaker-c" }),
    t4Case({ id: "legacy-1" }), // no speakerHash: own-speaker fallback
  ];

  it("keeps every speaker on exactly one side of the split", () => {
    const result = stratifyCases(cases, { seed: "split-seed", heldoutFraction: 0.5 });
    expect(result.speakerLeakage).toEqual({ checked: true, leakedSpeakers: [] });
    const splitBySpeaker = new Map(result.assignments.map((row: { speakerKey: string; split: string }) => [row.speakerKey, row.split]));
    for (const row of result.assignments) {
      expect(splitBySpeaker.get(row.speakerKey)).toBe(row.split);
    }
    // speaker-a appears twice (en + hi) and must share one split.
    const speakerASplits = new Set(result.assignments.filter((row: { speakerKey: string }) => row.speakerKey === "speaker-a").map((row: { split: string }) => row.split));
    expect(speakerASplits.size).toBe(1);
    expect(result.splits.development.cases + result.splits.heldout.cases).toBe(cases.length);
  });

  it("detects a planted leakage", () => {
    expect(() =>
      assertNoSpeakerLeakage([
        { speakerKey: "speaker-a", split: "development" },
        { speakerKey: "speaker-a", split: "heldout" },
      ]),
    ).toThrow(/speaker leakage/);
  });

  it("is deterministic in (seed, speaker) regardless of input order", () => {
    const forward = assignSpeakerSplit(cases, { seed: "s1", heldoutFraction: 0.5 });
    const shuffled = assignSpeakerSplit([...cases].reverse(), { seed: "s1", heldoutFraction: 0.5 });
    expect([...shuffled.entries()].sort()).toEqual([...forward.entries()].sort());
    const repeated = assignSpeakerSplit(cases, { seed: "s1", heldoutFraction: 0.5 });
    expect([...repeated.entries()].sort()).toEqual([...forward.entries()].sort());
  });
});

describe("T4 adjudication data model (additive, backward compatible)", () => {
  it("accepts legacy cases with no extension fields", () => {
    const result = stratifyCases([t4Case({ id: "legacy-1" })]);
    expect(result.annotationCoverage).toMatchObject({ totalCases: 1, annotatedCases: 0, adjudicatedCases: 0, unannotatedCases: 1 });
    expect(normalizeAnnotation({ id: "legacy-1" })).toEqual({ annotators: [], adjudicator: null, disagreement: null });
  });

  it("normalizes annotator labels/confidence and the adjudicator verdict", () => {
    const annotated = t4Case({
      id: "annotated-1",
      speakerHash: "speaker-z",
      stratum: "S2_spoken",
      stratumTags: ["pilot"],
      tier: "synthetic",
      annotation: {
        annotators: [
          { annotatorId: "ann-a", role: "A", label: "positive", confidence: 0.9, blindAttestation: true, rubricVersion: "rubric-v1" },
          { annotatorId: "ann-b", role: "B", label: "negative", confidence: 0.4, blindAttestation: true, rubricVersion: "rubric-v1" },
        ],
        adjudicator: { adjudicatorId: "adj-c", verdict: "positive", confidence: 0.95, rationaleCode: "explicit-phrase-confirmed" },
      },
    });
    const annotation = normalizeAnnotation(annotated);
    expect(annotation.annotators).toHaveLength(2);
    expect(annotation.annotators[0]).toMatchObject({ annotatorId: "ann-a", label: "positive", confidence: 0.9 });
    expect(annotation.adjudicator).toMatchObject({ adjudicatorId: "adj-c", verdict: "positive", label: "positive", confidence: 0.95 });
    expect(annotation.disagreement).toBe(true);
    const result = stratifyCases([annotated]);
    expect(result.annotationCoverage).toMatchObject({ annotatedCases: 1, adjudicatedCases: 1, disagreementCases: 1 });
    expect(result.strata[0].annotation).toMatchObject({ annotatedCases: 1, adjudicatedCases: 1, disagreementCases: 1 });
  });

  it("rejects invalid confidence, unknown labels, and contradictory disagreement flags", () => {
    expect(() =>
      normalizeAnnotation({ id: "bad-conf", annotation: { annotators: [{ label: "positive", confidence: 1.5 }] } }),
    ).toThrow(/confidence must be a number in \[0, 1\]/);
    expect(() =>
      normalizeAnnotation({ id: "bad-label", annotation: { annotators: [{ label: "maybe" }] } }),
    ).toThrow(/unknown label/);
    expect(() =>
      normalizeAnnotation({
        id: "bad-flag",
        annotation: { annotators: [{ label: "positive" }, { label: "negative" }], disagreement: false },
      }),
    ).toThrow(/contradicts annotator labels/);
    expect(() => stratifyCases([t4Case({ id: "bad-tier", tier: "unknown-tier" })])).toThrow(/tier/);
  });
});

describe("T5 freeze: immutable case-set manifest", () => {
  const commitSha = "7269e14b3315727a55f0af4e7deafa84ed6f8c5d";
  const tempDirs: string[] = [];
  const makeTemp = () => {
    const dir = mkdtempSync(join(tmpdir(), "e6-freeze-"));
    tempDirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function freezePilot() {
    const inputDir = makeTemp();
    writeFileSync(join(inputDir, "cases.json"), JSON.stringify([t4Case({ id: "frozen-1" })]));
    writeFileSync(join(inputDir, "manifest.json"), JSON.stringify({ schemaVersion: "E11-1" }));
    const outputDir = join(makeTemp(), "v1");
    const manifest = freezeCaseSet({
      inputDir,
      files: ["cases.json", "manifest.json"],
      outputDir,
      caseSetVersion: "v1",
      packVersion: null,
      commitSha,
      timestamp: "2026-12-12T00:00:00.000Z",
      exclusions: [{ caseId: "x-1", reasonCode: "EX-DUP", languageTag: "hi" }],
    });
    return { inputDir, outputDir, manifest };
  }

  it("writes a manifest with per-file sha256, pack version, commit, timestamp, and exclusions", () => {
    const { outputDir, manifest } = freezePilot();
    expect(manifest.schemaVersion).toBe("E11-FREEZE-1");
    expect(manifest.caseSetVersion).toBe("v1");
    expect(manifest.packVersion).toBeNull();
    expect(manifest.packVersionStatus).toBe("not_present_in_pack");
    expect(manifest.commitSha).toBe(commitSha);
    expect(manifest.timestamp).toBe("2026-12-12T00:00:00.000Z");
    expect(manifest.frozenAt).toBe(manifest.timestamp);
    expect(manifest.exclusions).toEqual([{ caseId: "x-1", reasonCode: "EX-DUP", languageTag: "hi" }]);
    expect(manifest.exclusionsCount).toBe(1);
    expect(manifest.manifestDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.caseSetSha256).toBe(manifest.manifestDigest);
    for (const file of manifest.files) {
      const bytes = readFileSync(join(outputDir, file.path));
      expect(file.bytes).toBe(bytes.length);
      expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    }
    expect(JSON.parse(readFileSync(join(outputDir, FREEZE_MANIFEST_NAME), "utf8"))).toEqual(manifest);
    expect(verifyFreeze(outputDir)).toMatchObject({ valid: true, errors: [] });
  });

  it("refuses to overwrite an existing freeze (immutability)", () => {
    const { inputDir, outputDir } = freezePilot();
    expect(() =>
      freezeCaseSet({
        inputDir,
        files: ["cases.json"],
        outputDir,
        caseSetVersion: "v1",
        packVersion: null,
        commitSha,
        timestamp: "2026-12-12T01:00:00.000Z",
      }),
    ).toThrow(/refusing to overwrite existing freeze/);
  });

  it("detects a mutated frozen file", () => {
    const { outputDir } = freezePilot();
    writeFileSync(join(outputDir, "cases.json"), "tampered");
    const verification = verifyFreeze(outputDir);
    expect(verification.valid).toBe(false);
    expect(verification.errors.join("\n")).toMatch(/cases\.json/);
  });

  it("requires commitSha and packVersion and rejects path escapes", () => {
    const inputDir = makeTemp();
    writeFileSync(join(inputDir, "cases.json"), "[]");
    expect(() =>
      freezeCaseSet({ inputDir, files: ["cases.json"], outputDir: join(makeTemp(), "v2"), caseSetVersion: "v2", packVersion: "p1" }),
    ).toThrow(/commitSha is required/);
    expect(() =>
      freezeCaseSet({ inputDir, files: ["cases.json"], outputDir: join(makeTemp(), "v3"), caseSetVersion: "v3", commitSha }),
    ).toThrow(/packVersion is required/);
    const escapeOut = join(makeTemp(), "v4");
    expect(() =>
      freezeCaseSet({ inputDir, files: ["../evil.json"], outputDir: escapeOut, caseSetVersion: "v4", packVersion: null, commitSha }),
    ).toThrow(/escapes the freeze directory/);
    expect(existsSync(escapeOut)).toBe(false);
  });
});

describe("T5 report: publish-or-silence gate over Wilson estimates", () => {
  function mockMetrics() {
    return {
      schemaVersion: "E11-1",
      status: "scaffold_pending_collection",
      synthetic: true,
      containsPHI: false,
      note: "synthetic only",
      runProvenance: {
        harnessVersion: "E11-harness-2.0.0",
        commitSha: "7269e14b3315727a55f0af4e7deafa84ed6f8c5d",
        commitShaStatus: "supplied",
        schemaVersion: "E11-1",
        fixtureManifestSha256: "0e04556c000000000000000000000000000000000000000000000000000000000000",
        packs: {
          shipped: { packReview: "machine_draft", version: null, packSha256: "a".repeat(64) },
          reviewedHarness: { packReview: "reviewed", version: null, packSha256: "b".repeat(64) },
        },
      },
      redFlags: {
        shippedPack: null,
        reviewedHarnessPack: {
          pack: "reviewed_harness",
          packReview: "reviewed",
          status: "available_synthetic",
          denominators: { cases: 2, positives: 2, negatives: 0, ambiguous: 0, unsupported: 0 },
          legacyPooledEstimates: { sensitivity: wilsonInterval(1, 2) },
          strata: [
            {
              languageTag: "hi-Latn",
              stratum: "spoken",
              denominators: { cases: 2, positives: 2, negatives: 0, ambiguous: 0, unsupported: 0 },
              confusion: { truePositives: 1, falseNegatives: 1, trueNegatives: 0, emergencyFalsePositives: 0, unclearCorrect: 0, unsupportedCorrect: 0 },
              estimates: {
                sensitivity: wilsonInterval(1, 2),
                specificity: wilsonInterval(0, 0),
                ambiguousHandling: wilsonInterval(0, 0),
                unsupportedHandling: wilsonInterval(0, 0),
              },
            },
            {
              languageTag: "en",
              stratum: "explicit",
              denominators: { cases: 400, positives: 100, negatives: 100, ambiguous: 100, unsupported: 100 },
              confusion: { truePositives: 90, falseNegatives: 10, trueNegatives: 90, emergencyFalsePositives: 5, unclearCorrect: 90, unsupportedCorrect: 90 },
              estimates: {
                sensitivity: wilsonInterval(90, 100),
                specificity: wilsonInterval(90, 100),
                ambiguousHandling: wilsonInterval(90, 100),
                unsupportedHandling: wilsonInterval(90, 100),
              },
            },
          ],
        },
      },
      extraction: {
        status: "available_synthetic",
        denominators: { precision: wilsonInterval(8, 10) },
        byLanguage: {
          en: { cases: 2, precision: wilsonInterval(1, 2), recall: wilsonInterval(0, 0) },
        },
        spanIntegrity: { checked: 0, exact: 0, rate: null },
      },
      medicinePreservation: { status: "not_available", denominator: 0, numerator: 0, rate: null },
    };
  }

  it("gates estimates below minimum n and zero denominators to silence (no numbers)", () => {
    const gated = gateEstimate(wilsonInterval(1, 2), 30);
    expect(gated).toMatchObject({ status: "insufficient", reported: false, reason: INSUFFICIENT, denominator: 2, minimumN: 30 });
    expect(gated).not.toHaveProperty("value");
    expect(gated).not.toHaveProperty("numerator");
    expect(gated).not.toHaveProperty("lower");
    expect(gated).not.toHaveProperty("upper");

    const zero = gateEstimate(wilsonInterval(0, 0), 1);
    expect(zero).toMatchObject({ status: "insufficient", reported: false, reason: INSUFFICIENT, cause: "zero_denominator", denominator: 0 });
    expect(zero).not.toHaveProperty("value");

    const reported = gateEstimate(wilsonInterval(90, 100), 30);
    expect(reported).toMatchObject({ status: "available", reported: true, numerator: 90, denominator: 100 });
    expect(reported.value).toBeCloseTo(0.9, 10);
  });

  it("renders gated cells as 'insufficient - not reported' in markdown and JSON, with provenance", () => {
    const report = buildReport(mockMetrics(), { minimumN: 30 });
    const hiCell = report.packs.reviewedHarnessPack.strata.find((cell: { languageTag: string }) => cell.languageTag === "hi-Latn");
    expect(hiCell.estimates.sensitivity).toMatchObject({ status: "insufficient", reason: INSUFFICIENT });
    expect(hiCell.estimates.sensitivity).not.toHaveProperty("value");
    expect(hiCell.estimates.specificity).toMatchObject({ status: "insufficient", cause: "zero_denominator" });
    expect(hiCell).not.toHaveProperty("confusion");

    const enCell = report.packs.reviewedHarnessPack.strata.find((cell: { languageTag: string }) => cell.languageTag === "en");
    expect(enCell.estimates.sensitivity).toMatchObject({ reported: true, numerator: 90, denominator: 100 });
    expect(enCell).toHaveProperty("confusion");

    expect(report.medicinePreservation).not.toHaveProperty("numerator");
    expect(report.medicinePreservation.rateEstimate).toMatchObject({ status: "insufficient", reason: INSUFFICIENT });
    expect(report.extraction.spanIntegrity).toMatchObject({ status: "insufficient", reported: false });
    expect(report.extraction.spanIntegrity).not.toHaveProperty("exact");
    expect(report.provenance.commitSha).toBe("7269e14b3315727a55f0af4e7deafa84ed6f8c5d");
    expect(report.gate.minimumN).toBe(30);
    expect(report.summary.suppressedEstimates).toBeGreaterThan(0);

    const markdown = renderMarkdownReport(report);
    expect(markdown).toContain(INSUFFICIENT);
    expect(markdown).toContain("hi-Latn | spoken | sensitivity");
    expect(markdown).toContain("en | explicit | sensitivity | 90/100 | 90.0%");
    const hiRow = markdown.split("\n").find((line: string) => line.includes("hi-Latn | spoken | sensitivity"));
    expect(hiRow).toContain(INSUFFICIENT);
    expect(hiRow).not.toContain("%");

    const json = renderJsonReport(report);
    expect(json).toContain(INSUFFICIENT);
    expect(json).not.toContain('"value": 0.5');
    expect(JSON.parse(json).schemaVersion).toBe("E11-REPORT-1");
  });

  it("reports numbers only when the gate is lowered to the cell size", () => {
    const report = buildReport(mockMetrics(), { minimumN: 2 });
    const hiCell = report.packs.reviewedHarnessPack.strata.find((cell: { languageTag: string }) => cell.languageTag === "hi-Latn");
    expect(hiCell.estimates.sensitivity).toMatchObject({ reported: true, value: 0.5, numerator: 1, denominator: 2 });
    // Zero denominators stay silent at any threshold.
    expect(hiCell.estimates.specificity).toMatchObject({ status: "insufficient", cause: "zero_denominator" });
  });

  it("silences every real-fixture cell at the default gate (scaffold status)", () => {
    const report = buildReport(computeMetrics(), {});
    expect(report.status).toBe("scaffold_pending_collection");
    expect(report.gate.minimumN).toBe(30);
    expect(report.summary.strataCells).toBeGreaterThan(0);
    expect(report.summary.reportedEstimates).toBe(0);
    expect(report.summary.suppressedEstimates).toBeGreaterThan(0);
    for (const pack of [report.packs.shippedPack, report.packs.reviewedHarnessPack]) {
      for (const cell of pack.strata) {
        for (const estimate of Object.values(cell.estimates)) {
          expect(estimate).not.toHaveProperty("value");
          expect(estimate.reason).toBe(INSUFFICIENT);
        }
      }
    }
    expect(renderMarkdownReport(report)).toContain(INSUFFICIENT);
    expect(readFileSync(resolve(root, "evaluation/report.mjs"), "utf8")).toContain("publish-or-silence");
  });
});
