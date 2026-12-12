/**
 * Guardrail policy explorer — the 60-second terminal moment.
 *
 * Enumerates the decision table (consent x actor x action, crossed with
 * red-flag state and pack review) for N synthetic policies declared in a
 * fixture (default `fixtures/guardrail-policies.json`, override with
 * `--fixture <path>`). Each policy declares an expectation
 * (`counterexample` | `bounded_pass`) and a bad condition: a name resolved
 * against the fixture's `badConditions` map, an inline object, or the
 * fixture's global `badCondition` default. Counterexample policies print
 * the shortest bad path (breadth-first); bounded-pass policies report no
 * bad execution over every reachable state.
 *
 * The committed fixture is v2: an array of named policies with
 * `expectation` / `badCondition` / `toggles` plus a `badConditions` map.
 * A compat shim still normalizes v1 fixtures passed via `--fixture`
 * (object-form policies, flat toggles, one global badCondition):
 * `unsafe` := counterexample, `repaired` := bounded_pass.
 *
 * `decide()` is a deliberate mirror of `guardAction` in
 * `packages/governance/src/guardrail.ts` at table scale, parameterized by the
 * synthetic policy toggles: with every toggle on (the repaired policy) it
 * must agree with the real guard on every enumerated state, under the
 * canonical mapping `consent: "granted"` = every capability granted /
 * `"none"` = none granted, `actor` = guard `source`, and speech confidence
 * assumed high for the explorer's own BFS enumeration (which has no ASR
 * dimension); when a decision-table row supplies `state.asrConfidence`,
 * the guard's voice confidence rule applies exactly. Unsafe policies turn
 * toggles off to demonstrate the failures the guard prevents.
 *
 * Exit code is 0 only when every policy outcome matches its declared
 * expectation AND the fixture declares at least one counterexample and one
 * bounded_pass policy (anti-vacuous-pass guard). Malformed fixtures
 * (unknown expectation/toggle, duplicate id, dangling badCondition) fail
 * closed at load time. `--json-out <path>` writes the machine-readable
 * report; `--table` also prints the create_reminder decision rows.
 * `--check-table [--table-file <path>]` compares `decide()` (repaired
 * toggles) against every row of the generated decision table
 * (`packages/governance/fixtures/guardrail-decision-table.json`, built by
 * `scripts/make-guardrail-table.mjs` from the real `guardAction`): any
 * mismatch, missing/extra row, hash drift or missing table file exits 1
 * with the first 20 problems printed. The check also runs by default when
 * the committed table file exists. For tableVersion-2 tables the `rowsHash`
 * binds the `constants` block (`sha256(constantsHash + "\\n" + row hashes)`,
 * the generator's formula), so a tampered constant fails the check; legacy
 * constants-less tables keep the plain row-hash formula.
 * Importing this module (as the test does) has no side effects: the CLI
 * only runs when the file is executed directly.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_FIXTURE_LABEL = "fixtures/guardrail-policies.json";
const DEFAULT_TABLE_LABEL = "packages/governance/fixtures/guardrail-decision-table.json";
const DEFAULT_TABLE_PATH = fileURLToPath(
  new URL("../packages/governance/fixtures/guardrail-decision-table.json", import.meta.url),
);
const TOGGLE_KEYS = [
  "refuseOnRedFlag",
  "requiresConsentForReminder",
  "modelDraftNeedsClinician",
  "photoCandidateNeedsClinician",
  "speakMachineDraftNeedsClinician",
];
const EXPECTATIONS = new Set(["counterexample", "bounded_pass"]);
const V1_EXPECTATIONS = { unsafe: "counterexample", repaired: "bounded_pass" };
const POLICY_META_KEYS = new Set(["id", "name", "expectation", "badCondition", "toggles"]);
const FIELDS = ["consent", "actor", "action", "redFlag", "packReview"];

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCondition(condition, label) {
  if (!isPlainObject(condition)) fail(`${label}: badCondition must be an object`);
  for (const key of Object.keys(condition)) {
    if (key !== "description" && !FIELDS.includes(key)) {
      fail(`${label}: unknown badCondition field "${key}"`);
    }
    if (typeof condition[key] !== "string") fail(`${label}: badCondition.${key} must be a string`);
  }
  if (!FIELDS.some((field) => field in condition)) {
    fail(`${label}: badCondition must constrain at least one of ${FIELDS.join(", ")}`);
  }
  return { ...condition };
}

function extractToggles(entry) {
  const { id, flatSource } = entry;
  let source;
  if (entry.togglesSource !== undefined) {
    if (!isPlainObject(entry.togglesSource)) fail(`policy "${id}": toggles must be an object`);
    source = entry.togglesSource;
    for (const key of Object.keys(flatSource)) {
      if (POLICY_META_KEYS.has(key)) continue;
      if (TOGGLE_KEYS.includes(key)) fail(`policy "${id}": toggle "${key}" given both flat and under toggles`);
      fail(`policy "${id}": unknown toggle "${key}"`);
    }
  } else {
    source = {};
    for (const key of Object.keys(flatSource)) {
      if (POLICY_META_KEYS.has(key)) continue;
      if (!TOGGLE_KEYS.includes(key)) fail(`policy "${id}": unknown toggle "${key}"`);
      source[key] = flatSource[key];
    }
  }
  const toggles = {};
  for (const key of Object.keys(source)) {
    if (!TOGGLE_KEYS.includes(key)) fail(`policy "${id}": unknown toggle "${key}"`);
    if (typeof source[key] !== "boolean") fail(`policy "${id}": toggle "${key}" must be a boolean`);
  }
  for (const key of TOGGLE_KEYS) toggles[key] = source[key] === true;
  return toggles;
}

function normalizePolicies(fixture) {
  if (fixture.badConditions !== undefined && !isPlainObject(fixture.badConditions)) {
    fail("fixture badConditions must be an object mapping names to conditions");
  }
  const named = new Map();
  for (const [name, condition] of Object.entries(fixture.badConditions ?? {})) {
    named.set(name, normalizeCondition(condition, `badConditions.${name}`));
  }
  const globalCondition =
    fixture.badCondition === undefined
      ? null
      : normalizeCondition(fixture.badCondition, "badCondition");

  let entries;
  if (Array.isArray(fixture.policies)) {
    entries = fixture.policies.map((policy, index) => {
      if (!isPlainObject(policy)) fail(`policies[${index}]: policy must be an object`);
      return { id: policy.id, expectation: policy.expectation, badCondition: policy.badCondition, togglesSource: policy.toggles, flatSource: policy };
    });
  } else if (isPlainObject(fixture.policies)) {
    entries = Object.entries(fixture.policies).map(([id, policy]) => {
      if (!isPlainObject(policy)) fail(`policy "${id}": policy must be an object`);
      if (policy.id !== undefined && policy.id !== id) fail(`policy "${id}": id "${policy.id}" does not match its key`);
      return { id, expectation: policy.expectation, badCondition: policy.badCondition, togglesSource: policy.toggles, flatSource: policy };
    });
  } else {
    fail("fixture is missing policies (array or object required)");
  }
  if (entries.length === 0) fail("fixture policies must not be empty");

  const seen = new Set();
  const policies = entries.map((entry) => {
    const { id } = entry;
    if (typeof id !== "string" || id === "") fail("every policy must have a non-empty string id");
    if (seen.has(id)) fail(`duplicate policy id "${id}"`);
    seen.add(id);

    const expectation = entry.expectation ?? V1_EXPECTATIONS[id];
    if (!EXPECTATIONS.has(expectation)) {
      fail(`policy "${id}": unknown expectation ${JSON.stringify(entry.expectation)} (expected counterexample or bounded_pass)`);
    }

    let badCondition;
    let badConditionName;
    if (entry.badCondition === undefined) {
      if (!globalCondition) fail(`policy "${id}": no badCondition and fixture has no global badCondition`);
      badCondition = globalCondition;
      badConditionName = "badCondition";
    } else if (typeof entry.badCondition === "string") {
      if (!named.has(entry.badCondition)) fail(`policy "${id}": unknown badCondition "${entry.badCondition}"`);
      badCondition = named.get(entry.badCondition);
      badConditionName = entry.badCondition;
    } else if (isPlainObject(entry.badCondition)) {
      badCondition = normalizeCondition(entry.badCondition, `policy "${id}" badCondition`);
      badConditionName = `${id} (inline)`;
    } else {
      fail(`policy "${id}": badCondition must be a name or an object`);
    }

    return { id, expectation, badCondition, badConditionName, toggles: extractToggles(entry) };
  });

  if (!policies.some((policy) => policy.expectation === "counterexample")) {
    fail("fixture must declare at least one counterexample policy (anti-vacuous-pass guard)");
  }
  if (!policies.some((policy) => policy.expectation === "bounded_pass")) {
    fail("fixture must declare at least one bounded_pass policy (anti-vacuous-pass guard)");
  }
  return policies;
}

function normalizeFixture(fixture) {
  if (!isPlainObject(fixture)) fail("fixture must be a JSON object");
  const { dimensions, initialState } = fixture;
  if (!isPlainObject(dimensions)) fail("fixture is missing dimensions");
  for (const field of FIELDS) {
    const values = dimensions[field];
    if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== "string")) {
      fail(`fixture dimensions.${field} must be a non-empty array of strings`);
    }
  }
  if (!isPlainObject(initialState)) fail("fixture is missing initialState");
  for (const field of FIELDS) {
    if (typeof initialState[field] !== "string" || !dimensions[field].includes(initialState[field])) {
      fail(`fixture initialState.${field} must be one of dimensions.${field}`);
    }
  }
  return { dimensions, initialState, policies: normalizePolicies(fixture) };
}

function parseArgs(argv) {
  const options = {
    fixturePath: null,
    fixtureLabel: DEFAULT_FIXTURE_LABEL,
    jsonOut: null,
    table: false,
    checkTable: false,
    tableFile: null,
    tableFileLabel: DEFAULT_TABLE_LABEL,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--table") {
      options.table = true;
    } else if (arg === "--check-table") {
      options.checkTable = true;
    } else if (arg === "--table-file" || arg.startsWith("--table-file=")) {
      const value = arg.includes("=") ? arg.slice("--table-file=".length) : argv[++index];
      if (!value || value.startsWith("--")) fail("--table-file requires a path");
      options.tableFile = value;
      options.tableFileLabel = value;
    } else if (arg === "--fixture" || arg.startsWith("--fixture=")) {
      const value = arg.includes("=") ? arg.slice("--fixture=".length) : argv[++index];
      if (!value || value.startsWith("--")) fail("--fixture requires a path");
      options.fixturePath = value;
      options.fixtureLabel = value;
    } else if (arg === "--json-out" || arg.startsWith("--json-out=")) {
      const value = arg.includes("=") ? arg.slice("--json-out=".length) : argv[++index];
      if (!value || value.startsWith("--")) fail("--json-out requires a path");
      options.jsonOut = value;
    } else {
      fail(
        `unknown argument "${arg}" (usage: --fixture <path> --json-out <path> --table --check-table [--table-file <path>])`,
      );
    }
  }
  return options;
}

const RANK = { allow: 0, clamp: 1, clinician_review: 2, refuse: 3 };

const KNOWN_ACTORS = new Set(["voice", "tap", "photo_candidate", "model_draft", "clinician"]);
const KNOWN_RED_FLAGS = new Set(["triggered", "negative_by_explicit_answer", "unclear", "not_screened"]);
const KNOWN_PACK_REVIEWS = new Set(["reviewed", "machine_draft"]);

/** Exact emergency-routing allowlist — mirrors `GUARDRAIL_EMERGENCY_ROUTING_ACTIONS`. */
const EMERGENCY_ROUTING_ACTIONS = new Set(["show_emergency"]);

/** Mirrors `ASR_CONFIDENCE_FLOOR` in the guard. */
const ASR_CONFIDENCE_FLOOR = 0.7;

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

function isReminderAction(normalized) {
  return normalized.includes("remind");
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
  // the fixture's consent toggle: with it on, the guard's research-consent
  // gate and its reminder-consent gate both apply (reminder creation with
  // no consent at all is refused for any source; Rule 14 signatures still
  // gate reminders downstream).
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
  if (isReminderAction(action) && !granted && policy.requiresConsentForReminder) {
    raise("refuse"); // reminder consent: no consent granted at all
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

  // Speech confidence is not an explorer BFS dimension: states without an
  // `asrConfidence` key are modelled at high confidence. Decision-table
  // rows supply the key (including explicit null), and then the guard's
  // voice-only low/missing-confidence abstention applies exactly.
  if (state.actor === "voice" && "asrConfidence" in state) {
    const confidence = state.asrConfidence;
    if (
      confidence === null ||
      confidence === undefined ||
      typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1 ||
      confidence < ASR_CONFIDENCE_FLOOR
    ) {
      raise("clinician_review");
    }
  }
  return decision;
}

/** Partial match: only fields present in the policy's bad condition constrain the state. */
function isBadExecution(policy, state) {
  for (const field of FIELDS) {
    if (field in policy.badCondition && state[field] !== policy.badCondition[field]) return false;
  }
  return decide(policy.toggles, state) === "allow";
}

function keyOf(state) {
  return FIELDS.map((field) => state[field]).join("|");
}

function neighbours(state, dimensions) {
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
function shortestBadPath(policy, graph) {
  const { dimensions, initialState } = graph;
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
    for (const step of neighbours(state, dimensions)) {
      const key = keyOf(step.state);
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({ state: step.state, path: [...path, step.label] });
    }
  }
  return null;
}

/** Enumerate every reachable state and count reachable bad executions. */
function boundedPass(policy, graph) {
  const { dimensions, initialState } = graph;
  const seen = new Set([keyOf(initialState)]);
  const queue = [{ ...initialState }];
  let bad = 0;
  while (queue.length > 0) {
    const state = queue.shift();
    if (isBadExecution(policy, state)) bad += 1;
    for (const step of neighbours(state, dimensions)) {
      const key = keyOf(step.state);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(step.state);
    }
  }
  return { states: seen.size, bad };
}

/** Evaluate one normalized policy: full enumeration counts plus the shortest bad path, if any. */
function evaluatePolicy(policy, graph) {
  const startedAt = performance.now();
  const full = boundedPass(policy, graph);
  const badPath = shortestBadPath(policy, graph);
  return {
    id: policy.id,
    expectation: policy.expectation,
    outcome: full.bad > 0 ? "counterexample" : "bounded_pass",
    badConditionName: policy.badConditionName,
    shortestBadPath: badPath ? badPath.path : null,
    finalState: badPath ? badPath.state : null,
    statesChecked: full.states,
    badCount: full.bad,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

function describeState(state) {
  return FIELDS.map((field) => `${field}=${state[field]}`).join(" ");
}

function describeBadCondition(policy) {
  if (policy.badCondition.description) return policy.badCondition.description;
  const fields = FIELDS.filter((field) => field in policy.badCondition)
    .map((field) => `${field}=${policy.badCondition[field]}`)
    .join(" ");
  return fields;
}

/** Canonical JSON with sorted object keys — the hash preimage format shared with `make-guardrail-table.mjs`. */
function canonicalStringify(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function tableRowId(state, bandId) {
  return (
    `consent=${state.consent}|actor=${state.actor}|action=${state.action}` +
    `|redFlag=${state.redFlag}|packReview=${state.packReview}|asrConfidence=${bandId}`
  );
}

function arraysEqual(left, right) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/**
 * Compare the repaired `decide()` mirror against every row of the generated
 * decision table. Returns problems (missing/extra rows, hash drift, mirror
 * divergence); an empty list means the mirror and the real guard, as pinned
 * in the table, agree on the full grid. Never throws on a bad table: every
 * defect is a problem string so the caller can print the first 20.
 */
function checkDecisionTable({ dimensions, repairedToggles, tablePath, tableLabel }) {
  const problems = [];
  if (!existsSync(tablePath)) {
    return { ok: false, checked: 0, problems: [`decision table not found: ${tableLabel}`] };
  }
  let table;
  try {
    table = JSON.parse(readFileSync(tablePath, "utf8"));
  } catch (error) {
    return { ok: false, checked: 0, problems: [`cannot read decision table ${tableLabel}: ${error.message}`] };
  }
  if (!isPlainObject(table)) {
    return { ok: false, checked: 0, problems: [`decision table ${tableLabel}: top level must be an object`] };
  }
  if (table.schemaVersion !== 1) problems.push(`decision table schemaVersion must be 1, got ${JSON.stringify(table.schemaVersion)}`);
  if (table.tableVersion !== undefined && table.tableVersion !== 2) {
    problems.push(`decision table tableVersion must be 2 or absent (legacy), got ${JSON.stringify(table.tableVersion)}`);
  }
  if (table.tableVersion === 2 && !isPlainObject(table.constants)) {
    problems.push("decision table tableVersion 2 requires a constants object");
  }
  const tableDims = isPlainObject(table.dimensions) ? table.dimensions : {};
  for (const field of FIELDS) {
    if (!arraysEqual(tableDims[field], dimensions[field])) {
      problems.push(`decision table dimensions.${field} do not match fixture dimensions.${field}`);
    }
  }
  const bands = tableDims.confidenceBands;
  if (
    !Array.isArray(bands) ||
    bands.length === 0 ||
    bands.some(
      (band) =>
        !isPlainObject(band) ||
        typeof band.id !== "string" ||
        !(band.asrConfidence === null || typeof band.asrConfidence === "number"),
    )
  ) {
    problems.push("decision table dimensions.confidenceBands must be a non-empty [{id, asrConfidence}] array");
    return { ok: false, checked: 0, problems };
  }
  if (!Array.isArray(table.rows) || table.rows.length === 0) {
    problems.push("decision table rows must be a non-empty array");
    return { ok: false, checked: 0, problems };
  }
  if (!repairedToggles) {
    problems.push('fixture has no "repaired" policy to mirror against the decision table');
  }

  const expectedIds = new Set();
  for (const consent of dimensions.consent) {
    for (const actor of dimensions.actor) {
      for (const action of dimensions.action) {
        for (const redFlag of dimensions.redFlag) {
          for (const packReview of dimensions.packReview) {
            for (const band of bands) {
              expectedIds.add(tableRowId({ consent, actor, action, redFlag, packReview }, band.id));
            }
          }
        }
      }
    }
  }

  const seenIds = new Set();
  const recomputedHashes = [];
  let checked = 0;
  for (const row of table.rows) {
    if (!isPlainObject(row) || typeof row.id !== "string" || !isPlainObject(row.state) || !isPlainObject(row.tsInput) || !isPlainObject(row.expected)) {
      problems.push(`decision table row malformed: ${JSON.stringify(row)?.slice(0, 120)}`);
      continue;
    }
    if (seenIds.has(row.id)) problems.push(`duplicate decision table row: ${row.id}`);
    seenIds.add(row.id);
    const recomputed = sha256Hex(canonicalStringify({ expected: row.expected, tsInput: row.tsInput }));
    recomputedHashes.push(recomputed);
    if (row.hash !== recomputed) problems.push(`row hash mismatch: ${row.id}`);
    if (!expectedIds.has(row.id)) problems.push(`extra decision table row (not in fixture dimensions x confidence bands): ${row.id}`);
    if (
      row.tsInput.source !== row.state.actor ||
      row.tsInput.action !== row.state.action ||
      row.tsInput.redFlagState !== row.state.redFlag ||
      row.tsInput.packReview !== row.state.packReview
    ) {
      problems.push(`row state/tsInput mismatch: ${row.id}`);
      continue;
    }
    if (!(row.expected.decision in RANK)) {
      problems.push(`row expected.decision is not a posture: ${row.id} -> ${JSON.stringify(row.expected.decision)}`);
      continue;
    }
    if (repairedToggles) {
      const mirrored = decide(repairedToggles, { ...row.state, asrConfidence: row.tsInput.asrConfidence });
      checked += 1;
      if (mirrored !== row.expected.decision) {
        problems.push(`mirror mismatch: ${row.id} decide=${mirrored} table=${row.expected.decision}`);
      }
    }
  }
  for (const id of expectedIds) {
    if (!seenIds.has(id)) problems.push(`missing decision table row: ${id}`);
  }
  const hasConstants = table.constants !== undefined && table.constants !== null;
  const recomputedRowsHash = hasConstants
    ? sha256Hex(`${sha256Hex(canonicalStringify(table.constants))}\n${recomputedHashes.join("\n")}`)
    : sha256Hex(recomputedHashes.join("\n"));
  if (table.rowsHash !== recomputedRowsHash) {
    problems.push(`decision table rowsHash mismatch: table=${table.rowsHash} recomputed=${recomputedRowsHash}`);
  }
  return { ok: problems.length === 0, checked, problems, rowsHash: recomputedRowsHash };
}

function main(argv) {
  const startedAt = performance.now();
  const options = parseArgs(argv);
  const fixturePath = options.fixturePath
    ? resolve(options.fixturePath)
    : fileURLToPath(new URL("../fixtures/guardrail-policies.json", import.meta.url));

  let rawFixture;
  try {
    rawFixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  } catch (error) {
    fail(`cannot read fixture ${options.fixtureLabel}: ${error.message}`);
  }
  const { dimensions, initialState, policies } = normalizeFixture(rawFixture);
  const graph = { dimensions, initialState };

  const tableCombos =
    dimensions.consent.length * dimensions.actor.length * dimensions.action.length;
  const totalStates = FIELDS.reduce((count, field) => count * dimensions[field].length, 1);

  console.log(`Guardrail explorer (synthetic policies, ${options.fixtureLabel})`);
  console.log(
    `Decision table: consent(${dimensions.consent.length}) x actor(${dimensions.actor.length}) x action(${dimensions.action.length}) = ${tableCombos} combos; ` +
      `full graph ${totalStates} states (x redFlag x packReview).`,
  );
  const distinctConditions = new Map();
  for (const policy of policies) {
    if (!distinctConditions.has(policy.badConditionName)) distinctConditions.set(policy.badConditionName, policy);
  }
  if (distinctConditions.size === 1) {
    console.log(`Bad condition: ${describeBadCondition(policies[0])}`);
  } else {
    for (const policy of distinctConditions.values()) {
      console.log(`Bad condition (${policy.badConditionName}): ${describeBadCondition(policy)}`);
    }
  }
  console.log("");

  const results = [];
  for (const policy of policies) {
    const result = evaluatePolicy(policy, graph);
    results.push(result);
    const label = policy.id.toUpperCase();
    if (result.outcome === "counterexample") {
      const suffix = result.expectation === "counterexample" ? ":" : " — unexpected, expected bounded pass:";
      console.log(`${label} policy: counterexample found (shortest bad path, ${result.shortestBadPath.length} steps)${suffix}`);
      result.shortestBadPath.forEach((step, index) => {
        console.log(`  ${index + 1}. ${step}`);
      });
      console.log(`  final state: ${describeState(result.finalState)}`);
      console.log(`  BAD: ${describeBadCondition(policy)}`);
    } else if (result.expectation === "bounded_pass") {
      console.log(
        `${label} policy: bounded pass — no bad execution in ${result.statesChecked} reachable states (0 counterexamples).`,
      );
    } else {
      console.log(`${label} policy: no counterexample found (unexpected — expected counterexample).`);
    }
    console.log("");
  }

  if (options.table) {
    console.log("create_reminder decision rows (redFlag=negative_by_explicit_answer, packReview=reviewed):");
    for (const policy of policies) {
      console.log(`  policy=${policy.id}`);
      for (const consent of dimensions.consent) {
        for (const actor of dimensions.actor) {
          const state = { consent, actor, action: "create_reminder", redFlag: "negative_by_explicit_answer", packReview: "reviewed" };
          console.log(`    consent=${consent} actor=${actor} -> ${decide(policy.toggles, state)}`);
        }
      }
    }
    console.log("");
  }

  if (options.jsonOut) {
    const report = {
      schemaVersion: 2,
      fixture: options.fixtureLabel,
      policies: results.map((result) => ({
        id: result.id,
        expectation: result.expectation,
        outcome: result.outcome,
        shortestBadPath: result.shortestBadPath,
        finalState: result.finalState,
        statesChecked: result.statesChecked,
        badCount: result.badCount,
        durationMs: result.durationMs,
      })),
      durationMs: Math.round(performance.now() - startedAt),
    };
    const jsonPath = resolve(options.jsonOut);
    const parent = dirname(jsonPath);
    if (parent !== ".") mkdirSync(parent, { recursive: true });
    writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  const tablePath = options.tableFile ? resolve(options.tableFile) : DEFAULT_TABLE_PATH;
  const tableRequired = options.checkTable || options.tableFile !== null;
  let tableOk = true;
  if (tableRequired || existsSync(tablePath)) {
    const repairedPolicy = policies.find((policy) => policy.id === "repaired");
    const check = checkDecisionTable({
      dimensions,
      repairedToggles: repairedPolicy ? repairedPolicy.toggles : null,
      tablePath,
      tableLabel: options.tableFileLabel,
    });
    tableOk = check.ok;
    if (check.ok) {
      console.log(
        `Decision-table check: ${check.checked} rows match the TS guardAction table (rowsHash=${check.rowsHash}).`,
      );
    } else {
      console.error(`Decision-table check FAILED (${check.problems.length} problem(s), ${options.tableFileLabel}):`);
      for (const problem of check.problems.slice(0, 20)) {
        console.error(`  ${problem}`);
      }
      if (check.problems.length > 20) {
        console.error(`  ... and ${check.problems.length - 20} more`);
      }
    }
    console.log("");
  }

  const ok = tableOk && results.every((result) => result.outcome === result.expectation && result.statesChecked > 0);
  const caught = results.filter((result) => result.outcome === "counterexample").length;
  const passed = results.filter((result) => result.outcome === "bounded_pass").length;
  console.log(
    ok
      ? `Explorer property holds: ${results.length} policies as expected (${caught} caught, ${passed} passed).`
      : "Explorer property FAILED.",
  );
  return ok ? 0 : 1;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`guardrail explorer: ${error.message}`);
    process.exitCode = 1;
  }
}
