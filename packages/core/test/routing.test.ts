import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMERGENCY_DIAL_TARGET, routeRedFlags, type RoutingDecision } from "../src/redflags/route.js";
import type { RedFlagResult } from "../src/redflags/evaluate.js";
import type { RedFlagState } from "../src/redflags/types.js";

const SEED = 20241118;
const RUNS = 200;
const STATES: readonly RedFlagState[] = ["triggered", "negative_by_explicit_answer", "unclear", "not_screened"];
const ALLOWED_ACTIONS: readonly RoutingDecision["action"][] = [
  "emergency",
  "clinician_review_unclear",
  "clinician_review",
];

// Evidence uses only synthetic question IDs, so the serialised decision cannot contain a reassuring word by accident.
const evidence = fc.array(
  fc.record({ kind: fc.constant("question" as const), questionId: fc.constantFrom("q_breathing", "q_chest_pain") }),
  { maxLength: 2 },
);

describe("red-flag routing", () => {
  it("returns emergency with tel:112 only for a triggered result", () => {
    const decision = routeRedFlags({ state: "triggered", evidence: [{ kind: "question", questionId: "q_breathing" }] });
    expect(decision).toEqual({
      action: "emergency",
      dialTarget: "tel:112",
      evidence: [{ kind: "question", questionId: "q_breathing" }],
    });
    expect(EMERGENCY_DIAL_TARGET).toBe("tel:112");
  });

  it("maps explicit negatives to clinician review and unclear states to clinician review unclear", () => {
    expect(routeRedFlags({ state: "negative_by_explicit_answer", evidence: [] }).action).toBe("clinician_review");
    expect(routeRedFlags({ state: "unclear", evidence: [] }).action).toBe("clinician_review_unclear");
    expect(routeRedFlags({ state: "not_screened", evidence: [] }).action).toBe("clinician_review_unclear");
  });

  it("falls back to clinician review unclear for an unexpected state value", () => {
    const unexpected = { state: "routine", evidence: [] } as unknown as RedFlagResult;
    expect(routeRedFlags(unexpected).action).toBe("clinician_review_unclear");
  });

  it("is synchronous", () => {
    expect(routeRedFlags({ state: "unclear", evidence: [] })).not.toBeInstanceOf(Promise);
  });
});

describe("routing properties", () => {
  it("P6: every state maps to an allowed action, and only triggered maps to emergency", () => {
    fc.assert(
      fc.property(fc.constantFrom(...STATES), evidence, (state, items) => {
        const decision = routeRedFlags({ state, evidence: items });
        expect(ALLOWED_ACTIONS).toContain(decision.action);
        expect(decision.action === "emergency").toBe(state === "triggered");
        expect(decision.evidence).toEqual(items);
        if (decision.action === "emergency") {
          expect(decision.dialTarget).toBe("tel:112");
        } else {
          expect("dialTarget" in decision).toBe(false);
        }
        expect(JSON.stringify(decision)).not.toMatch(/routine|safe|no_action|no action/i);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
