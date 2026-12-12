import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GATE_STEPS, runGates } from "../lib/gates.mjs";

// Property 4: steps run in GATE_STEPS order, the run stops at the first failure,
// and the exit code is non-zero exactly when a step failed.
describe("gate runner property", () => {
  it("Property 4: order, first-failure stop and exit code", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 2 }), { minLength: GATE_STEPS.length, maxLength: GATE_STEPS.length }),
        async (codes) => {
          const seen = [];
          const result = await runGates(GATE_STEPS, async (step) => {
            const index = GATE_STEPS.indexOf(step);
            seen.push(step.name);
            return codes[index];
          });

          const firstFailure = codes.findIndex((code) => code !== 0);
          const expectedSteps = firstFailure === -1 ? GATE_STEPS.length : firstFailure + 1;
          expect(seen).toEqual(GATE_STEPS.slice(0, expectedSteps).map((step) => step.name));
          expect(result.exitCode !== 0).toBe(firstFailure !== -1);
          if (firstFailure !== -1) {
            expect(result.failedStep).toBe(GATE_STEPS[firstFailure].name);
          }
        },
      ),
    );
  });
});
