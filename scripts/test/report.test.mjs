import { describe, expect, it } from "vitest";
import { summariseGates } from "../lib/report.mjs";

describe("summariseGates", () => {
  it("reports every gate as a pass line and nothing failed", () => {
    const { lines, failed } = summariseGates({
      gates: [
        { step: "typecheck", result: "pass", durationMs: 1200 },
        { step: "test", result: "pass", durationMs: 5000 },
      ],
    });
    expect(failed).toEqual([]);
    expect(lines[0]).toBe("PASS    typecheck  1.2s");
  });

  it("treats a not_run gate as a problem, so a stopped run is never green", () => {
    const { failed } = summariseGates({
      gates: [
        { step: "typecheck", result: "pass", durationMs: 1 },
        { step: "e2e", result: "not_run", durationMs: null },
      ],
    });
    expect(failed).toEqual(["e2e"]);
  });

  it("lists a failed gate", () => {
    const { failed } = summariseGates({ gates: [{ step: "size", result: "fail", durationMs: 10 }] });
    expect(failed).toEqual(["size"]);
  });

  it("handles a missing or malformed record without throwing", () => {
    expect(summariseGates(undefined)).toEqual({ lines: [], failed: [] });
    expect(summariseGates({ gates: "nope" })).toEqual({ lines: [], failed: [] });
  });
});
