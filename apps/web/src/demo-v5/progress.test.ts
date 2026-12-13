import { describe, expect, it } from "vitest";
import { clampProgress } from "./progress";

describe("clampProgress", () => {
  it("clamps elapsed time to the 0..1 range", () => {
    expect(clampProgress(0, 1000)).toBe(0);
    expect(clampProgress(500, 1000)).toBe(0.5);
    expect(clampProgress(1000, 1000)).toBe(1);
    expect(clampProgress(2500, 1000)).toBe(1);
    expect(clampProgress(-10, 1000)).toBe(0);
  });

  it("treats a missing or zero duration as complete", () => {
    expect(clampProgress(10, 0)).toBe(1);
    expect(clampProgress(10, Number.NaN)).toBe(1);
  });
});
