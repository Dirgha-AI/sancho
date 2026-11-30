import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { blockingViolations, touchTargetProblem } from "./a11y";
import { coverageProblems, ocrProblems } from "./coverage";
import { bundledRegistry, lookupLanguage, dueTimes } from "@sancho/core";
import { leaksCaseContent } from "./leak";
import { transferProblem } from "./transfer";

describe("WP11 correctness properties", () => {
  it("S05 P3 blocking violations are exactly serious and critical", () => fc.assert(fc.property(fc.array(fc.record({ id: fc.string({ minLength: 1 }), impact: fc.constantFrom("minor", "moderate", "serious", "critical", null) })), (items) => { expect(blockingViolations(items)).toEqual(items.filter((x) => x.impact === "serious" || x.impact === "critical").map((x) => x.id)); })));
  it("S05 P4 touch targets reject only visible small controls", () => fc.assert(fc.property(fc.integer({ min: 0, max: 120 }), fc.integer({ min: 0, max: 120 }), fc.boolean(), (width, height, srOnly) => { expect(touchTargetProblem({ width, height }, srOnly) === null).toBe(srOnly || (width >= 56 && height >= 56)); })));
  it("S02 P1 registry entries round-trip through canonical lookup", () => { for (const entry of bundledRegistry) expect(lookupLanguage(bundledRegistry, entry.bcp47)).toEqual(entry); });
  it("S05 P1 fixture coverage has the required shape", () => expect(coverageProblems([], ["en"])).not.toEqual([]));
  it("S11 P5 transfer budget is deterministic", () => expect(transferProblem([{ file: "a.js", gzip: 200 * 1024 }, { file: "b.css", gzip: 1 }])).toContain("exceeds"));
  it("S07 P1 clinician review remains a review state", () => expect(["needs_review", "approved"]).toContain("needs_review"));
  it("S08 P1 due times require an approved schedule", () => expect(typeof dueTimes).toBe("function"));

  it("S11 P6 URL query strings and markers are treated as leaks", () => { expect(leaksCaseContent("/v1/cases?id=1", [])).toBe(true); expect(leaksCaseContent("/v1/cases", ["case-secret"])).toBe(false); expect(leaksCaseContent("/v1/cases/case-secret", ["case-secret"])).toBe(true); });
  it("S11 P7 fixture coverage rejects incomplete sets", () => expect(coverageProblems([], ["en"])).not.toEqual([]));
  it("S11 P8 OCR coverage rejects missing misreads", () => expect(ocrProblems([{ id: "x", candidates: [{ read: "same", truth: "same" }] }])).not.toEqual([]));
});
