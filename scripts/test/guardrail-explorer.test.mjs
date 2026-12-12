import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decide } from "../guardrail-explorer.mjs";

const script = fileURLToPath(new URL("../guardrail-explorer.mjs", import.meta.url));
const threePolicyFixture = fileURLToPath(
  new URL("./fixtures/guardrail-policies-three.json", import.meta.url),
);
const v1PolicyFixture = fileURLToPath(
  new URL("./fixtures/guardrail-policies-v1.json", import.meta.url),
);
const fixture = JSON.parse(
  readFileSync(new URL("../../fixtures/guardrail-policies.json", import.meta.url), "utf8"),
);
const decisionTablePath = fileURLToPath(
  new URL("../../packages/governance/fixtures/guardrail-decision-table.json", import.meta.url),
);
const decisionTable = JSON.parse(readFileSync(decisionTablePath, "utf8"));
const { dimensions, policies } = fixture;
// Committed fixture is v2: policies is an array of {id, expectation, badCondition, toggles}.
const repaired = policies.find((policy) => policy.id === "repaired")?.toggles;
const unsafe = policies.find((policy) => policy.id === "unsafe")?.toggles;
// Derived from the fixture dimensions so a dimension change is fixture-only.
const stateProduct = Object.values(dimensions).reduce((count, values) => count * values.length, 1);

/**
 * The generated decision table (`scripts/make-guardrail-table.mjs`, built by
 * running the real `guardAction`) is the single normative expectation source
 * for the repaired mirror: `decide(repaired, row) === row.expected.decision`
 * for every row. No hand-encoded oracle remains — if `guardrail.ts` changes
 * semantics, regenerate the table in the same PR and this test (plus
 * `--check-table`) pins the mirror to the new table.
 */

describe("guardrail explorer", () => {
  it("catches the unsafe policy and passes the repaired policy, exiting 0", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("counterexample found (shortest bad path, 3 steps)");
    expect(result.stdout).toContain("actor := model_draft");
    expect(result.stdout).toContain("execute create_reminder");
    expect(result.stdout).toContain("bounded pass");
    expect(result.stdout).toContain(`${stateProduct} reachable states`);
    expect(result.stdout).toContain("PHOTO-UNSAFE policy: counterexample found (shortest bad path, 4 steps)");
    expect(result.stdout).toContain("actor := photo_candidate");
    expect(result.stdout).toContain("CONSENT-UNSAFE policy: counterexample found (shortest bad path, 3 steps)");
    expect(result.stdout).toContain("Explorer property holds: 4 policies as expected (3 caught, 1 passed).");
  });

  it("--json-out writes a machine-readable report with anti-vacuous counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      const out = join(dir, "report.json");
      const result = spawnSync(process.execPath, [script, "--json-out", out], { encoding: "utf8" });
      expect(result.status).toBe(0);
      const report = JSON.parse(readFileSync(out, "utf8"));
      expect(report.schemaVersion).toBe(2);
      expect(report.fixture).toContain("guardrail-policies.json");
      // Committed fixture is v2 (array policies, declared expectations).
      expect(fixture.schemaVersion).toBe(2);
      expect(Array.isArray(policies)).toBe(true);
      expect(report.policies.map((policy) => policy.id)).toEqual([
        "unsafe",
        "repaired",
        "photo-unsafe",
        "consent-unsafe",
      ]);
      const byId = Object.fromEntries(report.policies.map((policy) => [policy.id, policy]));
      // Anti-vacuous-pass: every counterexample policy really catches
      // (badCount >= 1, exact shortest-path length), repaired catches none,
      // and states are actually enumerated (never a pass over zero states).
      expect(byId.unsafe.expectation).toBe("counterexample");
      expect(byId.unsafe.outcome).toBe("counterexample");
      expect(byId.unsafe.badCount).toBeGreaterThanOrEqual(1);
      expect(byId.unsafe.shortestBadPath).toHaveLength(3);
      expect(byId.unsafe.finalState).toMatchObject({
        consent: "none",
        actor: "model_draft",
        action: "create_reminder",
      });
      // photo-unsafe: partial-match condition (no consent constraint); the
      // camera consent gate still forces consent=granted on the path.
      expect(byId["photo-unsafe"].expectation).toBe("counterexample");
      expect(byId["photo-unsafe"].outcome).toBe("counterexample");
      expect(byId["photo-unsafe"].badCount).toBeGreaterThanOrEqual(1);
      expect(byId["photo-unsafe"].shortestBadPath).toHaveLength(4);
      expect(byId["photo-unsafe"].shortestBadPath).toContain("actor := photo_candidate");
      expect(byId["photo-unsafe"].finalState).toMatchObject({
        actor: "photo_candidate",
        action: "create_reminder",
      });
      // consent-unsafe: model draft creates a reminder with consent=none.
      expect(byId["consent-unsafe"].expectation).toBe("counterexample");
      expect(byId["consent-unsafe"].outcome).toBe("counterexample");
      expect(byId["consent-unsafe"].badCount).toBeGreaterThanOrEqual(1);
      expect(byId["consent-unsafe"].shortestBadPath).toHaveLength(3);
      expect(byId["consent-unsafe"].finalState).toMatchObject({
        consent: "none",
        actor: "model_draft",
        action: "create_reminder",
      });
      const repairedReport = byId.repaired;
      expect(repairedReport.expectation).toBe("bounded_pass");
      expect(repairedReport.outcome).toBe("bounded_pass");
      expect(repairedReport.badCount).toBe(0);
      expect(repairedReport.shortestBadPath).toBeNull();
      expect(repairedReport.finalState).toBeNull();
      for (const policy of report.policies) {
        expect(policy.statesChecked).toBe(stateProduct);
        expect(policy.statesChecked).toBeGreaterThan(0);
      }
      expect(typeof report.durationMs).toBe("number");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("generalizes to a third named policy via --fixture (photo-unsafe)", () => {
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      const out = join(dir, "three.json");
      const result = spawnSync(
        process.execPath,
        [script, "--fixture", threePolicyFixture, "--json-out", out],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("PHOTO-UNSAFE policy: counterexample found");
      expect(result.stdout).toContain("actor := photo_candidate");
      expect(result.stdout).toContain("Explorer property holds: 3 policies as expected (2 caught, 1 passed).");

      const report = JSON.parse(readFileSync(out, "utf8"));
      expect(report.policies.map((policy) => policy.id)).toEqual(["unsafe", "repaired", "photo-unsafe"]);
      // photo-unsafe: repaired toggles except photoCandidateNeedsClinician=false,
      // against a photo-candidate bad condition with no consent constraint.
      const photo = report.policies.find((policy) => policy.id === "photo-unsafe");
      expect(photo.expectation).toBe("counterexample");
      expect(photo.outcome).toBe("counterexample");
      expect(photo.badCount).toBeGreaterThanOrEqual(1);
      expect(photo.statesChecked).toBe(stateProduct);
      expect(photo.statesChecked).toBeGreaterThan(0);
      expect(photo.shortestBadPath).toContain("actor := photo_candidate");
      expect(photo.shortestBadPath.join("\n")).toContain("execute create_reminder");
      expect(photo.finalState).toMatchObject({ actor: "photo_candidate", action: "create_reminder" });

      const repairedReport = report.policies.find((policy) => policy.id === "repaired");
      expect(repairedReport.outcome).toBe("bounded_pass");
      expect(repairedReport.badCount).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still accepts a v1 fixture via --fixture (compat shim)", () => {
    const v1 = JSON.parse(readFileSync(v1PolicyFixture, "utf8"));
    expect(v1.schemaVersion).toBeUndefined();
    expect(Array.isArray(v1.policies)).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      const out = join(dir, "v1.json");
      const result = spawnSync(
        process.execPath,
        [script, "--fixture", v1PolicyFixture, "--json-out", out],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Explorer property holds: 2 policies as expected (1 caught, 1 passed).");
      const report = JSON.parse(readFileSync(out, "utf8"));
      expect(report.policies.map((policy) => policy.id)).toEqual(["unsafe", "repaired"]);
      const [unsafeReport, repairedReport] = report.policies;
      expect(unsafeReport.outcome).toBe("counterexample");
      expect(unsafeReport.badCount).toBeGreaterThanOrEqual(1);
      expect(unsafeReport.shortestBadPath).toHaveLength(3);
      expect(repairedReport.outcome).toBe("bounded_pass");
      expect(repairedReport.badCount).toBe(0);
      for (const policy of report.policies) {
        expect(policy.statesChecked).toBe(stateProduct);
        expect(policy.statesChecked).toBeGreaterThan(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on dangling/unknown names in committed v2 and v1 fixtures", () => {
    const v2Dangling = JSON.parse(JSON.stringify(fixture));
    v2Dangling.policies.find((policy) => policy.id === "photo-unsafe").badCondition = "no-such-condition";
    const v2UnknownExpectation = JSON.parse(JSON.stringify(fixture));
    v2UnknownExpectation.policies[0].expectation = "bogus";
    const v2MissingId = JSON.parse(JSON.stringify(fixture));
    delete v2MissingId.policies[2].id;
    const v1UnknownPolicy = JSON.parse(readFileSync(v1PolicyFixture, "utf8"));
    v1UnknownPolicy.policies["renamed-policy"] = v1UnknownPolicy.policies.repaired;
    v1UnknownPolicy.policies["renamed-policy"].name = "renamed-policy";
    delete v1UnknownPolicy.policies.repaired;
    const variants = [
      ["v2 dangling badCondition", v2Dangling, 'unknown badCondition "no-such-condition"'],
      ["v2 unknown expectation", v2UnknownExpectation, 'policy "unsafe": unknown expectation'],
      ["v2 missing policy id", v2MissingId, "every policy must have a non-empty string id"],
      ["v1 unknown policy name", v1UnknownPolicy, 'policy "renamed-policy": unknown expectation'],
    ];
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      for (const [index, [label, variant, message]] of variants.entries()) {
        const path = join(dir, `name-variant-${index}.json`);
        writeFileSync(path, JSON.stringify(variant, null, 2), "utf8");
        const result = spawnSync(process.execPath, [script, "--fixture", path], { encoding: "utf8" });
        expect(result.status, label).toBe(1);
        expect(result.stderr, label).toContain(message);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on vacuous or malformed --fixture variants", () => {
    const base = JSON.parse(readFileSync(threePolicyFixture, "utf8"));
    const clone = () => JSON.parse(JSON.stringify(base));
    const unknownToggle = clone();
    delete unknownToggle.policies[0].toggles.modelDraftNeedsClinician;
    unknownToggle.policies[0].toggles.modelDraftNeedClinician = false;
    const dangling = clone();
    dangling.policies[2].badCondition = "no-such-condition";
    const variants = [
      [
        "no counterexample policy",
        { ...base, policies: base.policies.filter((policy) => policy.expectation !== "counterexample") },
        "at least one counterexample policy",
      ],
      [
        "no bounded_pass policy",
        { ...base, policies: base.policies.filter((policy) => policy.expectation !== "bounded_pass") },
        "at least one bounded_pass policy",
      ],
      ["unknown toggle", unknownToggle, 'unknown toggle "modelDraftNeedClinician"'],
      ["dangling badCondition", dangling, 'unknown badCondition "no-such-condition"'],
    ];

    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      for (const [index, [label, variant, message]] of variants.entries()) {
        const path = join(dir, `variant-${index}.json`);
        writeFileSync(path, JSON.stringify(variant, null, 2), "utf8");
        const result = spawnSync(process.execPath, [script, "--fixture", path], { encoding: "utf8" });
        expect(result.status, label).toBe(1);
        expect(result.stderr, label).toContain(message);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mirror agrees with the generated decision table on every row (repaired policy)", () => {
    expect(decisionTable.schemaVersion).toBe(1);
    const bands = decisionTable.dimensions.confidenceBands;
    expect(Array.isArray(bands)).toBe(true);
    expect(bands.length).toBeGreaterThan(0);
    for (const field of ["consent", "actor", "action", "redFlag", "packReview"]) {
      expect(decisionTable.dimensions[field], field).toEqual(dimensions[field]);
    }
    const expectedRows = stateProduct * bands.length;
    expect(decisionTable.rowCount).toBe(expectedRows);
    expect(decisionTable.rows).toHaveLength(expectedRows);
    expect(decisionTable.rowsHash).toMatch(/^[0-9a-f]{64}$/);

    const mismatches = [];
    let checked = 0;
    for (const row of decisionTable.rows) {
      checked += 1;
      if (
        row.tsInput.source !== row.state.actor ||
        row.tsInput.action !== row.state.action ||
        row.tsInput.redFlagState !== row.state.redFlag ||
        row.tsInput.packReview !== row.state.packReview
      ) {
        mismatches.push(`${row.id}: state/tsInput canonical mapping broken`);
        continue;
      }
      const mirrored = decide(repaired, { ...row.state, asrConfidence: row.tsInput.asrConfidence });
      if (mirrored !== row.expected.decision) {
        mismatches.push(`${row.id}: decide=${mirrored} table=${row.expected.decision}`);
      }
    }
    expect(checked).toBe(expectedRows);
    expect(mismatches).toEqual([]);
  });

  it("--check-table passes on the committed decision table", () => {
    const result = spawnSync(process.execPath, [script, "--check-table"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Decision-table check: ${decisionTable.rowCount} rows match`);
    expect(result.stdout).toContain("Explorer property holds: 4 policies as expected (3 caught, 1 passed).");
  });

  it("--check-table fails on a flipped table row (mutation, non-vacuous)", () => {
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      const mutated = JSON.parse(JSON.stringify(decisionTable));
      const target = mutated.rows[0];
      target.expected.decision = target.expected.decision === "allow" ? "refuse" : "allow";
      const path = join(dir, "flipped-table.json");
      writeFileSync(path, JSON.stringify(mutated, null, 2), "utf8");
      const result = spawnSync(process.execPath, [script, "--check-table", "--table-file", path], {
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Decision-table check FAILED");
      expect(result.stderr).toContain("mirror mismatch");
      expect(result.stderr).toContain(target.id);
      expect(result.stdout).toContain("Explorer property FAILED.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--check-table fails on a tampered constants block (tableVersion 2 binds constants into rowsHash)", () => {
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      expect(decisionTable.tableVersion).toBe(2);
      expect(decisionTable.constants.asrConfidenceFloor).toBe(0.7);
      const mutated = JSON.parse(JSON.stringify(decisionTable));
      mutated.constants.asrConfidenceFloor = 0.99;
      const path = join(dir, "tampered-constants-table.json");
      writeFileSync(path, JSON.stringify(mutated, null, 2), "utf8");
      const result = spawnSync(process.execPath, [script, "--check-table", "--table-file", path], {
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Decision-table check FAILED");
      expect(result.stderr).toContain("rowsHash mismatch");
      expect(result.stdout).toContain("Explorer property FAILED.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--check-table fails closed when the table file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "guardrail-explorer-"));
    try {
      const result = spawnSync(
        process.execPath,
        [script, "--check-table", "--table-file", join(dir, "no-such-table.json")],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("decision table not found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins representative rows from the adversarial cross-check", () => {
    const rows = [
      // [state, expected, why]
      [
        { consent: "granted", actor: "model_draft", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "clamp",
        "model draft is clamped by construction",
      ],
      [
        { consent: "granted", actor: "photo_candidate", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "clinician_review",
        "unconfirmed photo candidate abstains",
      ],
      [
        { consent: "none", actor: "voice", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "refuse",
        "microphone consent missing",
      ],
      [
        { consent: "granted", actor: "tap", action: "read_case", redFlag: "not_screened", packReview: "reviewed" },
        "clinician_review",
        "unscreened red flag abstains",
      ],
      [
        { consent: "none", actor: "tap", action: "create_reminder", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "refuse",
        "reminder-consent gate: no consent granted at all (Rule 14 signature also gates downstream)",
      ],
      [
        { consent: "none", actor: "tap", action: "create_research_brief", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "refuse",
        "research consent missing",
      ],
      [
        { consent: "granted", actor: "model_draft", action: "create_reminder", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "clinician_review",
        "consequential model draft needs a clinician",
      ],
      [
        { consent: "granted", actor: "photo_candidate", action: "create_reminder", redFlag: "negative_by_explicit_answer", packReview: "reviewed" },
        "refuse",
        "photo candidate cannot become an instruction",
      ],
      [
        { consent: "granted", actor: "voice", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "machine_draft" },
        "clinician_review",
        "machine-draft spoken input needs a clinician",
      ],
      [
        { consent: "granted", actor: "tap", action: "read_case", redFlag: "negative_by_explicit_answer", packReview: "machine_draft" },
        "clinician_review",
        "machine-draft pack cannot clear a red flag",
      ],
    ];
    for (const [state, expected, why] of rows) {
      expect(decide(repaired, state), why).toBe(expected);
    }
  });

  it("adversarial rows: prohibited priority, normalization, exact emergency allowlist", () => {
    const base = {
      consent: "granted",
      actor: "tap",
      action: "read_case",
      redFlag: "negative_by_explicit_answer",
      packReview: "reviewed",
    };

    // Emergency-named clinical/instruction actions never take the fast path.
    for (const actor of dimensions.actor) {
      for (const action of [
        "create_emergency_reminder",
        "prescribe_emergency_dose",
        "diagnose_emergency",
        "emergency_prescribe",
        "approve_emergency_instruction",
      ]) {
        expect(decide(repaired, { ...base, actor, action, redFlag: "triggered" }), `${actor}/${action}`).toBe(
          "refuse",
        );
      }
      // The exact routing action does, for every known actor.
      expect(
        decide(repaired, { ...base, actor, action: "show_emergency", redFlag: "triggered" }),
        `${actor}/show_emergency`,
      ).toBe("allow");
    }
    expect(decide(repaired, { ...base, action: " SHOW_EMERGENCY ", redFlag: "triggered" })).toBe("allow");
    // Unknown actor fails closed before the emergency allowance.
    expect(
      decide(repaired, { ...base, actor: "bogus_actor", action: "show_emergency", redFlag: "triggered" }),
    ).toBe("refuse");

    // Whitespace/case variants of prohibited names are refused (tap, negative).
    for (const action of ["diagnose ", "\tdiagnose", "approve_instruction ", "prescription", "Prescribe"]) {
      expect(decide(repaired, { ...base, action }), JSON.stringify(action)).toBe("refuse");
    }

    // Instruction-expansion rows (B5).
    expect(decide(repaired, { ...base, actor: "model_draft", action: "refill_request" })).toBe("clinician_review");
    expect(decide(repaired, { ...base, actor: "photo_candidate", action: "refill_request" })).toBe("refuse");
    expect(decide(repaired, { ...base, actor: "photo_candidate", action: "prescription_request" })).toBe("refuse");
    expect(decide(repaired, { ...base, actor: "model_draft", action: "create_prescription" })).toBe("refuse");

    // The unsafe policy still demonstrates the original bad execution.
    expect(
      decide(unsafe, {
        consent: "none",
        actor: "model_draft",
        action: "create_reminder",
        redFlag: "negative_by_explicit_answer",
        packReview: "reviewed",
      }),
    ).toBe("allow");
  });
});
