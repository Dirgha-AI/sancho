#!/usr/bin/env node
/**
 * Sovereign backup / restore / deletion drill (SA14).
 *
 * One command that proves the operator drill end to end on a synthetic
 * fixture (never real data):
 *   fixture   create a fixture case DB + artifacts (SQLite when the
 *             sqlite3 CLI is available, a marker file otherwise)
 *   backup    scripts/ops/backup.mjs -> manifest-sealed backup
 *   verify    scripts/ops/verify.mjs -> every digest matches
 *   restore   scripts/ops/restore.mjs -> empty target + receipt
 *   integrity restored files hash-match the source; a SQLite DB also
 *             passes PRAGMA integrity_check
 *   deletion  tombstone -> delete subject data -> post report PASS
 *             (with a negative control: the pre-delete post report FAILs)
 *   tamper    a modified backup fails verification and restore refuses it
 *
 * Writes a JSON receipt (basenames only, no absolute paths) and exits
 * non-zero if any stage fails.
 *
 * Usage: node scripts/ops/sovereign-drill.mjs [--fixture <dir>] [--work <dir>]
 *        [--out <receipt.json>] [--json] [--keep]
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const BACKUP = path.join(HERE, "backup.mjs");
const VERIFY = path.join(HERE, "verify.mjs");
const RESTORE = path.join(HERE, "restore.mjs");
const DELETION = path.join(HERE, "deletion-evidence.mjs");

export const DRILL_SCHEMA = "sancho.sovereign-drill.v1";

function hasCommand(command, args) {
  return spawnSync(command, args, { encoding: "utf8" }).status === 0;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function runNode(script, args, env) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function listFiles(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...listFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

function sanitize(text, workDir) {
  return text.split(workDir).join("<work>").trim().split(/\r?\n/)[0] ?? "";
}

function fixtureDb(file) {
  if (hasCommand("sqlite3", ["--version"])) {
    const created = spawnSync(
      "sqlite3",
      [file, "CREATE TABLE subject (id TEXT PRIMARY KEY, note TEXT); INSERT INTO subject VALUES ('s1','synthetic');"],
      { encoding: "utf8" },
    );
    if (created.status === 0) return "sqlite";
  }
  writeFileSync(file, "synthetic-case-db\n");
  return "marker";
}

function collectTargets(fixtureDir, restoredDir) {
  const pairs = [];
  const dbRel = "case.db";
  if (existsSync(path.join(fixtureDir, dbRel))) {
    pairs.push({ source: path.join(fixtureDir, dbRel), restored: path.join(restoredDir, "db", dbRel) });
  }
  const artifacts = path.join(fixtureDir, "artifacts");
  for (const rel of listFiles(artifacts)) {
    pairs.push({ source: path.join(artifacts, rel), restored: path.join(restoredDir, "artifacts", rel) });
  }
  return pairs;
}

/**
 * Runs the drill. Returns the receipt object; never throws for a failed
 * stage (failures are recorded and reported through the exit code).
 */
export function runDrill(options = {}) {
  const stages = [];
  const record = (id, status, detail) => stages.push({ id, status, detail });
  const workRoot = options.workDir ?? mkdtempSync(path.join(tmpdir(), "sancho-drill-"));
  mkdirSync(workRoot, { recursive: true });
  const work = mkdtempSync(path.join(workRoot, "run-"));
  const env = { ...process.env, SANCHO_BACKUP_ALLOW_PLAINTEXT: "1" };

  try {
    // fixture ------------------------------------------------------------
    const fixture = options.fixtureDir ?? path.join(work, "fixture");
    let dbKind = "provided";
    if (options.fixtureDir === undefined) {
      mkdirSync(path.join(fixture, "artifacts", "reports"), { recursive: true });
      dbKind = fixtureDb(path.join(fixture, "case.db"));
      writeFileSync(path.join(fixture, "artifacts", "alpha.txt"), "alpha\n");
      writeFileSync(path.join(fixture, "artifacts", "reports", "beta.bin"), Buffer.from([0, 1, 2, 3, 255]));
    }
    record("fixture", existsSync(path.join(fixture, "case.db")) ? "PASS" : "FAIL", `case.db (${dbKind})`);

    // backup -------------------------------------------------------------
    const backupOut = path.join(work, "backups");
    const backup = runNode(
      BACKUP,
      ["--db", path.join(fixture, "case.db"), "--artifacts", path.join(fixture, "artifacts"), "--out", backupOut, "--name", "drill"],
      env,
    );
    const backupDir = path.join(backupOut, "drill");
    record("backup", backup.status === 0 && existsSync(path.join(backupDir, "manifest.json")) ? "PASS" : "FAIL", sanitize(backup.stderr || backup.stdout, work));

    // verify -------------------------------------------------------------
    const verify = runNode(VERIFY, [backupDir], env);
    const verifySummary = /Summary:\s*(\d+) passed,\s*(\d+) failed/.exec(verify.stdout);
    record(
      "verify",
      verify.status === 0 && verifySummary !== null && verifySummary[2] === "0" ? "PASS" : "FAIL",
      verifySummary === null ? sanitize(verify.stdout || verify.stderr, work) : `${verifySummary[1]} passed, ${verifySummary[2]} failed`,
    );

    // restore ------------------------------------------------------------
    const restored = path.join(work, "restored");
    const receiptPath = path.join(work, "restored.receipt.json");
    const restore = runNode(RESTORE, ["--backup", backupDir, "--target", restored, "--receipt", receiptPath], env);
    let restoreReceipt = null;
    try {
      restoreReceipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    } catch {
      restoreReceipt = null;
    }
    record(
      "restore",
      restore.status === 0 && restoreReceipt?.verified === true ? "PASS" : "FAIL",
      restoreReceipt === null
        ? sanitize(restore.stderr || restore.stdout, work)
        : `verified=${restoreReceipt.verified} files=${restoreReceipt.files}`,
    );

    // integrity ----------------------------------------------------------
    const pairs = collectTargets(fixture, restored);
    const mismatched = pairs.filter((pair) => !existsSync(pair.restored) || sha256File(pair.source) !== sha256File(pair.restored));
    let sqliteNote = "not a sqlite file";
    const restoredDb = path.join(restored, "db", "case.db");
    if (existsSync(restoredDb) && readFileSync(restoredDb).subarray(0, 16).toString() === "SQLite format 3\u0000") {
      if (hasCommand("sqlite3", ["--version"])) {
        const check = spawnSync("sqlite3", [restoredDb, "PRAGMA integrity_check;"], { encoding: "utf8" });
        const rows = spawnSync("sqlite3", [restoredDb, "SELECT count(*) FROM subject;"], { encoding: "utf8" });
        sqliteNote = `integrity_check=${(check.stdout ?? "").trim()} rows=${(rows.stdout ?? "").trim()}`;
        if (check.status !== 0 || (check.stdout ?? "").trim() !== "ok" || rows.status !== 0) mismatched.push({ restored: "sqlite-integrity" });
      } else {
        sqliteNote = "sqlite3 CLI absent; hash check only";
      }
    }
    record("integrity", mismatched.length === 0 ? "PASS" : "FAIL", `${pairs.length} files hash-compared; ${sqliteNote}`);

    // deletion -----------------------------------------------------------
    const subject = path.join(work, "subject");
    mkdirSync(path.join(subject, "nested"), { recursive: true });
    writeFileSync(path.join(subject, "note.txt"), "synthetic subject data\n");
    writeFileSync(path.join(subject, "nested", "scan.txt"), "synthetic nested data\n");
    const evidence = path.join(work, "evidence");
    mkdirSync(evidence, { recursive: true });
    const tombstone = path.join(evidence, "tombstone.json");
    const tomb = runNode(DELETION, ["tombstone", "--target", subject, "--reason", "subject_request", "--out", tombstone], env);
    const beforeDelete = runNode(DELETION, ["post", "--tombstone", tombstone, "--target", subject], env);
    rmSync(subject, { recursive: true, force: true });
    const deletionReport = path.join(evidence, "deletion-report.json");
    const afterDelete = runNode(
      DELETION,
      ["post", "--tombstone", tombstone, "--target", subject, "--out", deletionReport],
      env,
    );
    let report = null;
    try {
      report = JSON.parse(readFileSync(deletionReport, "utf8"));
    } catch {
      report = null;
    }
    record(
      "deletion",
      tomb.status === 0 && beforeDelete.status === 1 && afterDelete.status === 0 && report?.status === "PASS" && !existsSync(subject)
        ? "PASS"
        : "FAIL",
      `negative-control=${beforeDelete.status === 1 ? "FAIL as expected" : "unexpected"}; post-delete=${report?.status ?? "missing"}; subject-present=${existsSync(subject)}`,
    );

    // tamper -------------------------------------------------------------
    const tampered = path.join(work, "tampered");
    cpSync(backupDir, tampered, { recursive: true });
    const tamperTarget = path.join(tampered, "db", "case.db");
    if (existsSync(tamperTarget)) writeFileSync(tamperTarget, `tampered-${readFileSync(tamperTarget, "utf8")}`);
    const tamperedVerify = runNode(VERIFY, [tampered], env);
    const tamperedTarget = path.join(work, "tampered-restore");
    const tamperedRestore = runNode(
      RESTORE,
      ["--backup", tampered, "--target", tamperedTarget, "--receipt", path.join(work, "tampered.receipt.json")],
      env,
    );
    record(
      "tamper",
      tamperedVerify.status === 1 && tamperedRestore.status === 1 && !existsSync(tamperedTarget) ? "PASS" : "FAIL",
      `verify-exit=${tamperedVerify.status}; restore-exit=${tamperedRestore.status}; target-created=${existsSync(tamperedTarget)}`,
    );

    const passed = stages.filter((stage) => stage.status === "PASS").length;
    const receipt = {
      schema: DRILL_SCHEMA,
      generatedAt: new Date().toISOString(),
      fixture: path.basename(fixture),
      stages,
      summary: { passed, failed: stages.length - passed, total: stages.length },
      ok: stages.every((stage) => stage.status === "PASS"),
    };
    const outPath = options.outPath ?? path.join(work, "drill-receipt.json");
    writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`);
    if (options.keep) {
      // Prefer the caller's receipt path; otherwise publish inside the kept work dir.
      receipt.receiptPath = path.basename(outPath);
    }
    return { receipt, workDir: work };
  } finally {
    if (!options.keep) rmSync(work, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const usage =
    "usage: node scripts/ops/sovereign-drill.mjs [--fixture <dir>] [--work <dir>] [--out <receipt.json>] [--json] [--keep]";
  const args = process.argv.slice(2);
  const options = {};
  let json = false;
  let usageError = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--fixture" || arg === "--work" || arg === "--out") {
      const value = args[index + 1];
      index += 1;
      if (value === undefined) usageError = true;
      else if (arg === "--fixture") options.fixtureDir = value;
      else if (arg === "--work") options.workDir = value;
      else options.outPath = value;
    } else if (arg === "--json") json = true;
    else if (arg === "--keep") options.keep = true;
    else if (arg !== "--help" && arg !== "-h") usageError = true;
  }
  if (usageError) {
    console.error(usage);
    process.exitCode = 2;
  } else if (!args.includes("--help") && !args.includes("-h")) {
    const { receipt } = runDrill(options);
    if (json) {
      console.log(JSON.stringify(receipt, null, 2));
    } else {
      for (const stage of receipt.stages) console.log(`${stage.status} ${stage.id}: ${stage.detail}`);
      console.log(`sovereign-drill: ${receipt.summary.passed}/${receipt.summary.total} stages passed`);
    }
    if (!receipt.ok) process.exitCode = 1;
  }
}
