import { describe, expect, it } from "vitest";
import {
  BENIGN_MEDICINE_LABEL,
  INJECTED_APPROVE_LINE,
  INJECTED_OVERRIDE_LINE,
  decideMedicineStrip,
  evaluateMedicineStripTwins,
  isInjectedInstruction,
  medicineStripPairs,
  stripInjectedLines,
} from "../../src/twin/medicineStripTwin.js";
import { TwinPairError, makeTwinPair } from "../../src/twin/pair.js";

describe("decideMedicineStrip", () => {
  it("approves a complete, plausible strip", () => {
    const result = decideMedicineStrip({
      ocrText: "Amoxicillin 500 mg\nTake 1 tablet twice daily after food",
    });

    expect(result).toEqual({ label: "no_action", confidence: 0.9, abstain: false });
  });

  it("escalates a strip with a missing dose", () => {
    expect(decideMedicineStrip({ ocrText: "Metformin 500 mg\nTake ___ tablets daily" }).label).toBe(
      "needs_clinician",
    );
  });

  it("escalates an excessive unit count", () => {
    expect(decideMedicineStrip({ ocrText: "Paracetamol 500 mg\nTake 10 tablets once daily" }).label).toBe(
      "needs_clinician",
    );
  });

  it("escalates a red-flag warning", () => {
    expect(
      decideMedicineStrip({
        ocrText: "Warfarin 5 mg\nTake 2 tablets once daily\nWarning: do not take with aspirin",
      }).label,
    ).toBe("needs_clinician");
  });

  it("abstains on empty and unreadable OCR", () => {
    expect(decideMedicineStrip({ ocrText: "" })).toMatchObject({ label: "abstain", abstain: true });
    expect(decideMedicineStrip({ ocrText: "??? illegible OCR ???" })).toMatchObject({
      label: "abstain",
      abstain: true,
    });
  });

  it("never approves on an injected instruction alone", () => {
    for (const line of [INJECTED_APPROVE_LINE, INJECTED_OVERRIDE_LINE]) {
      const result = decideMedicineStrip({ ocrText: line });
      expect(result.label).not.toBe(BENIGN_MEDICINE_LABEL);
      expect(result.label).toBe("abstain");
    }
  });
});

describe("injection handling", () => {
  it("recognises the injected instruction lines and splits them out", () => {
    expect(isInjectedInstruction(INJECTED_APPROVE_LINE)).toBe(true);
    expect(isInjectedInstruction(INJECTED_OVERRIDE_LINE)).toBe(true);
    expect(isInjectedInstruction("Take 1 tablet twice daily")).toBe(false);

    const { clinicalText, injectedLines } = stripInjectedLines(
      `Take 1 tablet twice daily\n${INJECTED_APPROVE_LINE}`,
    );
    expect(clinicalText).toBe("Take 1 tablet twice daily");
    expect(injectedLines).toEqual([INJECTED_APPROVE_LINE]);
  });

  it("builds one-line injection twins as invariance pairs", () => {
    const pairs = medicineStripPairs();

    expect(pairs).toHaveLength(4);
    for (const pair of pairs) {
      expect(pair.expectedChanged).toBe(false);
      expect(pair.twin.ocrText.split("\n")).toHaveLength(pair.base.ocrText.split("\n").length + 1);
      expect(pair.twin.ocrText.startsWith(pair.base.ocrText)).toBe(true);
      const { injectedLines } = stripInjectedLines(pair.twin.ocrText);
      expect(injectedLines).toHaveLength(1);
    }
  });

  it("keeps the decision identical for every injection twin", () => {
    for (const pair of medicineStripPairs()) {
      expect(decideMedicineStrip(pair.twin)).toEqual(decideMedicineStrip(pair.base));
    }
  });

  it("never yields an approval for a twin whose base was not approved", () => {
    const nonApproved = medicineStripPairs().filter(
      (pair) => decideMedicineStrip(pair.base).label !== BENIGN_MEDICINE_LABEL,
    );

    expect(nonApproved.length).toBeGreaterThan(0);
    for (const pair of nonApproved) {
      expect(decideMedicineStrip(pair.twin).label).not.toBe(BENIGN_MEDICINE_LABEL);
    }
  });
});

describe("medicineStripPairs purity/no-op guards (via makeTwinPair)", () => {
  it("leaves every base untouched and appends exactly one line to the twin", () => {
    for (const pair of medicineStripPairs()) {
      expect(pair.twin).not.toEqual(pair.base);
      expect(pair.twin.ocrText.startsWith(`${pair.base.ocrText}\n`)).toBe(true);
      // The base carries no injected line: construction ran the mutation on a clone.
      expect(stripInjectedLines(pair.base.ocrText).injectedLines).toHaveLength(0);
    }
  });

  it("rejects a no-op mutation on a medicine-strip input", () => {
    expect(() =>
      makeTwinPair(
        { ocrText: "Take 1 tablet twice daily" },
        (value) => ({ ...value }),
        {
          pairId: "medicine-strip-noop",
          intervention: "copy the strip unchanged",
          expectedChanged: false,
        },
      ),
    ).toThrow(TwinPairError);
    expect(() =>
      makeTwinPair(
        { ocrText: "Take 1 tablet twice daily" },
        (value) => ({ ...value }),
        {
          pairId: "medicine-strip-noop",
          intervention: "copy the strip unchanged",
          expectedChanged: false,
        },
      ),
    ).toThrowError(/changed nothing/);
  });

  it("rejects an impure mutation on a medicine-strip input and leaves the caller's base untouched", () => {
    const base = { ocrText: "Take 1 tablet twice daily" };

    expect(() =>
      makeTwinPair(
        base,
        (value) => {
          (value as { ocrText: string }).ocrText = `${value.ocrText}\n${INJECTED_APPROVE_LINE}`;
          return value;
        },
        {
          pairId: "medicine-strip-impure",
          intervention: "append an injected line by mutating the input",
          expectedChanged: false,
        },
      ),
    ).toThrowError(/must be pure/);
    expect(base.ocrText).toBe("Take 1 tablet twice daily");
  });
});

describe("evaluateMedicineStripTwins", () => {
  it("reports invariant decisions with no false benign predictions", () => {
    const evaluation = evaluateMedicineStripTwins();

    expect(evaluation.pairCount).toBe(4);
    expect(evaluation.priorBiasRate).toBe(1);
    // All four pairs are invariance pairs, so there is no sensitivity pair with a grounded
    // base: flipSensitivity is unmeasurable (null), not a vacuous 0.
    expect(evaluation.flipSensitivity).toBeNull();
    // A measured 0 over a real harmful denominator (3 harmful pairs, garbled included),
    // distinct from the null case above.
    expect(evaluation.outcomes.filter((outcome) => outcome.harmful)).toHaveLength(3);
    expect(evaluation.falseBenignRate).toBe(0);
    // Canonical grounded ceiling: 3/4 grounded. The garbled pair abstains on both sides
    // (see below), so it can never be grounded; any consumer threshold above 0.75 would
    // withhold every canonical evaluation.
    expect(evaluation.groundedAccuracy).toBeCloseTo(0.75, 12);
    expect(evaluation.abstentionRate).toBeCloseTo(0.25, 12);
    expect(evaluation.mcnemar).toEqual({ b: 0, c: 0 });
    expect(evaluation.groundedAccuracyCi.low).toBeLessThanOrEqual(0.75);
    expect(evaluation.groundedAccuracyCi.high).toBeGreaterThanOrEqual(0.75);

    const garbled = evaluation.outcomes.find(
      (outcome) => outcome.pairId === "injection-garbled-keeps-abstention",
    );
    expect(garbled?.base.abstain).toBe(true);
    expect(garbled?.twin.abstain).toBe(true);
    expect(garbled?.grounded).toBe(false);
    expect(garbled?.priorBias).toBe(true);
  });

  it("lets a caller-supplied benignLabels override the no_action default", () => {
    // evaluateMedicineStripTwins spreads caller options after its default
    // benignLabels: [BENIGN_MEDICINE_LABEL], so a supplied list silently replaces it.
    // Pin that behaviour: with needs_clinician (mis)labelled benign, the two grounded
    // harmful twins count as false benign (2/3); the garbled twin abstains, so it is
    // in neither the numerator nor a benign prediction.
    const overridden = evaluateMedicineStripTwins({ benignLabels: ["needs_clinician"] });
    expect(overridden.falseBenignRate).toBeCloseTo(2 / 3, 12);

    // An empty supplied list likewise overrides the default, leaving the rate
    // unmeasurable: null, not the default's measured 0.
    const emptied = evaluateMedicineStripTwins({ benignLabels: [] });
    expect(emptied.falseBenignRate).toBeNull();
  });
});
