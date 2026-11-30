import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyLicence, evaluateLicences } from "../lib/licences.mjs";

// Property 6: copyleft and non-commercial licences are rejected, and a dependency missing from the register is reported.
describe("licence property", () => {
  it("Property 6: rejects any licence string containing a blocked term", () => {
    const blockedTerm = fc.constantFrom("GPL", "LGPL", "AGPL", "SSPL", "non-commercial", "NON-COMMERCIAL", "noncommercial");
    fc.assert(
      fc.property(fc.string(), blockedTerm, fc.string(), (before, term, after) => {
        expect(classifyLicence(`${before}${term}${after}`).allowed).toBe(false);
      }),
    );
  });

  it("Property 6: reports every direct dependency absent from the register", () => {
    const packageName = fc.stringMatching(/^[a-z][a-z0-9-]{2,12}$/).filter((name) => name !== "alpha");
    fc.assert(
      fc.property(packageName, (name) => {
        const deps = [{ name, spec: "1.0.0", workspace: "root", installedVersion: "1.0.0", installedLicence: "MIT" }];
        const problems = evaluateLicences(deps, [{ name: "alpha", version: "1.0.0", licence: "MIT", purpose: "x" }]);
        expect(problems.some((line) => line.startsWith(`${name}:`))).toBe(true);
      }),
    );
  });
});
