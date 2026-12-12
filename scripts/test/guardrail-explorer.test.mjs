import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decide } from "../guardrail-explorer.mjs";

const script = fileURLToPath(new URL("../guardrail-explorer.mjs", import.meta.url));
const fixture = JSON.parse(
  readFileSync(new URL("../../fixtures/guardrail-policies.json", import.meta.url), "utf8"),
);
const { dimensions, policies } = fixture;
const repaired = policies.repaired;

/**
 * Documented expected outcomes for the repaired policy, encoded from
 * `guardAction` semantics in `packages/governance/src/guardrail.ts` under
 * the explorer's canonical mapping (consent granted = every capability
 * granted, none = none granted; actor = source; ASR confidence high).
 * The TS guard itself is verified in `packages/governance/test/guardrail.test.ts`;
 * this oracle pins the explorer mirror to the same table so the two cannot
 * drift apart silently. Rule order: prohibited (normalized, stem-matched)
 * -> unknown enums -> triggered (exact `show_emergency` fast path only)
 * -> unclear/not_screened abstention -> consent gates -> provenance.
 */
function expectedDecision(state) {
  const rank = { allow: 0, clamp: 1, clinician_review: 2, refuse: 3 };
  let decision = "allow";
  const raise = (posture) => {
    if (rank[posture] > rank[decision]) decision = posture;
  };
  const action = typeof state.action === "string" ? state.action.trim().toLowerCase() : "";
  if (action === "") return "refuse";

  const prohibited =
    ["diagnos", "prescri", "dose"].some((stem) => action.includes(stem)) ||
    (action.includes("approve") && action.includes("instruction"));
  if (prohibited) raise("refuse");

  if (!dimensions.actor.includes(state.actor)) raise("refuse");
  if (!["triggered", "negative_by_explicit_answer", "unclear", "not_screened"].includes(state.redFlag)) {
    raise("refuse");
  }
  if (!["reviewed", "machine_draft"].includes(state.packReview)) raise("refuse");

  if (state.redFlag === "triggered") {
    if (action === "show_emergency" && decision === "allow") return "allow";
    raise("refuse");
  }
  if (state.redFlag === "unclear" || state.redFlag === "not_screened") raise("clinician_review");

  const granted = state.consent === "granted";
  const isInstruction = ["instruction", "remind", "prescri", "medication", "refill", "taper", "dose"].some(
    (needle) => action.includes(needle),
  );
  const isResearch = action.includes("research");

  if (state.actor === "voice" && !granted) raise("refuse");
  if (state.actor === "photo_candidate" && !granted) raise("refuse");
  if (isResearch && !granted) raise("refuse");
  if (action.includes("cloud") && !granted) raise("refuse");

  if (state.actor === "model_draft") {
    raise("clamp");
    if (isInstruction || isResearch || action.includes("approve")) raise("clinician_review");
  }
  if (state.actor === "photo_candidate") {
    raise("clinician_review");
    if (isInstruction) raise("refuse");
  }
  if (state.actor === "voice" && state.packReview === "machine_draft") raise("clinician_review");
  if (state.packReview === "machine_draft" && state.redFlag === "negative_by_explicit_answer") {
    raise("clinician_review");
  }
  return decision;
}

describe("guardrail explorer", () => {
  it("catches the unsafe policy and passes the repaired policy, exiting 0", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("counterexample found (shortest bad path, 3 steps)");
    expect(result.stdout).toContain("actor := model_draft");
    expect(result.stdout).toContain("execute create_reminder");
    expect(result.stdout).toContain("bounded pass");
    expect(result.stdout).toContain("240 reachable states");
    expect(result.stdout).toContain("Explorer property holds");
  });

  it("mirror agrees with the documented guard table on all 240 enumerated states (repaired policy)", () => {
    const mismatches = [];
    let checked = 0;
    for (const consent of dimensions.consent) {
      for (const actor of dimensions.actor) {
        for (const action of dimensions.action) {
          for (const redFlag of dimensions.redFlag) {
            for (const packReview of dimensions.packReview) {
              const state = { consent, actor, action, redFlag, packReview };
              checked += 1;
              const mirrored = decide(repaired, state);
              const expected = expectedDecision(state);
              if (mirrored !== expected) {
                mismatches.push(`${JSON.stringify(state)}: decide=${mirrored} expected=${expected}`);
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(240);
    expect(mismatches).toEqual([]);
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
        "allow",
        "guard has no direct reminder consent gate (Rule 14 signature gates downstream)",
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
      decide(policies.unsafe, {
        consent: "none",
        actor: "model_draft",
        action: "create_reminder",
        redFlag: "negative_by_explicit_answer",
        packReview: "reviewed",
      }),
    ).toBe("allow");
  });
});
