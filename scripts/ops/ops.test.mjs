#!/usr/bin/env node
/**
 * Integration tests for scripts/ops. Fixtures live in throwaway temp dirs only;
 * no real Sancho data is read or written.
 *
 * Run with: node --test scripts/ops/ops.test.mjs
 *
 * Adapted from the private suite for the sovereign subset: the temp root is
 * $SANCHO_OPS_TMP or the OS tempdir only (no workstation path fallback); and
 * cases cover the plaintext-acknowledgement fail-closed gate, --dry-run, and
 * the SANCHO_BACKUP_DIR env default. The deletion-evidence tombstone test is
 * the private case adapted for the port: basename-only manifest/report paths,
 * no recorded host identity, SANCHO_DELETION_* env fallbacks, an explicit
 * post `--target`, tamper/survivor/unexpected exit 1s, and --dry-run for both
 * modes. The harness sets SANCHO_BACKUP_ALLOW_PLAINTEXT=1 explicitly per run
 * (except where a test opts out) so a developer shell env never leaks in.
 * PG drill cases cover the dry-run default and fail-closed guards of
 * pg-drill.sh / seed-synthetic.mjs / verify-synthetic.mjs plus the pure
 * chain helpers in lib.mjs — no containers, no live Postgres, no dist.
 * KMS drill and rehearsal cases cover the dry-run defaults, live-gate and
 * production-env refusals, and per-stage PASS/FAIL orchestration of
 * kms-rotation-drill.mjs / sovereign-rehearsal.sh — again no containers,
 * no dist, and no live stage is ever reached (live paths are exercised
 * only up to their fail-closed refusals). The T7.7 mock-profile case
 * renders the sovereign/demo compose files only (config --services /
 * config) to lock the opt-in profile, loopback publish, MOCK label, and
 * no-mock-default env — still no container is started.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  KMS_DRILL_PROBES,
  PG_DRILL_GENESIS_HASH,
  PG_DRILL_PROBES,
  canonicalJson,
  consentLedgerMatchesConsents,
  kmsDrillPlan,
  loadKmsDrillConfig,
  loadPgDrillConfig,
  sha256Text,
  validateKmsDrillConfig,
  validatePgDrillConfig,
  verifyConsentChainLinks,
  verifyReceiptChainLinks,
} from "./lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMP_ROOT = process.env.SANCHO_OPS_TMP ?? tmpdir();

/**
 * @param {string} script
 * @param {string[]} args
 * @param {{allowPlaintext?: boolean, env?: Record<string, string>}} [options]
 */
function envFor(options = {}) {
  const env = { ...process.env, ...(options.env ?? {}) };
  // Isolate from any developer-shell SANCHO_BACKUP_*/SANCHO_DELETION_*/
  // SANCHO_PG_DRILL_* fallbacks (and drill URLs) unless a test explicitly
  // passes them via options.env.
  for (const name of [
    "SANCHO_BACKUP_DIR",
    "SANCHO_BACKUP_DB",
    "SANCHO_BACKUP_ARTIFACTS",
    "SANCHO_DELETION_TARGET",
    "SANCHO_DELETION_TOMBSTONE",
    "SANCHO_DELETION_OUT",
    "SANCHO_PG_DRILL_DB",
    "SANCHO_PG_DRILL_PORT",
    "SANCHO_PG_DRILL_CONTAINER",
    "SANCHO_PG_DRILL_USER",
    "SANCHO_PG_DRILL_APP_ROLE",
    "SANCHO_PG_DRILL_DIR",
    "SANCHO_PG_DRILL_SEED",
    "SANCHO_PG_DRILL_RECEIPTS",
    "SANCHO_PG_DRILL_ALLOW_LIVE",
    "SANCHO_PG_DRILL_KEEP",
    "SANCHO_PG_DRILL_PASSWORD",
    "SANCHO_PG_DRILL_APP_PASSWORD",
    "SANCHO_DATABASE_URL",
    "SANCHO_DRILL_APP_URL",
    "SANCHO_DEV_KMS_KEY_FILE",
    "SANCHO_DEV_KMS_RETIRED_KEY_FILES",
    "SANCHO_KMS_DRILL_ALLOW_LIVE",
    "SANCHO_REHEARSAL_ALLOW_LIVE",
    "POSTGRES_PASSWORD",
    "POSTGRES_APP_PASSWORD",
    "AUTH_JWT_SECRET",
    "WEB_ORIGIN",
    "PROVIDER_MODE",
    "WHISPER_API_URL",
    "WHISPER_API_KEY",
    "NODE_ENV",
    "DRILL_DIR",
    "DRILL_SUFFIX",
  ]) {
    if (options.env?.[name] === undefined) {
      delete env[name];
    }
  }
  if (options.allowPlaintext === false) {
    delete env.SANCHO_BACKUP_ALLOW_PLAINTEXT;
  } else {
    env.SANCHO_BACKUP_ALLOW_PLAINTEXT = "1";
  }
  return env;
}

function run(script, args, options = {}) {
  return spawnSync(process.execPath, [path.join(HERE, script), ...args], {
    encoding: "utf8",
    env: envFor(options),
  });
}

/**
 * Run a shell ops script with the same env isolation as run().
 * Only dry-run / refusal paths are exercised — never a live container.
 * @param {string} script shell script basename in this directory
 * @param {string[]} args
 * @param {{allowPlaintext?: boolean, env?: Record<string, string>}} [options]
 */
function runShell(script, args, options = {}) {
  return spawnSync("bash", [path.join(HERE, script), ...args], {
    encoding: "utf8",
    env: envFor(options),
  });
}

/**
 * Run pg-drill.sh (kept for the T7.4 drill cases above).
 * @param {string[]} args
 * @param {{env?: Record<string, string>}} [options]
 */
function runSh(args, options = {}) {
  return runShell("pg-drill.sh", args, options);
}

async function makeRoot() {
  await mkdir(TEMP_ROOT, { recursive: true });
  return mkdtemp(path.join(TEMP_ROOT, "sancho-ops-"));
}

/**
 * @param {string} root
 * @returns {Promise<{db: string, artifacts: string}>}
 */
async function makeFixture(root) {
  const data = path.join(root, "data");
  await mkdir(path.join(data, "artifacts", "reports"), { recursive: true });
  await writeFile(path.join(data, "case.db"), "SQLite format 3\u0000case-db\n");
  await writeFile(path.join(data, "case.db-wal"), "wal-frames\n");
  await writeFile(path.join(data, "artifacts", "alpha.txt"), "alpha\n");
  await writeFile(path.join(data, "artifacts", "reports", "beta.bin"), Buffer.from([0, 1, 2, 3, 255]));
  return { db: path.join(data, "case.db"), artifacts: path.join(data, "artifacts") };
}

test("backup then tamper fails verification", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, artifacts } = await makeFixture(root);
  const out = path.join(root, "backups");

  const backup = run("backup.mjs", ["--db", db, "--artifacts", artifacts, "--out", out, "--name", "nightly"]);
  assert.equal(backup.status, 0, `backup failed: ${backup.stderr}`);
  const dir = path.join(out, "nightly");

  const clean = run("verify.mjs", [dir]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /PASS db\/case\.db \(/);
  assert.match(clean.stdout, /PASS db\/case\.db-wal \(/);
  assert.match(clean.stdout, /PASS artifacts\/reports\/beta\.bin \(/);
  assert.match(clean.stdout, /Summary: 4 passed, 0 failed/);

  await appendFile(path.join(dir, "artifacts", "alpha.txt"), "tampered");
  const tampered = run("verify.mjs", [dir]);
  assert.equal(tampered.status, 1);
  assert.match(tampered.stdout, /FAIL artifacts\/alpha\.txt: size /);

  await writeFile(path.join(dir, "artifacts", "extra.txt"), "extra");
  const extra = run("verify.mjs", [dir]);
  assert.equal(extra.status, 1);
  assert.match(extra.stdout, /FAIL artifacts\/extra\.txt: not in manifest/);
});

test("restore from a verified backup writes a receipt with the manifest digest", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, artifacts } = await makeFixture(root);
  const out = path.join(root, "backups");
  const backup = run("backup.mjs", ["--db", db, "--artifacts", artifacts, "--out", out, "--name", "restore-src"]);
  assert.equal(backup.status, 0, backup.stderr);
  const backupDir = path.join(out, "restore-src");

  const target = path.join(root, "restored");
  const receipt = path.join(root, "restored.receipt.json");
  const restore = run("restore.mjs", ["--backup", backupDir, "--target", target, "--receipt", receipt]);
  assert.equal(restore.status, 0, restore.stdout + restore.stderr);

  const manifestBytes = await readFile(path.join(backupDir, "manifest.json"));
  const manifestDigest = createHash("sha256").update(manifestBytes).digest("hex");
  const receiptText = await readFile(receipt, "utf8");
  const receiptJson = JSON.parse(receiptText);
  assert.equal(receiptJson.schema, "sancho.ops.restore-receipt.v1");
  assert.equal(receiptJson.manifest.sha256, manifestDigest);
  assert.equal(receiptJson.verified, true);
  assert.equal(receiptJson.plaintext, true);
  assert.equal(receiptJson.encryption, "none");
  assert.equal(receiptJson.backup, "restore-src");
  assert.equal(receiptJson.target, "restored");
  assert.equal(receiptJson.manifest.path, "manifest.json");
  assert.equal(receiptText.includes(root), false, "receipt must not embed absolute paths");

  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert.equal(receiptJson.files, manifest.files.length);
  for (const entry of manifest.files) {
    const restored = await readFile(path.join(target, ...entry.path.split("/")));
    const digest = createHash("sha256").update(restored).digest("hex");
    assert.equal(digest, entry.sha256, `restored content differs: ${entry.path}`);
  }
});

test("restore into a non-empty target is refused", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db } = await makeFixture(root);
  const out = path.join(root, "backups");
  const backup = run("backup.mjs", ["--db", db, "--out", out, "--name", "occupied-src"]);
  assert.equal(backup.status, 0, backup.stderr);

  const target = path.join(root, "occupied");
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "keep.txt"), "keep");

  const receipt = path.join(root, "occupied.receipt.json");
  const restore = run("restore.mjs", ["--backup", path.join(out, "occupied-src"), "--target", target, "--receipt", receipt]);
  assert.equal(restore.status, 1);
  assert.match(restore.stderr, /not empty/);
  assert.equal(await readFile(path.join(target, "keep.txt"), "utf8"), "keep");
  assert.equal(existsSync(receipt), false);
});

test("backup refuses an existing target and a missing source", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db } = await makeFixture(root);
  const out = path.join(root, "backups");

  const first = run("backup.mjs", ["--db", db, "--out", out, "--name", "fixed"]);
  assert.equal(first.status, 0, first.stderr);

  const again = run("backup.mjs", ["--db", db, "--out", out, "--name", "fixed"]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);

  const missing = run("backup.mjs", ["--db", path.join(root, "nope.db"), "--out", out, "--name", "other"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /database source missing/);
});

test("backup and restore refuse to run without SANCHO_BACKUP_ALLOW_PLAINTEXT=1", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db } = await makeFixture(root);
  const out = path.join(root, "backups");

  const refused = run("backup.mjs", ["--db", db, "--out", out, "--name", "gated"], { allowPlaintext: false });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /SANCHO_BACKUP_ALLOW_PLAINTEXT=1/);
  assert.equal(existsSync(out), false, "refused backup must not create the output directory");

  const made = run("backup.mjs", ["--db", db, "--out", out, "--name", "gated-src"]);
  assert.equal(made.status, 0, made.stderr);
  const target = path.join(root, "gated-target");
  const receipt = path.join(root, "gated.receipt.json");
  const refusedRestore = run(
    "restore.mjs",
    ["--backup", path.join(out, "gated-src"), "--target", target, "--receipt", receipt],
    { allowPlaintext: false },
  );
  assert.equal(refusedRestore.status, 1);
  assert.match(refusedRestore.stderr, /SANCHO_BACKUP_ALLOW_PLAINTEXT=1/);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(receipt), false);
});

test("--dry-run writes nothing for backup, verify, and restore", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, artifacts } = await makeFixture(root);
  const out = path.join(root, "backups");

  const dryBackup = run(
    "backup.mjs",
    ["--db", db, "--artifacts", artifacts, "--out", out, "--name", "planned", "--dry-run"],
    { allowPlaintext: false },
  );
  assert.equal(dryBackup.status, 0, dryBackup.stdout + dryBackup.stderr);
  assert.match(dryBackup.stdout, /dry-run: would write backup to /);
  assert.match(dryBackup.stdout, /dry-run: no files written/);
  assert.equal(existsSync(out), false, "dry-run backup must not create the output directory");

  const made = run("backup.mjs", ["--db", db, "--artifacts", artifacts, "--out", out, "--name", "planned"]);
  assert.equal(made.status, 0, made.stderr);
  const backupDir = path.join(out, "planned");

  const dryVerify = run("verify.mjs", [backupDir, "--dry-run"]);
  assert.equal(dryVerify.status, 0, dryVerify.stdout + dryVerify.stderr);
  assert.match(dryVerify.stdout, /dry-run: read-only verification/);

  const target = path.join(root, "planned-target");
  const receipt = path.join(root, "planned.receipt.json");
  const dryRestore = run(
    "restore.mjs",
    ["--backup", backupDir, "--target", target, "--receipt", receipt, "--dry-run"],
    { allowPlaintext: false },
  );
  assert.equal(dryRestore.status, 0, dryRestore.stdout + dryRestore.stderr);
  assert.match(dryRestore.stdout, /dry-run: would restore /);
  assert.match(dryRestore.stdout, /dry-run: no files written/);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(receipt), false);
});

test("backup honours SANCHO_BACKUP_DIR and records basename-only plaintext manifest", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db } = await makeFixture(root);
  const envOut = path.join(root, "env-backups");

  const backup = run("backup.mjs", ["--db", db, "--name", "envsrc"], {
    env: { SANCHO_BACKUP_DIR: envOut },
  });
  assert.equal(backup.status, 0, backup.stdout + backup.stderr);

  const manifestText = await readFile(path.join(envOut, "envsrc", "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.plaintext, true);
  assert.equal(manifest.encryption, "none");
  assert.equal(manifest.source.db.path, "case.db");
  assert.equal(manifestText.includes(root), false, "manifest must not embed absolute paths");
});

test("tombstone digest is stable and post-deletion report detects a survivor", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const victim = path.join(root, "victim");
  await mkdir(path.join(victim, "sub"), { recursive: true });
  await writeFile(path.join(victim, "a.txt"), "A");
  await writeFile(path.join(victim, "sub", "b.txt"), "B");

  const tombPath = path.join(root, "tombstone.json");
  const tomb = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    victim,
    "--reason",
    "test cleanup",
    "--out",
    tombPath,
    "--by",
    "tester",
  ]);
  assert.equal(tomb.status, 0, tomb.stderr);

  const manifestText = await readFile(tombPath, "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, "sancho.ops.tombstone.v1");
  assert.equal(manifest.entries.length, 2);
  assert.deepEqual(manifest.entries.map((entry) => entry.path), ["a.txt", "sub/b.txt"]);
  assert.equal(manifest.target, "victim", "tombstone target must be a basename only");
  assert.deepEqual(manifest.by, { name: "tester" });
  assert.equal(manifestText.includes(root), false, "tombstone must not embed absolute paths");

  const { digest, ...body } = manifest;
  assert.equal(digest, sha256Text(canonicalJson(body)));
  const reordered = Object.fromEntries(Object.entries(body).reverse());
  assert.equal(sha256Text(canonicalJson(reordered)), digest, "digest must not depend on key order");
  assert.notEqual(sha256Text(canonicalJson({ ...body, reason: "changed" })), digest);

  // The caller deletes one file; the other survives.
  await rm(path.join(victim, "a.txt"));
  const post = run("deletion-evidence.mjs", ["post", "--tombstone", tombPath]);
  assert.equal(post.status, 1);
  assert.equal(post.stdout.includes(root), false, "report must not embed absolute paths");
  const report = JSON.parse(post.stdout);
  assert.equal(report.status, "FAIL");
  assert.equal(report.tombstone.path, "tombstone.json");
  assert.equal(report.tombstone.digestValid, true);
  assert.equal(report.target, "victim");
  assert.deepEqual(report.survivors.map((entry) => entry.path), ["sub/b.txt"]);
  assert.equal(report.survivors[0].state, "unchanged");
  assert.deepEqual(report.missing, ["a.txt"]);

  // After the caller deletes the rest, the report passes.
  await rm(path.join(victim, "sub", "b.txt"));
  const postAgain = run("deletion-evidence.mjs", ["post", "--tombstone", tombPath]);
  assert.equal(postAgain.status, 0, postAgain.stdout);
  assert.equal(JSON.parse(postAgain.stdout).status, "PASS");

  // A new unexpected file in the surviving directory fails the check again.
  await writeFile(path.join(victim, "new.txt"), "new");
  const postUnexpected = run("deletion-evidence.mjs", ["post", "--tombstone", tombPath]);
  assert.equal(postUnexpected.status, 1);
  const unexpectedReport = JSON.parse(postUnexpected.stdout);
  assert.equal(unexpectedReport.status, "FAIL");
  assert.deepEqual(unexpectedReport.unexpected, ["new.txt"]);
});

test("deletion-evidence honours SANCHO_DELETION_* env fallbacks and a post --target override", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const victim = path.join(root, "victim");
  await mkdir(victim, { recursive: true });
  await writeFile(path.join(victim, "a.txt"), "A");
  // Tombstone stored away from the target, so `post` cannot rely on the
  // co-located basename resolution and must use the explicit override.
  const evidenceDir = path.join(root, "evidence");
  await mkdir(evidenceDir, { recursive: true });
  const tombPath = path.join(evidenceDir, "tombstone.json");

  const tomb = run("deletion-evidence.mjs", ["tombstone", "--reason", "env cleanup"], {
    env: { SANCHO_DELETION_TARGET: victim, SANCHO_DELETION_OUT: tombPath },
  });
  assert.equal(tomb.status, 0, tomb.stdout + tomb.stderr);
  const manifestText = await readFile(tombPath, "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.target, "victim");
  assert.deepEqual(manifest.by, { name: "unspecified" }, "no host identity is recorded by default");
  assert.equal(manifestText.includes(root), false, "tombstone must not embed absolute paths");

  const reportPath = path.join(root, "report.json");
  const post = run("deletion-evidence.mjs", ["post", "--target", victim], {
    env: { SANCHO_DELETION_TOMBSTONE: tombPath, SANCHO_DELETION_OUT: reportPath },
  });
  assert.equal(post.status, 1, post.stdout + post.stderr);
  const reportText = await readFile(reportPath, "utf8");
  assert.equal(reportText.includes(root), false, "report must not embed absolute paths");
  const report = JSON.parse(reportText);
  assert.equal(report.tombstone.path, "tombstone.json");
  assert.deepEqual(report.survivors.map((entry) => entry.path), ["a.txt"]);

  await rm(path.join(victim, "a.txt"));
  const postAgain = run("deletion-evidence.mjs", ["post", "--target", victim], {
    env: { SANCHO_DELETION_TOMBSTONE: tombPath },
  });
  assert.equal(postAgain.status, 0, postAgain.stdout + postAgain.stderr);
  assert.equal(JSON.parse(postAgain.stdout).status, "PASS");
});

test("deletion-evidence --dry-run writes nothing and refusals fail closed", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const victim = path.join(root, "victim");
  await mkdir(victim, { recursive: true });
  await writeFile(path.join(victim, "a.txt"), "A");

  const plannedOut = path.join(root, "planned", "tombstone.json");
  const dryTomb = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    victim,
    "--reason",
    "planned cleanup",
    "--out",
    plannedOut,
    "--dry-run",
  ]);
  assert.equal(dryTomb.status, 0, dryTomb.stdout + dryTomb.stderr);
  assert.match(dryTomb.stdout, /dry-run: would write tombstone to /);
  assert.match(dryTomb.stdout, /dry-run: no files written/);
  assert.equal(existsSync(path.join(root, "planned")), false, "dry-run must not create the output directory");

  const tombPath = path.join(root, "tombstone.json");
  const made = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    victim,
    "--reason",
    "real cleanup",
    "--out",
    tombPath,
  ]);
  assert.equal(made.status, 0, made.stderr);

  const again = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    victim,
    "--reason",
    "real cleanup",
    "--out",
    tombPath,
  ]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /refusing to overwrite existing tombstone/);

  const emptyOut = path.join(root, "empty-reason.json");
  const emptyReason = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    victim,
    "--reason",
    "",
    "--out",
    emptyOut,
  ]);
  assert.equal(emptyReason.status, 1);
  assert.match(emptyReason.stderr, /--reason must not be empty/);
  assert.equal(existsSync(emptyOut), false);

  const missing = run("deletion-evidence.mjs", [
    "tombstone",
    "--target",
    path.join(root, "nope"),
    "--reason",
    "cleanup",
    "--out",
    path.join(root, "missing.json"),
  ]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /target missing/);

  const reportPath = path.join(root, "report.json");
  const dryPost = run("deletion-evidence.mjs", ["post", "--tombstone", tombPath, "--out", reportPath, "--dry-run"]);
  assert.equal(dryPost.status, 1, "a surviving file must still fail a dry-run post check");
  assert.equal(JSON.parse(dryPost.stdout).status, "FAIL");
  assert.match(dryPost.stderr, /dry-run: would write report to /);
  assert.match(dryPost.stderr, /dry-run: no files written/);
  assert.equal(existsSync(reportPath), false, "dry-run post must not write the report");

  // Tampering with a tombstone field breaks its digest: even with the target
  // fully deleted, the post check fails closed.
  const manifest = JSON.parse(await readFile(tombPath, "utf8"));
  await writeFile(tombPath, `${JSON.stringify({ ...manifest, reason: "changed" }, null, 2)}\n`);
  await rm(path.join(victim, "a.txt"));
  const postTampered = run("deletion-evidence.mjs", ["post", "--tombstone", tombPath]);
  assert.equal(postTampered.status, 1);
  const tamperedReport = JSON.parse(postTampered.stdout);
  assert.equal(tamperedReport.status, "FAIL");
  assert.equal(tamperedReport.tombstone.digestValid, false);
});

test("pg-drill dry-run is the default and prints the probe plan writing nothing", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const args of [[], ["--dry-run"]]) {
    const dry = runSh(args);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /pg-drill dry-run plan/);
    assert.match(dry.stdout, /RLS isolation/);
    assert.match(dry.stdout, /consent-ledger same-transaction outcome/);
    assert.match(dry.stdout, /receipt chain verify/);
    assert.match(dry.stdout, /set_config\('app\.tenant_id', \$1, true\)/);
    assert.match(dry.stdout, /FROM cases WHERE organization_id = \$1/);
    assert.match(dry.stdout, /FROM consent_events WHERE org_id = \$1 ORDER BY seq ASC/);
    assert.match(dry.stdout, /dry-run: no files written, no container started/);
  }

  // The drill companions' dry-runs likewise write nothing and name only
  // basenames (the temp root must not appear in output).
  const drillDir = path.join(root, "drill");

  const seedDry = run("seed-synthetic.mjs", ["--dry-run"], { env: { SANCHO_PG_DRILL_DIR: drillDir } });
  assert.equal(seedDry.status, 0, seedDry.stdout + seedDry.stderr);
  assert.match(seedDry.stdout, /dry-run: would seed synthetic/);
  assert.match(seedDry.stdout, /seed\.json/);
  assert.match(seedDry.stdout, /receipts\.json/);
  assert.match(seedDry.stdout, /dry-run: no files written/);
  assert.equal(seedDry.stdout.includes(root), false, "seed dry-run output must not embed absolute paths");
  assert.equal(existsSync(drillDir), false, "seed dry-run must not create the workdir");

  const verifyDry = run("verify-synthetic.mjs", ["--dry-run"], { env: { SANCHO_PG_DRILL_DIR: drillDir } });
  assert.equal(verifyDry.status, 0, verifyDry.stdout + verifyDry.stderr);
  assert.match(verifyDry.stdout, /dry-run: read-only probe plan/);
  assert.match(verifyDry.stdout, /RLS isolation/);
  assert.match(verifyDry.stdout, /consent-ledger same-transaction outcome/);
  assert.match(verifyDry.stdout, /receipt chain verify/);
  assert.match(verifyDry.stdout, /probe rls_isolation: SELECT set_config\('app\.tenant_id', \$1, true\)/);
  assert.match(verifyDry.stdout, /probe consent_ledger_same_transaction:/);
  assert.match(verifyDry.stdout, /probe receipt_chain_verify:/);
  assert.match(verifyDry.stdout, /seed file: seed\.json/);
  assert.match(verifyDry.stdout, /dry-run: no files written/);
  assert.equal(verifyDry.stdout.includes(root), false, "verify dry-run output must not embed absolute paths");
  assert.equal(existsSync(drillDir), false, "verify dry-run must not create the workdir");
});

test("pg-drill live and companion refusals fail closed before touching a database", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  const prodDb = runSh([], { env: { SANCHO_PG_DRILL_DB: "production_db" } });
  assert.equal(prodDb.status, 1);
  assert.match(prodDb.stderr, /must contain "test"/);

  const unsafeDb = runSh([], { env: { SANCHO_PG_DRILL_DB: "bad;name_test" } });
  assert.equal(unsafeDb.status, 1);
  assert.match(unsafeDb.stderr, /unsafe identifier/);

  const refusedLive = runSh(["--live"]);
  assert.equal(refusedLive.status, 1);
  assert.match(refusedLive.stderr, /refusing live run without SANCHO_PG_DRILL_ALLOW_LIVE=1/);

  const noPasswords = runSh(["--live"], { env: { SANCHO_PG_DRILL_ALLOW_LIVE: "1" } });
  assert.equal(noPasswords.status, 1);
  assert.match(noPasswords.stderr, /SANCHO_PG_DRILL_PASSWORD.*required/);

  // A supplied password value is never echoed, even when a later refusal fires.
  const canary = "canary-do-not-print";
  const onePassword = runSh(["--live"], {
    env: { SANCHO_PG_DRILL_ALLOW_LIVE: "1", SANCHO_PG_DRILL_PASSWORD: canary },
  });
  assert.equal(onePassword.status, 1);
  assert.match(onePassword.stderr, /SANCHO_PG_DRILL_APP_PASSWORD.*required/);
  assert.equal((onePassword.stdout + onePassword.stderr).includes(canary), false);

  const unknown = runSh(["--bogus"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown argument/);

  const drillDir = path.join(root, "drill");
  const seedNoDir = run("seed-synthetic.mjs", ["--dry-run"]);
  assert.equal(seedNoDir.status, 1);
  assert.match(seedNoDir.stderr, /SANCHO_PG_DRILL_DIR is required/);

  const verifyBadDb = run("verify-synthetic.mjs", ["--dry-run"], {
    env: { SANCHO_PG_DRILL_DIR: drillDir, SANCHO_PG_DRILL_DB: "prod" },
  });
  assert.equal(verifyBadDb.status, 1);
  assert.match(verifyBadDb.stderr, /must contain "test"/);
  assert.equal(existsSync(drillDir), false);

  const verifyLive = run("verify-synthetic.mjs", [], { env: { SANCHO_PG_DRILL_DIR: drillDir } });
  assert.equal(verifyLive.status, 1);
  assert.match(verifyLive.stderr, /SANCHO_DATABASE_URL is required/);

  const seedLive = run("seed-synthetic.mjs", [], { env: { SANCHO_PG_DRILL_DIR: drillDir } });
  assert.equal(seedLive.status, 1);
  assert.match(seedLive.stderr, /SANCHO_DATABASE_URL is required/);
  assert.equal(existsSync(drillDir), false, "refused runs must not create the workdir");
});

test("pg-drill pure chain helpers verify linkage, digests, and ledger correspondence", () => {
  const consentBody = (seq, kind, prevEventHash) => ({
    eventId: `00000000-0000-4000-8000-00000000000${seq}`,
    orgId: "org-a",
    caseId: "case-a",
    kind,
    prevEventHash,
    at: "2026-11-18T10:00:00.000Z",
  });
  const consentEvent = (seq, kind, prevEventHash) => {
    const body = consentBody(seq, kind, prevEventHash);
    return { ...body, hash: sha256Text(canonicalJson(body)) };
  };
  const ev1 = consentEvent(1, "granted", PG_DRILL_GENESIS_HASH);
  const ev2 = consentEvent(2, "withdrawn", ev1.hash);

  assert.equal(verifyConsentChainLinks([ev1, ev2]).valid, true);
  assert.equal(verifyConsentChainLinks([ev1, ev2]).head, ev2.hash);
  assert.equal(verifyConsentChainLinks([]).valid, true, "empty chain verifies as genesis-only");
  assert.equal(verifyConsentChainLinks([{ ...ev2, hash: "f".repeat(64) }]).reason, "prev_hash_mismatch");

  const tampered = { ...ev2, kind: "granted" };
  assert.equal(verifyConsentChainLinks([ev1, tampered]).reason, "hash_mismatch");

  const brokenPrev = consentEvent(2, "withdrawn", PG_DRILL_GENESIS_HASH);
  assert.equal(verifyConsentChainLinks([ev1, brokenPrev]).reason, "prev_hash_mismatch");
  assert.equal(verifyConsentChainLinks([ev1, ev1]).reason, "duplicate_event_id");
  assert.equal(verifyConsentChainLinks([{ eventId: 42 }]).reason, "invalid_event");

  // Same-transaction outcome: events pair 1:1 with stored consent records.
  assert.equal(
    consentLedgerMatchesConsents([ev1, ev2], [{ granted: true }, { granted: false }]).valid,
    true,
  );
  assert.equal(consentLedgerMatchesConsents([ev1, ev2], [{ granted: true }]).valid, false);
  assert.equal(
    consentLedgerMatchesConsents([ev1, ev2], [{ granted: true }, { granted: true }]).valid,
    false,
  );

  const receipt = (/** @type {string} */ id, /** @type {string} */ prev) => {
    const payload = { receipt_id: id, prev_receipt_hash: prev, action: "synthetic_drill_seed", synthetic: true };
    return { ...payload, hash: sha256Text(canonicalJson(payload)) };
  };
  const r1 = receipt("synthetic-drill-receipt-1", PG_DRILL_GENESIS_HASH);
  const r2 = receipt("synthetic-drill-receipt-2", r1.hash);
  assert.equal(verifyReceiptChainLinks([r1, r2]).valid, true);
  assert.equal(verifyReceiptChainLinks([r1, r2]).head, r2.hash);
  assert.equal(verifyReceiptChainLinks([]).valid, true, "empty chain verifies as genesis-only");

  const brokenLink = receipt("synthetic-drill-receipt-2", PG_DRILL_GENESIS_HASH);
  assert.equal(verifyReceiptChainLinks([r1, brokenLink]).reason, "prev_hash_mismatch");

  const tamperedReceipt = { ...r1, action: "changed" };
  assert.equal(verifyReceiptChainLinks([tamperedReceipt]).reason, "hash_mismatch");
  assert.equal(verifyReceiptChainLinks([{ hash: 42 }]).reason, "invalid_receipt");

  // Probe list is the dry-run/live single source: unique ids, bound params.
  const probeIds = PG_DRILL_PROBES.map((probe) => probe.id);
  assert.equal(new Set(probeIds).size, probeIds.length);
  for (const id of ["rls_isolation", "consent_ledger_same_transaction", "receipt_chain_verify"]) {
    assert.equal(probeIds.includes(id), true);
  }
  const allSql = PG_DRILL_PROBES.flatMap((probe) => probe.sql).join("\n");
  assert.match(allSql, /set_config\('app\.tenant_id', \$1, true\)/);
  assert.match(allSql, /ORDER BY seq ASC/);

  // Config guards fail closed on the same rules pg-drill.sh enforces.
  assert.doesNotThrow(() => validatePgDrillConfig(loadPgDrillConfig({})));
  assert.throws(
    () => validatePgDrillConfig(loadPgDrillConfig({ SANCHO_PG_DRILL_DB: "prod" })),
    /must contain "test"/,
  );
  assert.throws(
    () => validatePgDrillConfig(loadPgDrillConfig({ SANCHO_PG_DRILL_DB: "bad;name_test" })),
    /unsafe db identifier/,
  );
  assert.throws(
    () => validatePgDrillConfig(loadPgDrillConfig({ SANCHO_PG_DRILL_PORT: "abc" })),
    /must be numeric/,
  );
  assert.throws(
    () => validatePgDrillConfig(loadPgDrillConfig({ SANCHO_PG_DRILL_PORT: "70000" })),
    /between 1 and 65535/,
  );
});

test("kms-drill dry-run is the default, prints the probe plan, and refuses production env", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const args of [[], ["--dry-run"]]) {
    const dry = run("kms-rotation-drill.mjs", args);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /kms-rotation-drill dry-run plan/);
    assert.match(dry.stdout, /envelope_round_trip/);
    assert.match(dry.stdout, /retired_key_decrypt_only/);
    assert.match(dry.stdout, /new_writes_under_primary/);
    assert.match(dry.stdout, /wrong_key_refusal/);
    assert.match(dry.stdout, /boot_probe_failure/);
    assert.match(dry.stdout, /dry-run: no files written/);
    assert.equal(dry.stdout.includes(root), false, "kms dry-run output must not embed absolute paths");
  }

  const help = run("kms-rotation-drill.mjs", ["--help"]);
  assert.equal(help.status, 0, help.stdout + help.stderr);
  assert.match(help.stdout, /SANCHO_KMS_DRILL_ALLOW_LIVE=1/);

  // The dev file provider is dev/test-only: a production env is refused in
  // dry-run too, before any plan is blessed.
  const prod = run("kms-rotation-drill.mjs", ["--dry-run"], { env: { NODE_ENV: "production" } });
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /refusing dev-file KMS drill with NODE_ENV=production/);
  assert.equal(prod.stdout.includes("dry-run plan"), false);

  const both = run("kms-rotation-drill.mjs", ["--live", "--dry-run"], {
    env: { SANCHO_KMS_DRILL_ALLOW_LIVE: "1" },
  });
  assert.equal(both.status, 1);
  assert.match(both.stderr, /only one of --live \/ --dry-run/);

  const unknown = run("kms-rotation-drill.mjs", ["--bogus"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown option --bogus/);
});

test("kms-drill live refusals fail closed before generating keys", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  const refusedLive = run("kms-rotation-drill.mjs", ["--live"]);
  assert.equal(refusedLive.status, 1);
  assert.match(refusedLive.stderr, /refusing live run without SANCHO_KMS_DRILL_ALLOW_LIVE=1/);
  assert.equal(refusedLive.stdout.includes("PASS"), false, "refused live run must emit no probe PASS lines");

  const prodLive = run("kms-rotation-drill.mjs", ["--live"], {
    env: { SANCHO_KMS_DRILL_ALLOW_LIVE: "1", NODE_ENV: "production" },
  });
  assert.equal(prodLive.status, 1);
  assert.match(prodLive.stderr, /NODE_ENV=production/);

  // With the gate set, the next fail-closed step is the built-dist check:
  // on this base the dev-KMS provider dist has not landed, so the drill
  // refuses naming it before creating any temp dir or key file. If a
  // future build provides the dist, a gated live run may instead proceed
  // (its exit is then 0 with probe PASS lines, or 1 on a probe FAIL) —
  // assert only that it never succeeds silently without the probes.
  const gated = run("kms-rotation-drill.mjs", ["--live"], {
    env: { SANCHO_KMS_DRILL_ALLOW_LIVE: "1" },
  });
  const distFile = path.join(HERE, "..", "..", "apps", "api", "dist", "crypto", "dev-kms-provider.js");
  if (!existsSync(distFile)) {
    assert.equal(gated.status, 1);
    assert.match(gated.stderr, /built dist missing \(.*dev-kms-provider\.js/);
    assert.equal(gated.stdout.includes("PASS"), false);
  } else {
    assert.match(gated.stdout + gated.stderr, /envelope_round_trip|FAIL|OK/);
  }
});

test("kms-drill pure config helpers refuse production and name every probe", () => {
  assert.deepEqual(KMS_DRILL_PROBES, [
    "envelope_round_trip",
    "retired_key_decrypt_only",
    "new_writes_under_primary",
    "wrong_key_refusal",
    "boot_probe_failure",
  ]);
  const plan = kmsDrillPlan(loadKmsDrillConfig({})).join("\n");
  for (const id of KMS_DRILL_PROBES) {
    assert.match(plan, new RegExp(id), `plan must name probe ${id}`);
  }
  assert.doesNotThrow(() => validateKmsDrillConfig(loadKmsDrillConfig({})));
  assert.doesNotThrow(() => validateKmsDrillConfig(loadKmsDrillConfig({ NODE_ENV: "development" })));
  assert.throws(
    () => validateKmsDrillConfig(loadKmsDrillConfig({ NODE_ENV: "production" })),
    /dev-file KMS drill with NODE_ENV=production/,
  );
  const defaults = loadKmsDrillConfig({});
  assert.equal(defaults.allowLive, false);
  assert.equal(defaults.keyFile, undefined);
  assert.equal(loadKmsDrillConfig({ SANCHO_KMS_DRILL_ALLOW_LIVE: "1" }).allowLive, true);
  assert.equal(loadKmsDrillConfig({ SANCHO_KMS_DRILL_ALLOW_LIVE: "yes" }).allowLive, false);
});

const REHEARSAL_DUMMY_COMPOSE_ENV = {
  // Synthetic CI-style dummies only: the rehearsal supplies no secrets, so
  // the compose stage can render only when the operator/CI environment
  // provides these names. Values are never printed (render is discarded).
  POSTGRES_PASSWORD: "dummy-postgres-password-for-compose-render",
  POSTGRES_APP_PASSWORD: "dummy-app-password-for-compose-render",
  AUTH_JWT_SECRET: "dummy-jwt-secret-for-compose-render-only",
  WEB_ORIGIN: "http://localhost:4000",
};

function dockerComposeAvailable() {
  const probe = spawnSync("docker", ["compose", "version"], { encoding: "utf8" });
  return probe.status === 0;
}

test("rehearsal dry-run orchestrates all four stages and writes no artifacts", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db } = await makeFixture(root);
  const victim = path.join(root, "victim");
  await mkdir(victim, { recursive: true });
  await writeFile(path.join(victim, "a.txt"), "A");

  const tombOut = path.join(root, "rehearsal-tombstone.json");
  const backupOut = path.join(root, "rehearsal-backups");
  const env = {
    ...REHEARSAL_DUMMY_COMPOSE_ENV,
    SANCHO_BACKUP_DB: db,
    SANCHO_BACKUP_DIR: backupOut,
    SANCHO_DELETION_TARGET: victim,
    SANCHO_DELETION_OUT: tombOut,
  };

  for (const args of [[], ["--dry-run"]]) {
    const dry = runShell("sovereign-rehearsal.sh", args, { env });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    if (dockerComposeAvailable()) {
      assert.match(dry.stdout, /PASS compose-config/);
    } else {
      assert.match(dry.stdout, /SKIP compose-config.*docker not available/);
    }
    assert.match(dry.stdout, /PASS pg-drill \(dry-run/);
    assert.match(dry.stdout, /PASS backup \(dry-run/);
    assert.match(dry.stdout, /PASS deletion-evidence \(dry-run/);
    assert.match(dry.stdout, /SKIP pg-drill-live .*SANCHO_REHEARSAL_ALLOW_LIVE=1/);
    assert.match(dry.stdout, /SKIP backup-live /);
    assert.match(dry.stdout, /SKIP deletion-evidence-live /);
    assert.match(dry.stdout, /rehearsal: \d+ passed, 0 failed, \d+ skipped \(mode=dry\)/);
    assert.match(dry.stdout, /rehearsal: PASS/);
    assert.equal(existsSync(tombOut), false, "dry-run rehearsal must not write a tombstone");
    assert.equal(existsSync(backupOut), false, "dry-run rehearsal must not create the backup dir");
    assert.equal(await readFile(path.join(victim, "a.txt"), "utf8"), "A", "deletion target must be untouched");

    // Stage order is the contract: config -> pg-drill -> backup ->
    // deletion-evidence, each reported before the next starts.
    const order = ["compose-config", "pg-drill", "backup", "deletion-evidence"].map((stage) =>
      dry.stdout.indexOf(`PASS ${stage}`),
    );
    assert.ok(order.every((idx) => idx >= 0), "every dry stage must PASS");
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "stages must run in contract order");

    // No secret env value and no absolute fixture path may leak into the
    // rehearsal output (rendered compose output is discarded on success).
    for (const value of Object.values(REHEARSAL_DUMMY_COMPOSE_ENV)) {
      assert.equal(dry.stdout.includes(value), false, "rehearsal output must not contain a secret env value");
      assert.equal(dry.stderr.includes(value), false, "rehearsal stderr must not contain a secret env value");
    }
    assert.equal(dry.stdout.includes(root), false, "rehearsal output must not embed the fixture path");
  }
});

test("rehearsal fail-closed: missing inputs FAIL, live without the gate is refused", async (t) => {
  const root = await makeRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  // No stage inputs and no compose env: each missing input is a FAIL naming
  // its variable (compose fails closed naming the required vars itself).
  const bare = runShell("sovereign-rehearsal.sh", []);
  assert.equal(bare.status, 1);
  assert.match(bare.stdout, /FAIL backup .*SANCHO_BACKUP_DB unset/);
  assert.match(bare.stdout, /FAIL deletion-evidence .*SANCHO_DELETION_TARGET unset/);
  assert.match(bare.stdout, /SKIP pg-drill-live /);
  assert.match(bare.stdout + bare.stderr, /rehearsal: FAIL/);

  // A non-test drill database surfaces through the delegated pg-drill stage.
  const badPg = runShell("sovereign-rehearsal.sh", [], {
    env: { SANCHO_PG_DRILL_DB: "production_db" },
  });
  assert.equal(badPg.status, 1);
  assert.match(badPg.stdout, /FAIL pg-drill /);
  assert.match(badPg.stdout, /must contain "test"/);

  const refusedLive = runShell("sovereign-rehearsal.sh", ["--live"]);
  assert.equal(refusedLive.status, 1);
  assert.match(refusedLive.stderr, /refusing live run without SANCHO_REHEARSAL_ALLOW_LIVE=1/);
  assert.equal(refusedLive.stdout.includes("PASS pg-drill"), false, "refused live run must not start any stage");

  // Gated live, but every delegated stage's own gate/input is absent: each
  // live stage FAILs closed before writing or starting anything. The
  // deletion target is set here so the stage reaches its live-mode
  // SANCHO_DELETION_OUT requirement instead of the target check.
  const liveVictim = path.join(root, "live-victim");
  await mkdir(liveVictim, { recursive: true });
  await writeFile(path.join(liveVictim, "a.txt"), "A");
  const gatedLive = runShell("sovereign-rehearsal.sh", ["--live"], {
    allowPlaintext: false,
    env: { SANCHO_REHEARSAL_ALLOW_LIVE: "1", SANCHO_DELETION_TARGET: liveVictim },
  });
  assert.equal(gatedLive.status, 1, gatedLive.stdout + gatedLive.stderr);
  assert.match(gatedLive.stdout, /FAIL pg-drill \(live:/);
  assert.match(gatedLive.stdout, /SANCHO_PG_DRILL_ALLOW_LIVE=1/);
  assert.match(gatedLive.stdout, /FAIL backup .*SANCHO_BACKUP_DB unset/);
  assert.match(gatedLive.stdout, /FAIL deletion-evidence .*SANCHO_DELETION_OUT unset/);
  assert.match(gatedLive.stdout + gatedLive.stderr, /rehearsal: FAIL/);

  const unknown = runShell("sovereign-rehearsal.sh", ["--bogus"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown argument/);
});

function runCompose(args, options = {}) {
  // Config renders only — never up/build/run. Synthetic dummy env comes
  // from REHEARSAL_DUMMY_COMPOSE_ENV (labelled dummies, test-only).
  return spawnSync("docker", ["compose", ...args], {
    encoding: "utf8",
    env: envFor(options),
    cwd: path.join(HERE, "..", ".."),
  });
}

test("sovereign mock profile is opt-in: defaults render 2, profiles render 3, demo renders 1", (t) => {
  if (!dockerComposeAvailable()) {
    t.skip("docker compose not available");
    return;
  }
  const dummy = { ...REHEARSAL_DUMMY_COMPOSE_ENV };
  const servicesOf = (result) =>
    result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .sort();

  // Empty env fails closed, naming the required vars (names only).
  const empty = runCompose(["-f", "docker-compose.sovereign.yml", "config", "-q"]);
  assert.equal(empty.status, 1, "sovereign compose with empty env must fail closed");
  for (const name of ["POSTGRES_PASSWORD", "POSTGRES_APP_PASSWORD", "AUTH_JWT_SECRET", "WEB_ORIGIN"]) {
    assert.match(empty.stderr + empty.stdout, new RegExp(name), `empty-env error must name ${name}`);
  }

  // Default sovereign render: exactly the two always-on services.
  const sovereignDefault = runCompose(["-f", "docker-compose.sovereign.yml", "config", "--services"], {
    env: dummy,
  });
  assert.equal(sovereignDefault.status, 0, "sovereign default render must succeed with dummy env");
  assert.deepEqual(servicesOf(sovereignDefault), ["sancho", "sancho-postgres"]);

  // Demo compose unchanged: exactly one service.
  const demo = runCompose(["-f", "docker-compose.yml", "config", "--services"], { env: dummy });
  assert.equal(demo.status, 0, "demo render must succeed");
  assert.deepEqual(servicesOf(demo), ["sancho"]);

  // Both profile spellings enable the mock; -q renders exit 0 either way.
  for (const profile of ["mock-inference", "mock"]) {
    const withProfile = runCompose(
      ["-f", "docker-compose.sovereign.yml", "--profile", profile, "config", "--services"],
      { env: dummy },
    );
    assert.equal(withProfile.status, 0, `render with --profile ${profile} must succeed`);
    assert.deepEqual(servicesOf(withProfile), ["sancho", "sancho-inference-mock", "sancho-postgres"]);
    const quiet = runCompose(["-f", "docker-compose.sovereign.yml", "--profile", profile, "config", "-q"], {
      env: dummy,
    });
    assert.equal(quiet.status, 0, `config -q with --profile ${profile} must exit 0`);
  }

  // Rendered defaults never point at the mock. (The render embeds the
  // synthetic dummy values by construction; assert substrings only and
  // never print the render.)
  const defaultRender = runCompose(["-f", "docker-compose.sovereign.yml", "config"], { env: dummy });
  assert.equal(defaultRender.status, 0);
  assert.match(defaultRender.stdout, /PROVIDER_MODE: sarvam/);
  assert.match(defaultRender.stdout, /WHISPER_API_URL: ""/);
  assert.equal(defaultRender.stdout.includes("sancho-inference-mock:"), false);

  // Explicit mock wiring renders the labelled reply, loopback publish,
  // and the operator-set whisper seam — still config only, no request.
  const mockRender = runCompose(["-f", "docker-compose.sovereign.yml", "--profile", "mock-inference", "config"], {
    env: {
      ...dummy,
      PROVIDER_MODE: "whisper",
      WHISPER_API_URL: "http://sancho-inference-mock:8000/v1/audio/transcriptions",
    },
  });
  assert.equal(mockRender.status, 0);
  assert.match(mockRender.stdout, /MOCK transcription \(sancho-inference-mock\)/);
  assert.match(mockRender.stdout, /host_ip: 127\.0\.0\.1/);
  assert.match(
    mockRender.stdout,
    /WHISPER_API_URL: http:\/\/sancho-inference-mock:8000\/v1\/audio\/transcriptions/,
  );
  assert.match(mockRender.stdout, /PROVIDER_MODE: whisper/);
});
