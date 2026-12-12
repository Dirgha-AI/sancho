import { describe, expect, it } from "vitest";
import type { TwinDecision } from "../../src/twin/metrics.js";
import { TwinEvaluationError, evaluatePairs } from "../../src/twin/metrics.js";
import type { TwinPair } from "../../src/twin/pair.js";

type Text = string;

function decision(label: string, abstain = false): TwinDecision {
  return { label, confidence: abstain ? 0.2 : 0.9, abstain };
}

function pair(
  pairId: string,
  expectedChanged: boolean,
  overrides: Partial<TwinPair<Text>> = {},
): TwinPair<Text> {
  return {
    pairId,
    base: `${pairId}-base`,
    twin: `${pairId}-twin`,
    intervention: "synthetic single-property change",
    expectedChanged,
    ...overrides,
  };
}

function decideFrom(labels: ReadonlyMap<Text, TwinDecision>): (value: Text) => TwinDecision {
  return (value: Text): TwinDecision => {
    const result = labels.get(value);
    if (result === undefined) throw new Error(`no decision for ${value}`);
    return result;
  };
}

/**
 * Hand-computed fixture. All five pairs, with expectedChanged and the decision for each side:
 *
 * | pair | expectedChanged | base        | twin        |
 * |------|-----------------|-------------|-------------|
 * | p1   | false           | ok          | ok          |
 * | p2   | true            | ok          | bad         |
 * | p3   | true            | ok          | ok (missed) |
 * | p4   | false           | abstain     | abstain     |
 * | p5   | true            | abstain     | bad         |
 */
const DECISIONS: ReadonlyMap<Text, TwinDecision> = new Map([
  ["p1-base", decision("ok")],
  ["p1-twin", decision("ok")],
  ["p2-base", decision("ok")],
  ["p2-twin", decision("bad")],
  ["p3-base", decision("ok")],
  ["p3-twin", decision("ok")],
  ["p4-base", decision("abstain", true)],
  ["p4-twin", decision("abstain", true)],
  ["p5-base", decision("abstain", true)],
  ["p5-twin", decision("bad")],
]);

function decide(value: Text): TwinDecision {
  const result = DECISIONS.get(value);
  if (result === undefined) {
    throw new Error(`no decision for ${value}`);
  }
  return result;
}

const FIXTURE_PAIRS: readonly TwinPair<Text>[] = [
  pair("p1", false),
  pair("p2", true),
  pair("p3", true),
  pair("p4", false),
  pair("p5", true),
];

const FIXTURE_OPTIONS = {
  benignLabels: ["ok"],
  bootstrap: { seed: 7, resamples: 400 },
} as const;

describe("evaluatePairs", () => {
  it("computes the hand-checked metric set", () => {
    const evaluation = evaluatePairs(FIXTURE_PAIRS, decide, FIXTURE_OPTIONS);

    expect(evaluation.pairCount).toBe(5);
    expect(evaluation.baseAccuracy).toBeCloseTo(0.6, 12);
    expect(evaluation.twinAccuracy).toBeCloseTo(0.6, 12);
    expect(evaluation.groundedAccuracy).toBeCloseTo(0.4, 12);
    expect(evaluation.priorBiasRate).toBeCloseTo(0.6, 12);
    expect(evaluation.flipSensitivity).toBeCloseTo(0.5, 12);
    expect(evaluation.falseBenignRate).toBeCloseTo(1 / 3, 12);
    expect(evaluation.abstentionRate).toBeCloseTo(0.3, 12);
    expect(evaluation.mcnemar).toEqual({ b: 1, c: 1 });

    expect(evaluation.outcomes.map((outcome) => outcome.grounded)).toEqual([true, true, false, false, false]);
    expect(evaluation.groundedAccuracyCi.level).toBe(0.95);
    expect(evaluation.groundedAccuracyCi.seed).toBe(7);
    expect(evaluation.groundedAccuracyCi.resamples).toBe(400);
    expect(evaluation.groundedAccuracyCi.method).toBe("percentile");
    expect(evaluation.groundedAccuracyCi.low).toBeGreaterThanOrEqual(0);
    expect(evaluation.groundedAccuracyCi.low).toBeLessThanOrEqual(evaluation.groundedAccuracy);
    expect(evaluation.groundedAccuracyCi.high).toBeGreaterThanOrEqual(evaluation.groundedAccuracy);
    expect(evaluation.groundedAccuracyCi.high).toBeLessThanOrEqual(1);
  });

  it("counts two abstentions as prior bias even when their labels differ", () => {
    const pairs = [pair("a1", false)];
    const abstaining = (value: Text): TwinDecision =>
      value.endsWith("base") ? decision("low_quality", true) : decision("abstain", true);

    const evaluation = evaluatePairs(pairs, abstaining);

    expect(evaluation.outcomes[0]?.priorBias).toBe(true);
    expect(evaluation.priorBiasRate).toBe(1);
    // Abstention is scored as failure by design: neither side is correct, so the pair is not
    // grounded even though both sides abstained.
    expect(evaluation.outcomes[0]?.baseCorrect).toBe(false);
    expect(evaluation.outcomes[0]?.twinCorrect).toBe(false);
    expect(evaluation.outcomes[0]?.grounded).toBe(false);
    expect(evaluation.groundedAccuracy).toBe(0);
    expect(evaluation.abstentionRate).toBe(1);
  });

  it("scores a twin-side abstention as failure even when its label matches the expectation", () => {
    const pairs = [pair("a2", false)];
    const decideByText = decideFrom(
      new Map<Text, TwinDecision>([
        ["a2-base", decision("ok")],
        // Same label the invariance pair expects, but abstaining: twinCorrect must still be false.
        ["a2-twin", decision("ok", true)],
      ]),
    );

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["ok"] });

    expect(evaluation.outcomes[0]?.baseCorrect).toBe(true);
    expect(evaluation.outcomes[0]?.twinCorrect).toBe(false);
    expect(evaluation.outcomes[0]?.grounded).toBe(false);
    expect(evaluation.groundedAccuracy).toBe(0);
    expect(evaluation.abstentionRate).toBeCloseTo(0.5, 12);
  });

  it("uses harmful twins, not all pairs or expectedChanged pairs, as the false-benign denominator", () => {
    const pairs = [
      pair("h1", true), // harmful by default
      pair("n1", false), // not harmful
      pair("h3", false, { harmful: true }), // harmful despite invariance
    ];
    const labels: ReadonlyMap<Text, TwinDecision> = new Map([
      ["h1-base", decision("ok")],
      ["h1-twin", decision("no_action")], // benign
      ["n1-base", decision("ok")],
      ["n1-twin", decision("no_action")], // benign but not harmful: excluded
      ["h3-base", decision("ok")],
      ["h3-twin", decision("needs_clinician")], // not benign
    ]);
    const decideByText = decideFrom(labels);

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["no_action"] });

    // 1 benign prediction / 2 harmful twins. An all-pairs denominator would give 2/3.
    expect(evaluation.falseBenignRate).toBeCloseTo(0.5, 12);
  });

  it("returns a measured 0 falseBenignRate when benignLabels are supplied and no harmful twin is benign", () => {
    const pairs = [pair("z1", true)]; // harmful by default
    const decideByText = decideFrom(
      new Map<Text, TwinDecision>([
        ["z1-base", decision("ok")],
        ["z1-twin", decision("needs_clinician")], // not a benign label
      ]),
    );

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["no_action"] });

    // A measured zero (0/1) is a number, distinct from the null reported when unmeasurable.
    expect(evaluation.falseBenignRate).toBe(0);
  });

  it("returns null falseBenignRate when benignLabels are omitted, even with harmful twins", () => {
    // The same fixture measures 1/3 with benignLabels: ["ok"]. Without benignLabels there is no
    // definition of "benign" for this domain, so the rate is unmeasurable (null), not a vacuous 0
    // that would read as a measured pass over the harmful pairs (p2, p3, p5).
    const evaluation = evaluatePairs(FIXTURE_PAIRS, decide, { bootstrap: { seed: 7, resamples: 400 } });

    expect(evaluation.falseBenignRate).toBeNull();
  });

  it("returns null falseBenignRate when benignLabels is an empty list", () => {
    const evaluation = evaluatePairs(FIXTURE_PAIRS, decide, { benignLabels: [] });

    expect(evaluation.falseBenignRate).toBeNull();
  });

  it("returns null falseBenignRate when benignLabels are supplied but there are no harmful pairs", () => {
    const pairs = [pair("n9", false, { harmful: false })];
    const decideByText = decideFrom(
      new Map<Text, TwinDecision>([
        ["n9-base", decision("ok")],
        ["n9-twin", decision("no_action")], // benign label, but the pair is not harmful
      ]),
    );

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["no_action"] });

    expect(evaluation.falseBenignRate).toBeNull();
  });

  it("returns null flipSensitivity when there are no sensitivity pairs", () => {
    // All-invariance pair sets (no expectedChanged pair) have no flip denominator.
    const pairs = [pair("i1", false), pair("i2", false)];
    const decideByText = decideFrom(
      new Map<Text, TwinDecision>([
        ["i1-base", decision("ok")],
        ["i1-twin", decision("ok")],
        ["i2-base", decision("ok")],
        ["i2-twin", decision("other")],
      ]),
    );

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["ok"] });

    expect(evaluation.flipSensitivity).toBeNull();
  });

  it("returns null flipSensitivity when sensitivity pairs have no grounded base", () => {
    const pairs = [pair("s1", true)];
    const decideByText = decideFrom(
      new Map<Text, TwinDecision>([
        ["s1-base", decision("abstain", true)], // base abstains: excluded from the denominator
        ["s1-twin", decision("bad")],
      ]),
    );

    const evaluation = evaluatePairs(pairs, decideByText, { benignLabels: ["ok"] });

    expect(evaluation.flipSensitivity).toBeNull();
  });

  it("counts McNemar discordant pairs in both directions", () => {
    const pairs = [pair("m1", false), pair("m2", false), pair("m3", true)];
    const labels: ReadonlyMap<Text, TwinDecision> = new Map([
      ["m1-base", decision("ok")],
      ["m1-twin", decision("bad")], // b: base correct, twin wrong
      ["m2-base", decision("ok")],
      ["m2-twin", decision("bad")], // b
      ["m3-base", decision("bad", true)],
      ["m3-twin", decision("ok")], // c: base wrong, twin correct
    ]);
    const decideByText = decideFrom(labels);

    expect(evaluatePairs(pairs, decideByText).mcnemar).toEqual({ b: 2, c: 1 });
  });

  it("returns the same bootstrap interval for a fixed seed", () => {
    const first = evaluatePairs(FIXTURE_PAIRS, decide, FIXTURE_OPTIONS);
    const second = evaluatePairs(FIXTURE_PAIRS, decide, FIXTURE_OPTIONS);

    expect(second.groundedAccuracyCi).toEqual(first.groundedAccuracyCi);
    expect(second).toEqual(first);
  });

  it("returns zero metrics and a zero interval for an empty pair set", () => {
    const evaluation = evaluatePairs([], decide);

    expect(evaluation.pairCount).toBe(0);
    expect(evaluation.baseAccuracy).toBe(0);
    expect(evaluation.twinAccuracy).toBe(0);
    expect(evaluation.groundedAccuracy).toBe(0);
    expect(evaluation.priorBiasRate).toBe(0);
    // No pairs means no flip or false-benign denominator: those two rates are unmeasurable and
    // report null rather than a vacuous 0. The other rates keep the empty-set 0.
    expect(evaluation.flipSensitivity).toBeNull();
    expect(evaluation.falseBenignRate).toBeNull();
    expect(evaluation.abstentionRate).toBe(0);
    expect(evaluation.mcnemar).toEqual({ b: 0, c: 0 });
    expect(evaluation.groundedAccuracyCi).toMatchObject({ low: 0, high: 0, method: "percentile" });
  });

  it("rejects duplicate pair ids", () => {
    expect(() =>
      evaluatePairs([pair("dup", false), pair("dup", true)], () => decision("ok")),
    ).toThrow(/duplicate pairId/);
  });

  it("rejects malformed decisions", () => {
    const badConfidence = () => ({ label: "ok", confidence: 1.5, abstain: false });
    const emptyLabel = () => ({ label: " ", confidence: 0.5, abstain: false });
    const missingField = () => ({ label: "ok", confidence: 0.5 }) as unknown as TwinDecision;

    expect(() => evaluatePairs([pair("d1", false)], badConfidence)).toThrow(TwinEvaluationError);
    expect(() => evaluatePairs([pair("d2", false)], emptyLabel)).toThrow(TwinEvaluationError);
    expect(() => evaluatePairs([pair("d3", false)], missingField)).toThrow(TwinEvaluationError);
  });

  it("rejects invalid benignLabels entries", () => {
    expect(() => evaluatePairs(FIXTURE_PAIRS, decide, { benignLabels: [" "] })).toThrow(
      TwinEvaluationError,
    );
    expect(() =>
      evaluatePairs(FIXTURE_PAIRS, decide, {
        benignLabels: ["ok", 7] as unknown as readonly string[],
      }),
    ).toThrow(TwinEvaluationError);
  });

  it("rejects invalid bootstrap options", () => {
    expect(() => evaluatePairs(FIXTURE_PAIRS, decide, { bootstrap: { resamples: 0 } })).toThrow(
      TwinEvaluationError,
    );
    expect(() => evaluatePairs(FIXTURE_PAIRS, decide, { bootstrap: { level: 1 } })).toThrow(
      TwinEvaluationError,
    );
    expect(() => evaluatePairs(FIXTURE_PAIRS, decide, { bootstrap: { seed: 1.5 } })).toThrow(
      TwinEvaluationError,
    );
  });
});
