/**
 * @typedef {{ readonly name: string; readonly command: "npm"; readonly args: readonly string[] }} GateStep
 */

/** The nine gate steps in the order they run. Each one is an npm script at the root. */
export const GATE_STEPS = Object.freeze([
  { name: "typecheck", command: "npm", args: ["run", "typecheck"] },
  { name: "lint", command: "npm", args: ["run", "lint"] },
  { name: "guardrail-explorer", command: "npm", args: ["run", "guardrail:explorer"] },
  { name: "test", command: "npm", args: ["run", "test"] },
  { name: "build", command: "npm", args: ["run", "build"] },
  { name: "size", command: "npm", args: ["run", "size"] },
  { name: "licences", command: "npm", args: ["run", "licences"] },
  { name: "security-audit", command: "npm", args: ["run", "security-audit"] },
  { name: "e2e", command: "npm", args: ["run", "e2e"] },
]);

/**
 * Runs steps in order and stops at the first failure.
 *
 * @param {readonly GateStep[]} steps
 * @param {(step: GateStep) => Promise<number>} run resolves to the child exit code
 * @returns {Promise<{ exitCode: number; failedStep?: string }>}
 */
export async function runGates(steps, run) {
  for (const step of steps) {
    const code = await run(step);
    if (code !== 0) {
      return { exitCode: code, failedStep: step.name };
    }
  }
  return { exitCode: 0 };
}
