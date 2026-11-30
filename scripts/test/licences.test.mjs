import { describe, expect, it } from "vitest";
import { classifyLicence, evaluateLicences, parseRegister } from "../lib/licences.mjs";

const register = `# Licence register

| Name | Version | Licence | Purpose |
|---|---|---|---|
| alpha | 1.2.3 | MIT | Synthetic package A |
| beta | 2.0.0 | Apache-2.0 | Synthetic package B |
`;

describe("parseRegister", () => {
  it("reads one row per table line and skips the header", () => {
    expect(parseRegister(register)).toEqual([
      { name: "alpha", version: "1.2.3", licence: "MIT", purpose: "Synthetic package A" },
      { name: "beta", version: "2.0.0", licence: "Apache-2.0", purpose: "Synthetic package B" },
    ]);
  });
});

describe("classifyLicence", () => {
  it("accepts allowlisted licences and alternatives that are all allowed", () => {
    expect(classifyLicence("MIT")).toEqual({ allowed: true });
    expect(classifyLicence("(MIT OR Apache-2.0)")).toEqual({ allowed: true });
  });

  it("rejects GPL, AGPL, SSPL and non-commercial licences", () => {
    for (const licence of ["GPL-3.0", "AGPL-3.0-only", "LGPL-2.1", "SSPL-1.0", "Non-Commercial"]) {
      expect(classifyLicence(licence).allowed).toBe(false);
    }
  });

  it("rejects a missing licence and an unknown one", () => {
    expect(classifyLicence(undefined).allowed).toBe(false);
    expect(classifyLicence("SEE LICENSE IN FILE").allowed).toBe(false);
  });
});

describe("evaluateLicences", () => {
  const rows = parseRegister(register);

  it("passes when rows match installed versions and licences are allowed", () => {
    const deps = [
      { name: "alpha", spec: "1.2.3", workspace: "root", installedVersion: "1.2.3", installedLicence: "MIT" },
    ];
    expect(evaluateLicences(deps, rows)).toEqual([]);
  });

  it("reports a missing row, a version mismatch, a blocked licence and a non-exact pin", () => {
    const deps = [
      { name: "gamma", spec: "1.0.0", workspace: "root", installedVersion: "1.0.0", installedLicence: "MIT" },
      { name: "alpha", spec: "1.2.3", workspace: "root", installedVersion: "1.2.4", installedLicence: "MIT" },
      { name: "beta", spec: "^2.0.0", workspace: "apps/web", installedVersion: "2.0.0", installedLicence: "GPL-3.0" },
    ];
    const problems = evaluateLicences(deps, rows);
    expect(problems.some((line) => line.startsWith("gamma:"))).toBe(true);
    expect(problems.some((line) => line.startsWith("alpha:"))).toBe(true);
    expect(problems.some((line) => line.startsWith("beta:") && line.includes("GPL"))).toBe(true);
    expect(problems.some((line) => line.startsWith("beta:") && line.includes("exact"))).toBe(true);
  });

  it("reports a dependency that is not installed", () => {
    const deps = [{ name: "alpha", spec: "1.2.3", workspace: "root" }];
    expect(evaluateLicences(deps, rows)[0]).toMatch(/npm install/);
  });
});
