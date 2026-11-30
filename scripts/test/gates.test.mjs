import { describe, expect, it } from "vitest";
import { GATE_STEPS, runGates } from "../lib/gates.mjs";

describe("GATE_STEPS", () => {
  it("lists the eight gates in the required order", () => {
    expect(GATE_STEPS.map((step) => step.name)).toEqual([
      "typecheck",
      "lint",
      "test",
      "build",
      "size",
      "licences",
      "security-audit",
      "e2e",
    ]);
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
    expect(seen).toEqual(["typecheck", "lint", "test", "build"]);
    expect(result).toEqual({ exitCode: 3, failedStep: "build" });
  });
});
