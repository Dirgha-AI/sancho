import { describe, expect, it } from "vitest";
import { GATE_STEPS, runGates } from "../lib/gates.mjs";

describe("GATE_STEPS", () => {
  it("lists the nine gates in the required order", () => {
    expect(GATE_STEPS.map((step) => step.name)).toEqual([
      "typecheck",
      "lint",
      "guardrail-explorer",
      "test",
      "build",
      "size",
      "licences",
      "security-audit",
      "e2e",
    ]);
  });

  it("runs the guardrail explorer after lint and before test, via its npm script", () => {
    const index = GATE_STEPS.findIndex((step) => step.name === "guardrail-explorer");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(GATE_STEPS[index - 1]?.name).toBe("lint");
    expect(GATE_STEPS[index + 1]?.name).toBe("test");
    expect(GATE_STEPS[index]).toEqual({
      name: "guardrail-explorer",
      command: "npm",
      args: ["run", "guardrail:explorer"],
    });
  });
});

describe("runGates with a fake runner", () => {
  it("runs every step in order and exits 0 when all pass", async () => {
    const seen = [];
    const result = await runGates(GATE_STEPS, async (step) => {
      seen.push(step.name);
      return 0;
    });
    expect(seen).toEqual(GATE_STEPS.map((step) => step.name));
    expect(result).toEqual({ exitCode: 0 });
  });

  it("stops at the first failing step and returns its exit code", async () => {
    const seen = [];
    const result = await runGates(GATE_STEPS, async (step) => {
      seen.push(step.name);
      return step.name === "build" ? 3 : 0;
    });
    expect(seen).toEqual(["typecheck", "lint", "guardrail-explorer", "test", "build"]);
    expect(result).toEqual({ exitCode: 3, failedStep: "build" });
  });

  it("stops at guardrail-explorer when it fails and never runs test or later steps", async () => {
    const seen = [];
    const result = await runGates(GATE_STEPS, async (step) => {
      seen.push(step.name);
      return step.name === "guardrail-explorer" ? 7 : 0;
    });
    expect(seen).toEqual(["typecheck", "lint", "guardrail-explorer"]);
    expect(result).toEqual({ exitCode: 7, failedStep: "guardrail-explorer" });
  });
});
