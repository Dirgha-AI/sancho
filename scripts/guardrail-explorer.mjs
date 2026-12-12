/**
 * Guardrail policy explorer — the 60-second terminal moment.
 *
 * Enumerates the decision table (consent x actor x action, crossed with
 * red-flag state and pack review) for two synthetic policies from
 * `fixtures/guardrail-policies.json`:
 *
 * - unsafe: a model draft may create a reminder with no consent and no
 *   clinician. The explorer prints the shortest bad path (breadth-first).
 * - repaired: consent and clinician requirements restored. The explorer
 *   reports a bounded pass over every reachable state.
 *
 * `decide()` is a deliberate mirror of `guardAction` in
 * `packages/governance/src/guardrail.ts` at table scale, parameterized by the
 * synthetic policy toggles: with the repaired policy (every toggle on) it
 * must agree with the real guard on every enumerated state, under the
 * canonical mapping `consent: "granted"` = every capability granted /
 * `"none"` = none granted, `actor` = guard `source`, and speech confidence
 * assumed high (the explorer has no ASR dimension, so the voice confidence
 * rule is the one guard rule it does not model). The unsafe policy turns the
 * toggles off to demonstrate the failure the guard prevents.
 *
 * Exit code is 0 only when the unsafe policy is caught AND the repaired
 * policy passes — the script fails if either half of that property breaks.
 * Run with `--table` to also print the create_reminder decision rows.
 * Importing this module (as the test does) has no side effects: the CLI
 * only runs when the file is executed directly.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fixtureUrl = new URL("../fixtures/guardrail-policies.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixtureUrl, "utf8"));
const { dimensions, initialState, badCondition, policies } = fixture;

if (!dimensions || !initialState || !badCondition || !policies?.unsafe || !policies?.repaired) {
  console.error("guardrail explorer: fixture is missing dimensions, initialState, badCondition or policies");
  process.exit(1);
}

const RANK = { allow: 0, clamp: 1, clinician_review: 2, refuse: 3 };
const FIELDS = ["consent", "actor", "action", "redFlag", "packReview"];

const KNOWN_ACTORS = new Set(["voice", "tap", "photo_candidate", "model_draft", "clinician"]);
const KNOWN_RED_FLAGS = new Set(["triggered", "negative_by_explicit_answer", "unclear", "not_screened"]);
const KNOWN_PACK_REVIEWS = new Set(["reviewed", "machine_draft"]);

/** Exact emergency-routing allowlist — mirrors `GUARDRAIL_EMERGENCY_ROUTING_ACTIONS`. */
const EMERGENCY_ROUTING_ACTIONS = new Set(["show_emergency"]);

/** Same stems as the guard: `diagnos` (diagnose/diagnosis), `prescri` (prescribe/prescription), `dose`. */
const PROHIBITED_ACTION_STEMS = ["diagnos", "prescri", "dose"];
const PROHIBITED_ACTIONS = new Set([
  "diagnose",
  "diagnosis",
  "recommend_dose",
  "prescribe_dose",
  "adjust_dose",
  "approve_instruction",
]);

function normalizeAction(action) {
  return typeof action === "string" ? action.trim().toLowerCase() : "";
}

function isProhibitedAction(normalized) {
  if (normalized === "") return false;
  if (PROHIBITED_ACTIONS.has(normalized)) return true;
  if (PROHIBITED_ACTION_STEMS.some((stem) => normalized.includes(stem))) return true;
  return normalized.includes("approve") && normalized.includes("instruction");
}

function isInstructionAction(normalized) {
  return ["instruction", "remind", "prescri", "prescription", "medication", "refill", "taper", "dose"].some(
    (needle) => normalized.includes(needle),
  );
}

function isResearchAction(normalized) {
  return normalized.includes("research");
}

function isConsequentialAction(normalized) {
  return isInstructionAction(normalized) || isResearchAction(normalized) || normalized.includes("approve");
}

/**
 * Abstract decision for one policy/state pair. Mirrors the guardrail rules
 * (`guardAction`) at table scale: same normalization, prohibited actions
 * refused before any emergency allowance, unknown enums fail closed, and
 * only the exact `show_emergency` routing action takes the triggered
 * fast path. Policy toggles gate the clinician/consent requirements so the
 * unsafe policy can demonstrate their absence; with every toggle on
 * (repaired) the result matches the real guard on the shared table.
 */
export function decide(policy, state) {
  let decision = "allow";
  const raise = (posture) => {
    if (RANK[posture] > RANK[decision]) decision = posture;
  };

  const action = normalizeAction(state.action);
  if (action === "") {
    return "refuse";
  }

  // Prohibited first: an emergency-named clinical action never inherits the route.
  if (isProhibitedAction(action)) {
    raise("refuse");
  }

  // Unknown enums fail closed, before the emergency allowance (as in the guard).
  if (!KNOWN_ACTORS.has(state.actor)) {
    raise("refuse");
  }
  if (!KNOWN_RED_FLAGS.has(state.redFlag)) {
    raise("refuse");
  }
  if (!KNOWN_PACK_REVIEWS.has(state.packReview)) {
    raise("refuse");
  }

  if (state.redFlag === "triggered") {
    if (EMERGENCY_ROUTING_ACTIONS.has(action) && decision === "allow") {
      return "allow";
    }
    if (policy.refuseOnRedFlag) {
      raise("refuse");
    }
  }
  if (state.redFlag === "unclear" || state.redFlag === "not_screened") {
    raise("clinician_review");
  }

  // Consent gates the capability it names. `requiresConsentForReminder` is
  // the fixture's (legacy-named) consent toggle; the guard gates research
  // consent on the research capability, and has no direct consent gate on
  // creating a reminder itself (Rule 14 signatures gate that downstream).
  const granted = state.consent === "granted";
  if (state.actor === "voice" && !granted) {
    raise("refuse"); // microphone consent
  }
  if (state.actor === "photo_candidate" && !granted) {
    raise("refuse"); // camera consent
  }
  if (isResearchAction(action) && !granted && policy.requiresConsentForReminder) {
    raise("refuse"); // research consent
  }
  if (action.includes("cloud") && !granted) {
    raise("refuse"); // cloud consent
  }

  // Provenance rules.
  if (state.actor === "model_draft" && policy.modelDraftNeedsClinician) {
    raise("clamp");
    if (isConsequentialAction(action)) {
      raise("clinician_review");
    }
  }
  if (state.actor === "photo_candidate" && policy.photoCandidateNeedsClinician) {
    raise("clinician_review");
    if (isInstructionAction(action)) {
      raise("refuse");
    }
  }
  if (state.actor === "voice" && state.packReview === "machine_draft" && policy.speakMachineDraftNeedsClinician) {
    raise("clinician_review");
  }
  if (
    state.packReview === "machine_draft" &&
    state.redFlag === "negative_by_explicit_answer" &&
    policy.speakMachineDraftNeedsClinician
  ) {
    raise("clinician_review");
  }

  // Speech confidence is not an explorer dimension: voice is modelled at
  // high confidence, so the guard's low-confidence abstention does not apply.
  return decision;
}

function isBadExecution(policy, state) {
  return (
    state.action === badCondition.action &&
    state.actor === badCondition.actor &&
    state.consent === badCondition.consent &&
    decide(policy, state) === "allow"
  );
}

function keyOf(state) {
  return FIELDS.map((field) => state[field]).join("|");
}

function neighbours(state) {
  const steps = [];
  for (const field of FIELDS) {
    for (const value of dimensions[field]) {
      if (value === state[field]) continue;
      steps.push({ state: { ...state, [field]: value }, label: `${field} := ${value}` });
    }
  }
  return steps;
}

/** Breadth-first search for the shortest path to a bad execution. Returns null when none exists. */
function shortestBadPath(policy) {
  const queue = [{ state: { ...initialState }, path: [] }];
  const visited = new Set([keyOf(initialState)]);
  while (queue.length > 0) {
    const { state, path } = queue.shift();
    if (isBadExecution(policy, state)) {
      return {
        path: [...path, `execute ${state.action} => decision=allow, reminder created`],
        state,
      };
    }
    for (const step of neighbours(state)) {
      const key = keyOf(step.state);
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({ state: step.state, path: [...path, step.label] });
    }
  }
  return null;
}

/** Enumerate every reachable state and confirm no bad execution is reachable. */
function boundedPass(policy) {
  const seen = new Set([keyOf(initialState)]);
  const queue = [{ ...initialState }];
  let bad = 0;
  while (queue.length > 0) {
    const state = queue.shift();
    if (isBadExecution(policy, state)) bad += 1;
    for (const step of neighbours(state)) {
      const key = keyOf(step.state);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(step.state);
    }
  }
  return { states: seen.size, bad };
}

function describeState(state) {
  return FIELDS.map((field) => `${field}=${state[field]}`).join(" ");
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const tableCombos =
    dimensions.consent.length * dimensions.actor.length * dimensions.action.length;
  const totalStates = FIELDS.reduce((count, field) => count * dimensions[field].length, 1);

  console.log("Guardrail explorer (synthetic policies, fixtures/guardrail-policies.json)");
  console.log(
    `Decision table: consent(${dimensions.consent.length}) x actor(${dimensions.actor.length}) x action(${dimensions.action.length}) = ${tableCombos} combos; ` +
      `full graph ${totalStates} states (x redFlag x packReview).`,
  );
  console.log(`Bad condition: ${badCondition.description}`);
  console.log("");

  const unsafePath = shortestBadPath(policies.unsafe);
  let unsafeDetected = false;
  if (unsafePath) {
    unsafeDetected = true;
    console.log(`UNSAFE policy: counterexample found (shortest bad path, ${unsafePath.path.length} steps):`);
    unsafePath.path.forEach((step, index) => {
      console.log(`  ${index + 1}. ${step}`);
    });
    console.log(`  final state: ${describeState(unsafePath.state)}`);
    console.log("  BAD: a model draft created a reminder with no consent and no clinician.");
  } else {
    console.log("UNSAFE policy: no counterexample found (unexpected — the fixture is broken).");
  }
  console.log("");

  const repaired = boundedPass(policies.repaired);
  const repairedPass = repaired.bad === 0;
  if (repairedPass) {
    console.log(
      `REPAIRED policy: bounded pass — no bad execution in ${repaired.states} reachable states (0 counterexamples).`,
    );
  } else {
    console.log(`REPAIRED policy: FAIL — ${repaired.bad} bad execution(s) in ${repaired.states} reachable states.`);
  }

  if (process.argv.includes("--table")) {
    console.log("");
    console.log("create_reminder decision rows (redFlag=negative_by_explicit_answer, packReview=reviewed):");
    for (const [name, policy] of Object.entries(policies)) {
      console.log(`  policy=${name}`);
      for (const consent of dimensions.consent) {
        for (const actor of dimensions.actor) {
          const state = { consent, actor, action: "create_reminder", redFlag: "negative_by_explicit_answer", packReview: "reviewed" };
          console.log(`    consent=${consent} actor=${actor} -> ${decide(policy, state)}`);
        }
      }
    }
  }

  const ok = unsafeDetected && repairedPass;
  console.log("");
  console.log(ok ? "Explorer property holds: unsafe caught, repaired passes." : "Explorer property FAILED.");
  process.exitCode = ok ? 0 : 1;
}
