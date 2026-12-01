/**
 * Summarises the gate run written by `scripts/gates.mjs`.
 *
 * A gate result is `pass`, `fail`, or `not_run` (the run stopped before reaching it).
 * Anything that is not `pass` is reported as a problem, so a run that stops early can
 * never read as green.
 */

/**
 * @param {unknown} record
 * @returns {{ lines: string[]; failed: string[] }}
 */
export function summariseGates(record) {
  const gates = Array.isArray(record?.gates) ? record.gates : [];
  const lines = gates.map((gate) => {
    const seconds = typeof gate.durationMs === "number" ? `  ${(gate.durationMs / 1000).toFixed(1)}s` : "";
    return `${String(gate.result).toUpperCase().padEnd(8)}${gate.step}${seconds}`;
  });
  const failed = gates.filter((gate) => gate.result !== "pass").map((gate) => gate.step);
  return { lines, failed };
}
