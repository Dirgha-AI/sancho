#!/usr/bin/env node
/**
 * Seeds the disposable PG drill database with synthetic-only data.
 * Part of pg-drill.sh; can also be run standalone against a disposable
 * test database (see docs/ops/backup.md, "Postgres drill (pg-drill)"):
 *
 *   SANCHO_DATABASE_URL=postgres://.../sancho_drill_test \
 *   SANCHO_PG_DRILL_DIR=<workdir> node scripts/ops/seed-synthetic.mjs
 *
 * Schema must already be applied (scripts/pg-migrate.mjs). Uses the built
 * api dist store factory exactly like server.ts (initializeSchema:false).
 * Writes seed.json (ids + synthetic markers, no credentials, no paths) and
 * receipts.json (two linked synthetic drill receipts for the receipt-chain
 * probe) into the drill workdir, and exits explicitly because the factory's
 * pool is encapsulated (no close handle).
 *
 * Sovereign port notes: --dry-run is the safe default path for checks —
 * validates config and prints the plan, writes nothing, and needs no
 * database, dist, or pg driver. A live run fails closed when the built dist
 * or the pg driver is absent (both land with the PG store port). Env values
 * are never printed (errors name variables only); the legacy DRILL_DIR name
 * is accepted as a fallback for SANCHO_PG_DRILL_DIR.
 */
import { existsSync, writeFileSync, writeSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PG_DRILL_GENESIS_HASH,
  canonicalJson,
  loadPgDrillConfig,
  parseCli,
  sha256Text,
  validatePgDrillConfig,
} from "./lib.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const load = (rel) => import(pathToFileURL(resolve(repoRoot, rel)).href);
const DIST_FILES = [
  "apps/api/dist/store/postgres-rls-store.js",
  "apps/api/dist/crypto/cmek-manager.js",
  "apps/api/dist/crypto/dev-kms-provider.js",
  "apps/api/dist/crypto/phi-codec.js",
  "packages/core/dist/index.js",
];

function fail(message) {
  console.error(`seed-synthetic: ${message}`);
  process.exit(1);
}

function drillDirOf(env) {
  const value = env.SANCHO_PG_DRILL_DIR ?? env.DRILL_DIR;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

async function main() {
  const args = parseCli(process.argv.slice(2), { options: [], flags: ["help", "dry-run"] });
  if (args.help) {
    console.log("usage: node scripts/ops/seed-synthetic.mjs [--dry-run]");
    console.log("  live: SANCHO_DATABASE_URL + SANCHO_PG_DRILL_DIR required; schema applied first");
    return;
  }
  const config = validatePgDrillConfig(loadPgDrillConfig());
  const drillDir = drillDirOf(process.env);
  if (args["dry-run"] === true) {
    if (drillDir === undefined) fail("SANCHO_PG_DRILL_DIR is required (seed.json would be written there)");
    console.log(`dry-run: would seed synthetic org A (grant + withdrawal) and org B (legacy grant) in database ${config.db}`);
    console.log(`dry-run: would write ${basename(join(drillDir, "seed.json"))} and receipts.json in the drill workdir`);
    console.log("dry-run: no files written");
    return;
  }

  const connectionString = (process.env.SANCHO_DATABASE_URL ?? "").trim();
  if (connectionString.length === 0) fail("SANCHO_DATABASE_URL is required");
  if (drillDir === undefined) fail("SANCHO_PG_DRILL_DIR is required (seed.json is written there)");

  const missingDist = DIST_FILES.filter((rel) => !existsSync(resolve(repoRoot, rel)));
  if (missingDist.length > 0) {
    fail(`built dist missing (${missingDist.join(", ")}); build core + api first — refusing to seed without the store factory`);
  }

  const suffix = (process.env.DRILL_SUFFIX ?? `${Date.now().toString(36)}${process.pid.toString(36)}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");
  if (suffix.length === 0) fail("DRILL_SUFFIX sanitizes to empty");

  const [{ createPostgresRlsCaseStore }, { CmekManager }, { DevKmsKeyProvider }, { PhiCodec }, core] =
    await Promise.all([
      load("apps/api/dist/store/postgres-rls-store.js"),
      load("apps/api/dist/crypto/cmek-manager.js"),
      load("apps/api/dist/crypto/dev-kms-provider.js"),
      load("apps/api/dist/crypto/phi-codec.js"),
      load("packages/core/dist/index.js"),
    ]);

  const kms = DevKmsKeyProvider.fromEnvironment();
  const codec = new PhiCodec(new CmekManager(kms), kms.keyId);
  const store = await createPostgresRlsCaseStore({
    connectionString,
    codec,
    initializeSchema: false,
  });

  const at = (minute) => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();
  const provider = "synthetic-provider";
  const orgA = `ops-drill-org-a-${suffix}`;
  const orgB = `ops-drill-org-b-${suffix}`;
  const subjectA = "synthetic-subject-a";
  const subjectB = "synthetic-subject-b";
  const markerA = `SYNTHETIC_DRILL_PHI_A_${suffix.toUpperCase()}`;
  const markerB = `SYNTHETIC_DRILL_PHI_B_${suffix.toUpperCase()}`;

  const cloudRecord = (overrides = {}) => ({
    id: core.createConsentId(),
    kind: "cloud_processing",
    granted: true,
    recordedAtISO: at(0),
    language: "en",
    cloudProvider: provider,
    ...overrides,
  });
  const makeCase = (id, marker, consents) => ({
    id,
    createdAtISO: at(0),
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents,
    answers: [],
    transcriptEnglish: marker,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });

  // Org A: grant embedded at create, withdrawal appended after access recorded.
  const caseA = core.createCaseId();
  const grantA = cloudRecord();
  await store.upsert(makeCase(caseA, markerA, [grantA]), orgA);
  await store.recordAccess(caseA, { subjectId: subjectA }, orgA);
  const withdrawalA = cloudRecord({ granted: false, recordedAtISO: at(30) });
  await store.appendConsent(caseA, withdrawalA);

  // Org B: a faithful pre-ledger legacy row (grant recorded, NO ledger
  // events), inserted directly as the owner. This is deliberate drill
  // design: org B is seeded the way a pre-ledger deployment actually looks
  // — records present, chain empty — which is exactly the state a ledger
  // backfill exists for. Verify expects org B's chain empty and its fold
  // fail-closed; see docs/ops/backup.md, "Postgres drill (pg-drill)".
  const caseB = core.createCaseId();
  const grantB = cloudRecord();
  const caseBRecord = makeCase(caseB, markerB, [grantB]);
  const pg = await import("pg").catch(() => {
    throw new Error('the "pg" package is not installed. Install it with: npm install -w apps/api pg');
  });
  const pool = new pg.Pool({ connectionString });
  try {
    const contextB = { organizationId: orgB, caseId: caseB };
    await pool.query(
      "INSERT INTO cases (id, organization_id, record_json, created_at, clinician_status) VALUES ($1, $2, $3, $4, $5)",
      [caseB, orgB, await codec.encrypt(caseBRecord, contextB), caseBRecord.createdAtISO, caseBRecord.clinicianStatus],
    );
    await pool.query(
      "INSERT INTO consents (case_id, id, kind, granted, record_json) VALUES ($1, $2, $3, $4, $5)",
      [caseB, grantB.id, grantB.kind, grantB.granted, await codec.encrypt(grantB, contextB)],
    );
    await pool.query("INSERT INTO case_access (case_id, subject_id) VALUES ($1, $2)", [caseB, subjectB]);
  } finally {
    await pool.end().catch(() => undefined);
  }

  const seed = { orgA, orgB, caseA, caseB, grantA: grantA.id, grantB: grantB.id, subjectA, subjectB, markerA, markerB, provider };
  writeFileSync(join(drillDir, "seed.json"), JSON.stringify(seed, null, 2), { mode: 0o600 });

  // Synthetic drill receipts for the receipt-chain probe: two linked
  // records whose hashes cover their payloads (sans hash/signature). These
  // prove the verifier mechanics only — they are not signed receipts.
  const receiptPayload = (receiptId, prev) => ({
    receipt_id: receiptId,
    prev_receipt_hash: prev,
    action: "synthetic_drill_seed",
    synthetic: true,
  });
  const payload1 = receiptPayload(`synthetic-drill-receipt-1-${suffix}`, PG_DRILL_GENESIS_HASH);
  const receipt1 = { ...payload1, hash: sha256Text(canonicalJson(payload1)) };
  const payload2 = receiptPayload(`synthetic-drill-receipt-2-${suffix}`, receipt1.hash);
  const receipt2 = { ...payload2, hash: sha256Text(canonicalJson(payload2)) };
  writeFileSync(join(drillDir, "receipts.json"), JSON.stringify([receipt1, receipt2], null, 2), { mode: 0o600 });

  writeSync(1, `SEED orgA=${orgA} caseA=${caseA} grantA=${grantA.id}\n`);
  writeSync(1, `SEED orgB=${orgB} caseB=${caseB} grantB=${grantB.id}\n`);
  writeSync(1, "seed-synthetic: OK\n");
}

main().then(
  () => process.exit(0),
  (error) => fail(error instanceof Error ? error.message : "seed failed"),
);
