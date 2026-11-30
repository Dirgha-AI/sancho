import { describe, expect, it } from "vitest";
import { computeMetrics, NOT_AVAILABLE } from "../evaluation/metrics.mjs";

describe("E11 evaluation metrics harness", () => {
  const report = computeMetrics();

  it("describes the synthetic scaffold without claiming clinical results", () => {
    expect(report.schemaVersion).toBe("E11-1");
    expect(report.status).toContain("pending");
    expect(report.synthetic).toBe(true);
    expect(report.containsPHI).toBe(false);
    expect(report.note).toMatch(/not clinical accuracy/i);
  });

  it("scores extraction as exact on the self-consistent synthetic fixtures", () => {
    expect(report.extraction.status).toBe("available_synthetic");
    expect(report.extraction.precision).toBe(1);
    expect(report.extraction.recall).toBe(1);
    expect(report.extraction.f1).toBe(1);
    expect(report.extraction.falsePositives).toBe(0);
    expect(report.extraction.falseNegatives).toBe(0);
    // Every reference span must slice exactly to its value.
    expect(report.extraction.spanIntegrity.checked).toBeGreaterThan(0);
    expect(report.extraction.spanIntegrity.exact).toBe(report.extraction.spanIntegrity.checked);
    expect(report.extraction.perCase).toHaveLength(report.coverage.total);
  });

  it("reports medicine preservation as not_available when no medicine is mentioned", () => {
    expect(report.medicinePreservation.status).toBe("not_available");
    expect(report.medicinePreservation.reason).toMatch(/medicine/i);
  });

  it("reports coverage that matches the manifest case list", () => {
    const kindTotal = Object.values(report.coverage.byKind).reduce((sum, n) => sum + n, 0);
    const languageTotal = Object.values(report.coverage.byLanguage).reduce((sum, n) => sum + n, 0);
    expect(kindTotal).toBe(report.coverage.total);
    expect(languageTotal).toBe(report.coverage.total);
    expect(report.coverage.total).toBe(report.coverage.manifestCases);
  });

  it("keeps every extracted fact on a valid provenance source", () => {
    expect(report.provenance.facts).toBeGreaterThan(0);
    expect(report.provenance.validSources).toBe(report.provenance.facts);
  });

  it("keeps unavailable metrics explicitly pending with reasons", () => {
    for (const key of ["redFlagSensitivity", "transcriptQuality", "nativeSpeakerReview"]) {
      expect(report.notAvailable).toHaveProperty(key);
      expect(NOT_AVAILABLE[key].length).toBeGreaterThan(0);
    }
    expect(report.extraction).not.toHaveProperty("accuracy");
  });
});