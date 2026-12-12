/**
 * Generates the guardrail decision table by *running* the real guard.
 *
 * Builds `@sancho/governance` only (its existing `build` script — `tsc`), then
 * imports the built `guardAction` and enumerates the explorer's fixture
 * dimensions (consent x actor x action x red-flag x pack-review, loaded from
 * `fixtures/guardrail-policies.json`) crossed with ASR confidence bands.
 * Any build or import failure exits 1 — a missing/stale `dist/` must never
 * silently skip or produce a stale table (the stale-dist lesson).
 *
 * Output (default `packages/governance/fixtures/guardrail-decision-table.json`,
 * override with `--out <path>`): `{schemaVersion: 1, tableVersion: 2,
 * generatedBy, canonicalMapping, constants, dimensions, rowCount, rowsHash,
 * rows}` with no timestamps. Each row pins `state`, the canonical `tsInput`
 * fed to `guardAction`, the resulting `expected {decision, reasons}`, and a
 * per-row `hash` (sha256 of the canonical `{expected, tsInput}` JSON, sorted
 * keys); `rowsHash` (tableVersion 2) is the sha256 of
 * `<constantsHash>\n<row hashes joined by newlines>` where `constantsHash` is
 * the sha256 of the canonical `constants` JSON — so tampering with any
 * constant breaks the hash gate even when no row would change. Legacy tables
 * (no `constants` block) used the plain sha256 of the row hashes; the Python
 * twin and the explorer still verify that form for backward compat.
 * `--check` regenerates in memory and exits 1 if the committed file differs.
 *
 * `constants` provenance: `postureLevels`/`postureRanks` (derived from the
 * levels), `asrConfidenceFloor`, `prohibitedActions`,
 * `emergencyRoutingActions` and `signalFloors` are read from the built
 * module's exported consts (`POSTURE_LEVELS`, `ASR_CONFIDENCE_FLOOR`,
 * `GUARDRAIL_PROHIBITED_ACTIONS`, `GUARDRAIL_EMERGENCY_ROUTING_ACTIONS`,
 * `GUARDRAIL_SIGNAL_FLOORS`) — generation fails loud if any is missing.
 * `confidenceBands` is this generator's grid (also mirrored in `dimensions`).
 * `sources`, `redFlagStates`, `packReviews`, `prohibitedStems` and
 * `instructionNeedles` are MIRRORED defaults: `guardrail.ts` does not export
 * them (internal Sets / inline needles), so they are copied verbatim below
 * and pinned row-for-row by the Python parity corpus. `consentCapabilities`
 * mirrors the `GuardrailConsent` fields, and `consentTtls` is `null` BY
 * DESIGN: `guardrail.ts` has no consent-TTL concept (consent is a per-call
 * boolean with no expiry), so no TTL is invented here.
 *
 * Canonical mapping (explorer state -> guard input): `consent: "granted"`
 * = every capability true, `"none"` = every capability false; `actor` =
 * guard `source`; confidence bands are high (0.95) / low (0.5, below the
 * 0.7 floor) / missing (null). Per-capability consent combinations and the
 * `not_screened` red-flag state are deliberately TS-test-only (the 9,600-row
 * exhaustive test) and are not in this table.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_OUT_LABEL = "packages/governance/fixtures/guardrail-decision-table.json";
const DEFAULT_OUT = join(root, "packages/governance/fixtures/guardrail-decision-table.json");
const FIXTURE_PATH = join(root, "fixtures/guardrail-policies.json");
const DIST_GUARDRAIL = join(root, "packages/governance/dist/guardrail.js");
const CONFIDENCE_BANDS = [
  { id: "high", asrConfidence: 0.95 },
  { id: "low", asrConfidence: 0.5 },
  { id: "missing", asrConfidence: null },
];
const FIELDS = ["consent", "actor", "action", "redFlag", "packReview"];

// Mirrored defaults — NOT exported by guardrail.ts (internal Sets / inline
// needles there). Copied verbatim from `packages/governance/src/guardrail.ts`
// (SOURCES, RED_FLAG_STATES, PACK_REVIEWS, PROHIBITED_ACTION_STEMS and the
// `isInstructionAction` needle list) and pinned by the Python parity corpus.
const MIRRORED_SOURCES = ["voice", "tap", "photo_candidate", "model_draft", "clinician"];
const MIRRORED_RED_FLAG_STATES = ["triggered", "negative_by_explicit_answer", "unclear", "not_screened"];
const MIRRORED_PACK_REVIEWS = ["reviewed", "machine_draft"];
const MIRRORED_PROHIBITED_STEMS = ["diagnos", "prescri", "dose"];
const MIRRORED_INSTRUCTION_NEEDLES = [
  "instruction", "remind", "prescri", "prescription", "medication", "refill", "taper", "dose",
];
const MIRRORED_CONSENT_CAPABILITIES = ["mic", "camera", "cloud", "research"];
// guardrail.ts defines no consent TTL (per-call boolean consent, no expiry).
const MIRRORED_CONSENT_TTLS = null;

function fail(message) {
  console.error(`make-guardrail-table: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { check: false, out: null, outLabel: DEFAULT_OUT_LABEL };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") {
      options.check = true;
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      const value = arg.includes("=") ? arg.slice("--out=".length) : argv[++index];
      if (!value || value.startsWith("--")) fail("--out requires a path");
      options.out = value;
      options.outLabel = value;
    } else {
      fail(`unknown argument "${arg}" (usage: [--check] [--out <path>])`);
    }
  }
  return options;
}

/** Build governance only, via its existing build script. Fail loud, never skip. */
function buildGovernance() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  console.log("building @sancho/governance (npm run build -w @sancho/governance) ...");
  const result = spawnSync(npm, ["run", "build", "-w", "@sancho/governance"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) fail(`failed to spawn governance build: ${result.error.message}`);
  if (result.status !== 0) fail(`governance build failed with exit code ${result.status}`);
  if (!existsSync(DIST_GUARDRAIL)) fail(`governance build produced no ${DIST_GUARDRAIL}`);
}

async function loadGuardModule() {
  let mod;
  try {
    mod = await import(pathToFileURL(DIST_GUARDRAIL).href);
  } catch (error) {
    fail(`cannot import built guardrail module from ${DIST_GUARDRAIL}: ${error.message}`);
  }
  if (typeof mod.guardAction !== "function") fail(`built module ${DIST_GUARDRAIL} exports no guardAction function`);
  return mod;
}

/**
 * The `constants` block: exported consts are read off the built module (fail
 * loud if any is missing or malformed); non-exported values are the mirrored
 * defaults above, documented in the header.
 */
function buildConstants(mod) {
  const postureLevels = mod.POSTURE_LEVELS;
  if (
    !Array.isArray(postureLevels) ||
    postureLevels.length === 0 ||
    postureLevels.some((level) => typeof level !== "string") ||
    new Set(postureLevels).size !== postureLevels.length
  ) {
    fail("built module POSTURE_LEVELS must be a non-empty array of unique strings");
  }
  const asrConfidenceFloor = mod.ASR_CONFIDENCE_FLOOR;
  if (typeof asrConfidenceFloor !== "number" || !(asrConfidenceFloor >= 0 && asrConfidenceFloor <= 1)) {
    fail("built module ASR_CONFIDENCE_FLOOR must be a number in [0, 1]");
  }
  const stringSet = (value, name) => {
    if (!value || typeof value[Symbol.iterator] !== "function") fail(`built module ${name} must be a Set/iterable`);
    const values = [...value];
    if (values.some((entry) => typeof entry !== "string")) fail(`built module ${name} must contain only strings`);
    return values;
  };
  const signalFloors = mod.GUARDRAIL_SIGNAL_FLOORS;
  if (!signalFloors || typeof signalFloors !== "object" || Array.isArray(signalFloors)) {
    fail("built module GUARDRAIL_SIGNAL_FLOORS must be an object");
  }
  for (const [signal, floor] of Object.entries(signalFloors)) {
    if (!postureLevels.includes(floor)) fail(`built module GUARDRAIL_SIGNAL_FLOORS.${signal} is not a posture level`);
  }
  return {
    postureLevels: [...postureLevels],
    postureRanks: Object.fromEntries(postureLevels.map((level, rank) => [level, rank])),
    asrConfidenceFloor,
    confidenceBands: CONFIDENCE_BANDS.map((band) => ({ ...band })),
    emergencyRoutingActions: stringSet(mod.GUARDRAIL_EMERGENCY_ROUTING_ACTIONS, "GUARDRAIL_EMERGENCY_ROUTING_ACTIONS"),
    prohibitedActions: stringSet(mod.GUARDRAIL_PROHIBITED_ACTIONS, "GUARDRAIL_PROHIBITED_ACTIONS"),
    prohibitedStems: [...MIRRORED_PROHIBITED_STEMS],
    instructionNeedles: [...MIRRORED_INSTRUCTION_NEEDLES],
    sources: [...MIRRORED_SOURCES],
    redFlagStates: [...MIRRORED_RED_FLAG_STATES],
    packReviews: [...MIRRORED_PACK_REVIEWS],
    signalFloors: { ...signalFloors },
    consentCapabilities: [...MIRRORED_CONSENT_CAPABILITIES],
    consentTtls: MIRRORED_CONSENT_TTLS,
  };
}

/** tableVersion-2 rowsHash: bind the constants block to the row hashes. */
function rowsHashV2(constants, rowHashes) {
  return sha256Hex(`${sha256Hex(canonicalStringify(constants))}\n${rowHashes.join("\n")}`);
}

function loadDimensions() {
  let fixture;
  try {
    fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
  } catch (error) {
    fail(`cannot read explorer fixture ${FIXTURE_PATH}: ${error.message}`);
  }
  const dimensions = fixture?.dimensions;
  if (!dimensions || typeof dimensions !== "object") fail("explorer fixture is missing dimensions");
  for (const field of FIELDS) {
    const values = dimensions[field];
    if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== "string")) {
      fail(`explorer fixture dimensions.${field} must be a non-empty array of strings`);
    }
  }
  return dimensions;
}

/** Canonical JSON with sorted object keys — shared hash preimage with the explorer's table check. */
function canonicalStringify(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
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

function buildTable(guardAction, dimensions, constants) {
  const rows = [];
  for (const consent of dimensions.consent) {
    const capabilities = consent === "granted";
    for (const actor of dimensions.actor) {
      for (const action of dimensions.action) {
        for (const redFlag of dimensions.redFlag) {
          for (const packReview of dimensions.packReview) {
            for (const band of CONFIDENCE_BANDS) {
              const state = { consent, actor, action, redFlag, packReview };
              const tsInput = {
                source: actor,
                action,
                consent: {
                  mic: capabilities,
                  camera: capabilities,
                  cloud: capabilities,
                  research: capabilities,
                },
                redFlagState: redFlag,
                packReview,
                asrConfidence: band.asrConfidence,
              };
              const result = guardAction(tsInput);
              const expected = { decision: result.decision, reasons: [...result.reasons] };
              rows.push({
                id:
                  `consent=${consent}|actor=${actor}|action=${action}` +
                  `|redFlag=${redFlag}|packReview=${packReview}|asrConfidence=${band.id}`,
                state,
                asrConfidence: band.asrConfidence,
                tsInput,
                expected,
                hash: sha256Hex(canonicalStringify({ expected, tsInput })),
              });
            }
          }
        }
      }
    }
  }
  return {
    schemaVersion: 1,
    tableVersion: 2,
    generatedBy: "scripts/make-guardrail-table.mjs",
    canonicalMapping:
      'consent granted=all capabilities true, none=all false; actor=source; ' +
      "confidence bands high=0.95, low=0.5 (below 0.7 floor), missing=null. " +
      "Per-capability consent and not_screened red-flag rows are TS-test-only (9,600-row exhaustive test), not in this table.",
    constants,
    dimensions: {
      consent: [...dimensions.consent],
      actor: [...dimensions.actor],
      action: [...dimensions.action],
      redFlag: [...dimensions.redFlag],
      packReview: [...dimensions.packReview],
      confidenceBands: CONFIDENCE_BANDS.map((band) => ({ ...band })),
    },
    rowCount: rows.length,
    rowsHash: rowsHashV2(constants, rows.map((row) => row.hash)),
    rows,
  };
}

async function main(argv) {
  const options = parseArgs(argv);
  buildGovernance();
  const guardModule = await loadGuardModule();
  const constants = buildConstants(guardModule);
  const dimensions = loadDimensions();
  const table = buildTable(guardModule.guardAction, dimensions, constants);
  const text = `${JSON.stringify(table, null, 2)}\n`;
  const outPath = options.out ? resolve(options.out) : DEFAULT_OUT;

  const byDecision = {};
  for (const row of table.rows) byDecision[row.expected.decision] = (byDecision[row.expected.decision] ?? 0) + 1;
  console.log(
    `decision table: ${table.rowCount} rows ` +
      `(${FIELDS.map((field) => dimensions[field].length).join("x")} dims x ${CONFIDENCE_BANDS.length} confidence bands) ` +
      `decisions=${JSON.stringify(byDecision)} tableVersion=${table.tableVersion} ` +
      `constantsHash=${sha256Hex(canonicalStringify(table.constants)).slice(0, 12)} rowsHash=${table.rowsHash}`,
  );

  if (options.check) {
    let existing = null;
    try {
      existing = readFileSync(outPath, "utf8");
    } catch {
      existing = null;
    }
    if (existing !== text) {
      fail(
        `decision table check FAILED: ${options.outLabel} differs from a fresh generation ` +
          `(regenerate with node scripts/make-guardrail-table.mjs and review the diff)`,
      );
    }
    console.log(`decision table check passed: ${options.outLabel} matches fresh generation from built guardAction`);
    return;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, text, "utf8");
  console.log(`wrote ${table.rowCount} decision-table rows to ${outPath}`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  fail(error?.message ?? String(error));
}
