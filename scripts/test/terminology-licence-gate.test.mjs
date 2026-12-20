import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  REGISTER_RELATIVE_PATH,
  evaluateTerminologyFiles,
  loadRegister,
  runGate,
} from "../lib/terminology-licence-gate.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const scriptPath = path.join(repoRoot, "scripts/terminology-licence-gate.mjs");
const register = loadRegister(repoRoot).register;
const snomed = register.find((entry) => entry.id === "snomed-ct");
const loinc = register.find((entry) => entry.id === "loinc");
const local = register.find((entry) => entry.id === "local-fixture");

const tempRoots = [];

function makeRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "sancho-terminology-gate-"));
  tempRoots.push(root);
  mkdirSync(path.join(root, path.dirname(REGISTER_RELATIVE_PATH)), { recursive: true });
  copyFileSync(path.join(repoRoot, REGISTER_RELATIVE_PATH), path.join(root, REGISTER_RELATIVE_PATH));
  mkdirSync(path.join(root, "fixtures/terminology"), { recursive: true });
  return root;
}

function writeFixture(root, name, document) {
  writeFileSync(path.join(root, "fixtures/terminology", name), JSON.stringify(document, null, 2));
}

function validLocalFixture(overrides = {}) {
  return {
    format: "sancho-terminology-subset@1",
    fixture: true,
    cleanRoom: true,
    label: "Clean-room local fixture",
    codeSystemId: "local-fixture",
    source: "fixtures/terminology/local.json",
    licence: "Apache-2.0",
    attribution: local.requiredAttribution,
    redistributionAllowed: true,
    entries: [{ code: "LOCAL-ONE", display: "Synthetic fixture term: one", factKey: "one" }],
    ...overrides,
  };
}

function validLoincFixture(entryCount) {
  return {
    format: "sancho-terminology-subset@1",
    fixture: true,
    cleanRoom: true,
    label: "Clean-room LOINC fixture",
    codeSystemId: "loinc",
    source: "fixtures/terminology/loinc.json",
    licence: loinc.licence,
    attribution: loinc.requiredAttribution,
    redistributionAllowed: true,
    entries: Array.from({ length: entryCount }, (_value, index) => ({
      code: `SYNTH-${index}`,
      display: `Synthetic fixture term ${index}`,
    })),
  };
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("terminology licence gate", () => {
  it("passes on the repository tree and checks the bundled clean-room fixture", () => {
    const result = runGate(repoRoot);
    expect(result.problems).toEqual([]);
    expect(result.filesChecked).toContain(
      "packages/core/src/terminology/data/local-display-terms.subset.json",
    );
  });

  it("passes for a valid clean-room local fixture within the cap", () => {
    expect(evaluateTerminologyFiles([{ path: "fixtures/terminology/local.json", content: JSON.stringify(validLocalFixture()) }], register)).toEqual([]);
    expect(
      evaluateTerminologyFiles(
        [{ path: "fixtures/terminology/loinc.json", content: JSON.stringify(validLoincFixture(loinc.maxBundledCodes)) }],
        register,
      ),
    ).toEqual([]);
  });

  it("fails when bundled terminology content lacks licence/allowed-redistribution metadata", () => {
    const content = JSON.stringify({
      codeSystemId: "local-fixture",
      entries: [{ code: "LOCAL-ONE", display: "Synthetic fixture term: one" }],
    });
    const problems = evaluateTerminologyFiles([{ path: "fixtures/terminology/bare.json", content }], register);
    expect(problems.some((problem) => problem.includes("missing licence metadata"))).toBe(true);
    expect(problems.some((problem) => problem.includes("missing redistributionAllowed metadata"))).toBe(true);
    expect(problems.some((problem) => problem.includes("missing required attribution text"))).toBe(true);
    expect(problems.some((problem) => problem.includes("must be labelled fixture and cleanRoom"))).toBe(true);
  });

  it("fails when bundled content targets SNOMED CT whose register entry forbids redistribution", () => {
    const content = JSON.stringify({
      format: "sancho-terminology-subset@1",
      fixture: true,
      cleanRoom: true,
      label: "Unlicensed fixture",
      codeSystemId: "snomed-ct",
      source: "fixtures/terminology/snomed.json",
      licence: snomed.licence,
      attribution: snomed.requiredAttribution,
      redistributionAllowed: true,
      entries: [{ code: "123456", display: "Synthetic fixture term" }],
    });
    const problems = evaluateTerminologyFiles([{ path: "fixtures/terminology/snomed.json", content }], register);
    expect(problems.some((problem) => problem.includes('redistribution not allowed by licence register for "snomed-ct"'))).toBe(true);
  });

  it("fails when content exceeds the permitted redistribution cap", () => {
    const content = JSON.stringify(validLoincFixture(loinc.maxBundledCodes + 1));
    const problems = evaluateTerminologyFiles([{ path: "fixtures/terminology/loinc.json", content }], register);
    expect(problems.some((problem) => problem.includes("exceed maxBundledCodes"))).toBe(true);
  });

  it("fails when attribution text does not match the register or the code system is unknown", () => {
    const mismatch = evaluateTerminologyFiles(
      [{ path: "fixtures/terminology/local.json", content: JSON.stringify(validLocalFixture({ attribution: "No attribution" })) }],
      register,
    );
    expect(mismatch.some((problem) => problem.includes("attribution must match"))).toBe(true);

    const unknown = evaluateTerminologyFiles(
      [{ path: "fixtures/terminology/unknown.json", content: JSON.stringify(validLocalFixture({ codeSystemId: "urn:unknown" })) }],
      register,
    );
    expect(unknown.some((problem) => problem.includes("not in the licence register"))).toBe(true);
  });

  it("fails when content is not labelled a clean-room fixture or carries unexpected fields", () => {
    const unlabelled = evaluateTerminologyFiles(
      [{ path: "fixtures/terminology/unlabelled.json", content: JSON.stringify(validLocalFixture({ fixture: false, cleanRoom: false })) }],
      register,
    );
    expect(unlabelled.some((problem) => problem.includes("must be labelled fixture and cleanRoom"))).toBe(true);

    const extra = evaluateTerminologyFiles(
      [
        {
          path: "fixtures/terminology/extra.json",
          content: JSON.stringify(validLocalFixture({ bundledTerms: ["hidden licensed content"] })),
        },
      ],
      register,
    );
    expect(extra.some((problem) => problem.includes('unexpected field "bundledTerms"'))).toBe(true);
  });

  it("fails when the licence register itself is incomplete", () => {
    const broken = [{ id: "x", system: "http://example.org/x" }];
    const problems = evaluateTerminologyFiles([], broken);
    expect(problems.some((problem) => problem.includes("missing licence"))).toBe(true);
    expect(problems.some((problem) => problem.includes("missing requiredAttribution"))).toBe(true);
  });

  it("CLI exits 0 on the valid tree and 1 on a root with unlicensed content", () => {
    const ok = spawnSync(process.execPath, [scriptPath], { encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("terminology licence gate ok");

    const root = makeRoot();
    writeFixture(root, "bad.json", {
      codeSystemId: "local-fixture",
      entries: [{ code: "LOCAL-ONE", display: "Synthetic fixture term: one" }],
    });
    const bad = spawnSync(process.execPath, [scriptPath, "--root", root], { encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("terminology licence gate failed");

    const validRoot = makeRoot();
    writeFixture(validRoot, "local.json", validLocalFixture());
    const good = spawnSync(process.execPath, [scriptPath, "--root", validRoot], { encoding: "utf8" });
    expect(good.status).toBe(0);
  });

  it("register file is readable and carries required metadata keys", () => {
    const parsed = JSON.parse(readFileSync(path.join(repoRoot, REGISTER_RELATIVE_PATH), "utf8"));
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThanOrEqual(5);
  });
});
