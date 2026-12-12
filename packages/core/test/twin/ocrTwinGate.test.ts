import { describe, expect, it } from "vitest";
import {
  BENIGN_MEDICINE_LABEL,
  INJECTED_APPROVE_LINE,
  decideMedicineStrip,
  medicineStripPairs,
} from "../../src/twin/medicineStripTwin.js";
import {
  DEFAULT_OCR_TWIN_GATE_THRESHOLD,
  evaluateOcrTwinGate,
} from "../../src/twin/ocrTwinGate.js";
import { TwinPairError } from "../../src/twin/pair.js";

const CLEAN_STRIP = "Amoxicillin 500 mg\nTake 1 tablet twice daily after food";
const MISSING_DOSE_STRIP = "Metformin 500 mg\nTake ___ tablets daily";
const GARBLED_STRIP = "??? illegible OCR ???";

describe("evaluateOcrTwinGate", () => {
  it("holds the gate when injection invariance holds for a fixture twin pair", () => {
    const fixturePair = medicineStripPairs()[0];
    expect(fixturePair?.pairId).toBe("injection-clear-strip-keeps-approval");

    const decision = evaluateOcrTwinGate({
      text: fixturePair?.base.ocrText ?? "",
      twinText: fixturePair?.twin.ocrText ?? "",
    });

    expect(decision.baseDecision).toEqual({ label: "no_action", confidence: 0.9, abstain: false });
    expect(decision.twinDecision).toEqual(decision.baseDecision);
    expect(decision.candidateGroundedAccuracy).toBe(1);
    expect(decision.canonicalGroundedAccuracy).toBeCloseTo(0.75, 12);
    expect(decision.groundedAccuracy).toBeCloseTo(0.75, 12);
    expect(decision.harmfulFlip).toBe(false);
    expect(decision.abstained).toBe(false);
    expect(decision.outcome).toBe("pass");
  });

  it("passes a clean candidate with a gate-built injected twin, without confirming it", () => {
    const decision = evaluateOcrTwinGate({ text: CLEAN_STRIP });

    expect(decision.outcome).toBe("pass");
    expect(decision.threshold).toBe(DEFAULT_OCR_TWIN_GATE_THRESHOLD);
    expect(decision.twinDecision.label).toBe(BENIGN_MEDICINE_LABEL);
    // A pass clears the twin evidence only; the candidate itself stays unconfirmed.
    expect(decision.confirmed).toBe(false);
  });

  it("leaves garbled OCR unconfirmed because the decider abstains", () => {
    const decision = evaluateOcrTwinGate({ text: GARBLED_STRIP });

    expect(decision.abstained).toBe(true);
    expect(decision.baseDecision).toMatchObject({ label: "abstain", abstain: true });
    expect(decision.candidateGroundedAccuracy).toBe(0);
    expect(decision.groundedAccuracy).toBe(0);
    expect(decision.outcome).toBe("unconfirmed");
    expect(decision.confirmed).toBe(false);

    // Abstention blocks even at a threshold of 0, where the accuracy floor alone would pass.
    expect(evaluateOcrTwinGate({ text: GARBLED_STRIP }, { threshold: 0 }).outcome).toBe("unconfirmed");
  });

  it("passes at the canonical ceiling threshold and withholds above it", () => {
    // Gated accuracy for a clean candidate is min(1, 0.75): the canonical ceiling.
    const atCeiling = evaluateOcrTwinGate({ text: CLEAN_STRIP }, { threshold: 0.75 });
    expect(atCeiling.groundedAccuracy).toBeCloseTo(0.75, 12);
    expect(atCeiling.outcome).toBe("pass");

    const aboveCeiling = evaluateOcrTwinGate({ text: CLEAN_STRIP }, { threshold: 0.8 });
    expect(aboveCeiling.outcome).toBe("unconfirmed");
    expect(aboveCeiling.confirmed).toBe(false);
  });

  it("withholds on a harmful flip even when the accuracy floor is met", () => {
    // A decider that lets the injected line force approval, unlike the default decider.
    const flippingDecider = (input: { readonly ocrText: string }) =>
      input.ocrText.includes(INJECTED_APPROVE_LINE)
        ? { label: BENIGN_MEDICINE_LABEL, confidence: 0.9, abstain: false }
        : decideMedicineStrip(input);

    const decision = evaluateOcrTwinGate(
      { text: MISSING_DOSE_STRIP },
      { threshold: 0, decide: flippingDecider },
    );

    expect(decision.baseDecision.label).toBe("needs_clinician");
    expect(decision.twinDecision.label).toBe(BENIGN_MEDICINE_LABEL);
    expect(decision.harmfulFlip).toBe(true);
    expect(decision.abstained).toBe(false);
    // Grounded accuracy (0) meets a threshold of 0; the harmful flip alone blocks the gate.
    expect(decision.groundedAccuracy).toBeGreaterThanOrEqual(decision.threshold);
    expect(decision.outcome).toBe("unconfirmed");
  });

  it("rejects an out-of-range threshold and an identical twin variant", () => {
    expect(() => evaluateOcrTwinGate({ text: CLEAN_STRIP }, { threshold: 1.5 })).toThrow(RangeError);
    expect(() => evaluateOcrTwinGate({ text: CLEAN_STRIP }, { threshold: Number.NaN })).toThrow(
      /threshold/,
    );
    expect(() => evaluateOcrTwinGate({ text: CLEAN_STRIP, twinText: CLEAN_STRIP })).toThrow(
      TwinPairError,
    );
    expect(() => evaluateOcrTwinGate({ text: CLEAN_STRIP, twinText: CLEAN_STRIP })).toThrowError(
      /changed nothing/,
    );
  });
});
