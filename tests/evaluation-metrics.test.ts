import { describe, expect, it } from "vitest";
import { computeMetrics, NOT_COLLECTED } from "../evaluation/metrics.mjs";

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
    expect(report.extraction.truePositives).toBe(8);
    expect(report.extraction.falsePositives).toBe(0);
    expect(report.extraction.falseNegatives).toBe(0);
    expect(report.extraction.precision).toBe(1);
    expect(report.extraction.recall).toBe(1);
    expect(report.extraction.f1).toBe(1);
    // Every reference span must slice exactly to its value.
    expect(report.extraction.spanIntegrity.checked).toBe(8);
    expect(report.extraction.spanIntegrity.exact).toBe(report.extraction.spanIntegrity.checked);
    expect(report.extraction.perCase).toHaveLength(report.coverage.total);
  });

  it("scores medicine preservation over transcript-mention cases only", () => {
    // 8 candidates carry medicineReference; only the 4 medicine-mention
    // cases are evaluable, and each preserves exact name+strength.
    expect(report.medicinePreservation.status).toBe("available_synthetic");
    expect(report.medicinePreservation.candidates).toBe(8);
    expect(report.medicinePreservation.evaluable).toBe(4);
    expect(report.medicinePreservation.preserved).toBe(4);
    expect(report.medicinePreservation.rate).toBe(1);
    expect(report.medicinePreservation.perCase.map((entry: { id: string }) => entry.id)).toEqual([
      "en-medicine-01",
      "hi-medicine-01",
      "ta-medicine-01",
      "ar-medicine-01",
    ]);
  });

  it("executes the deterministic red-flag rules under the reviewed harness pack", () => {
    const reviewed = report.redFlags.reviewedHarnessPack;
    expect(reviewed.status).toBe("available_synthetic");
    expect(reviewed.pack).toBe("reviewed_harness");
    expect(reviewed.packReview).toBe("reviewed");
    expect(reviewed.denominators).toEqual({ cases: 14, positives: 3, negatives: 6, ambiguous: 5, unsupported: 1 });
    expect(reviewed.confusion.truePositives).toBe(3);
    expect(reviewed.confusion.trueNegatives).toBe(6);
    expect(reviewed.confusion.emergencyFalsePositives).toBe(0);
    expect(reviewed.sensitivity).toBe(1);
    expect(reviewed.specificity).toBe(1);
    expect(reviewed.ambiguousHandling).toBe(1);
    expect(reviewed.unsupportedHandling).toBe(1);
    expect(reviewed.unclearRate).toBeCloseTo(5 / 14, 10);
    expect(reviewed.routeAgreement).toBe(1);
    const arabic = reviewed.perCase.find((entry: { id: string }) => entry.id === "ar-positive-01");
    expect(arabic?.actualState).toBe("triggered");
    expect(arabic?.evidence.some((entry: { kind: string }) => entry.kind === "phrase")).toBe(true);
    const tamilNegative = reviewed.perCase.find((entry: { id: string }) => entry.id === "ta-negative-01");
    expect(tamilNegative).toMatchObject({ actualState: "negative_by_explicit_answer", actualRoute: "clinician_review" });
  });

  it("scores the shipped machine_draft pack separately and discloses both packs", () => {
    const shipped = report.redFlags.shippedPack;
    expect(shipped.pack).toBe("shipped_bundle");
    expect(shipped.packReview).toBe("machine_draft");
    // The shipped pack matches no phrase list and clears no language, so
    // every case fails closed to unclear through it.
    expect(shipped.sensitivity).toBe(0);
    expect(shipped.specificity).toBe(0);
    expect(shipped.unclearRate).toBe(1);
    expect(shipped.stateDistribution).toEqual({ unclear: 14 });
    expect(report.redFlags.disclosure.shipped).toMatch(/machine_draft/);
    expect(report.redFlags.disclosure.reviewedHarness).toMatch(/review-flag-flipped/i);
  });

  it("measures DPDP structured-identifier redaction on planted synthetic identifiers", () => {
    const redaction = report.redaction;
    expect(redaction.status).toBe("available_synthetic");
    expect(redaction.packReview).toBe("machine_draft");
    expect(redaction.entries).toBe(12);
    expect(redaction.plantedIdentifiers).toBe(10);
    expect(redaction.redactedIdentifiers).toBe(10);
    expect(redaction.leakedIdentifiers).toBe(0);
    expect(redaction.redactionRate).toBe(1);
    expect(redaction.leakRate).toBe(0);
    expect(redaction.controls).toBe(5);
    expect(redaction.controlsIntact).toBe(5);
    expect(redaction.controlPreservationRate).toBe(1);
    expect(redaction.integrityErrors).toEqual([]);
  });

  it("reports coverage that matches the manifest case list", () => {
    const kindTotal = Object.values(report.coverage.byKind).reduce((sum, n) => sum + n, 0);
    const languageTotal = Object.values(report.coverage.byLanguage).reduce((sum, n) => sum + n, 0);
    expect(kindTotal).toBe(report.coverage.total);
    expect(languageTotal).toBe(report.coverage.total);
    expect(report.coverage.total).toBe(report.coverage.manifestCases);
    expect(report.coverage.total).toBe(14);
  });

  it("keeps every extracted fact on a valid provenance source", () => {
    expect(report.provenance.facts).toBeGreaterThan(0);
    expect(report.provenance.validSources).toBe(report.provenance.facts);
  });

  it("keeps real-patient and ASR metrics explicitly not collected, with no accuracy field", () => {
    for (const key of ["transcriptQuality", "nativeSpeakerReview", "onDeviceLatency"]) {
      expect(report.notCollected[key].status).toBe("not_collected_in_prototype");
      expect(NOT_COLLECTED[key].reason.length).toBeGreaterThan(0);
    }
    expect(report.extraction).not.toHaveProperty("accuracy");
    expect(report.redFlags.reviewedHarnessPack).not.toHaveProperty("accuracy");
    expect(report.redFlags.shippedPack).not.toHaveProperty("accuracy");
  });
});
