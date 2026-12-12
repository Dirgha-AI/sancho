#!/usr/bin/env node
/**
 * Restore a verified backup into an empty target directory.
 *
 * Usage:
 *   node scripts/ops/restore.mjs --backup <backup-dir> --target <empty-dir>
 *        [--receipt <receipt.json>] [--dry-run]
 *
 * A real run requires SANCHO_BACKUP_ALLOW_PLAINTEXT=1 (fail closed): restored
 * files are plaintext copies, matching the plaintext backup subset (no
 * backup-encryption wrapper yet). --dry-run verifies and prints the plan
 * without writing anything and needs no acknowledgement. No secret env vars
 * are read; env values are never printed. Receipt backup/target fields are
 * basenames only (no absolute workstation paths in the artifact).
 *
 * The backup is verified against its manifest first; a single mismatch aborts
 * the restore. The target must not exist or be an empty directory. Every file
 * is copied with exclusive-create semantics (never overwriting) and re-hashed
 * after copy. On success a restore receipt containing the manifest digest is
 * written (default: <target>.restore-receipt.json next to the target).
 */
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import {
  RESTORE_RECEIPT_SCHEMA,
  formatBytes,
  isoNow,
  parseCli,
  pathExists,
  requirePlaintextAcknowledgement,
  safeJoin,
  sha256File,
  verifyBackup,
  writeJsonExclusive,
} from "./lib.mjs";

const USAGE =
  "usage: node scripts/ops/restore.mjs --backup <backup-dir> --target <empty-dir> [--receipt <receipt.json>] [--dry-run]";

try {
  const args = parseCli(process.argv.slice(2), {
    options: ["backup", "target", "receipt"],
    flags: ["help", "dry-run"],
  });
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (typeof args.backup !== "string" || typeof args.target !== "string") {
    throw new Error(USAGE);
  }
  const dryRun = args["dry-run"] === true;
  if (!dryRun) {
    requirePlaintextAcknowledgement(process.env, "restore");
  }

  const backupDir = path.resolve(args.backup);
  const target = path.resolve(args.target);
  const receiptPath =
    typeof args.receipt === "string"
      ? path.resolve(args.receipt)
      : path.join(path.dirname(target), `${path.basename(target)}.restore-receipt.json`);

  const result = await verifyBackup(backupDir);
  if (!result.ok) {
    console.error("Refusing to restore: backup failed verification");
    for (const entry of result.results.filter((item) => item.status === "FAIL").slice(0, 10)) {
      console.error(`  FAIL ${entry.path}: ${entry.reason}`);
    }
    for (const extra of result.extras.slice(0, 10)) {
      console.error(`  FAIL ${extra}: not in manifest`);
    }
    for (const problem of result.manifestErrors.slice(0, 10)) {
      console.error(`  FAIL manifest: ${problem}`);
    }
    process.exitCode = 1;
  } else if (dryRun) {
    if (await pathExists(target)) {
      const info = await lstat(target);
      if (!info.isDirectory()) {
        throw new Error(`target exists and is not a directory: ${target}`);
      }
      const existing = await readdir(target);
      if (existing.length > 0) {
        throw new Error(`refusing to restore: target is not empty (${existing.length} entries): ${target}`);
      }
    }
    if (await pathExists(receiptPath)) {
      throw new Error(`refusing to overwrite existing receipt: ${receiptPath}`);
    }
    console.log(
      `dry-run: would restore ${result.manifest.files.length} files ` +
        `(${formatBytes(result.manifest.totals?.bytes ?? 0)}) to ${target}`,
    );
    console.log(`dry-run: would write receipt ${receiptPath}`);
    console.log("dry-run: no files written");
  } else {
    if (await pathExists(target)) {
      const info = await lstat(target);
      if (!info.isDirectory()) {
        throw new Error(`target exists and is not a directory: ${target}`);
      }
      const existing = await readdir(target);
      if (existing.length > 0) {
        throw new Error(`refusing to restore: target is not empty (${existing.length} entries): ${target}`);
      }
    } else {
      await mkdir(target, { recursive: true });
    }
    if (await pathExists(receiptPath)) {
      throw new Error(`refusing to overwrite existing receipt: ${receiptPath}`);
    }

    for (const entry of result.manifest.files) {
      const source = safeJoin(backupDir, entry.path);
      const destination = safeJoin(target, entry.path);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
      const digest = await sha256File(destination);
      if (digest !== entry.sha256) {
        throw new Error(`restored file failed hash check: ${entry.path}`);
      }
    }
    for (const dir of result.manifest.directories ?? []) {
      await mkdir(safeJoin(target, dir), { recursive: true });
    }

    const receipt = {
      schema: RESTORE_RECEIPT_SCHEMA,
      restoredAt: isoNow(),
      generator: "scripts/ops/restore.mjs",
      plaintext: true,
      encryption: "none",
      backup: path.basename(backupDir),
      target: path.basename(target),
      manifest: {
        path: path.basename(result.manifestPath),
        size: result.manifestSize,
        sha256: result.manifestSha256,
      },
      totals: result.manifest.totals,
      files: result.manifest.files.length,
      verified: true,
    };
    await writeJsonExclusive(receiptPath, receipt);

    console.log(`Restore complete: ${target}`);
    console.log("  encryption: none (plaintext files restored)");
    console.log(
      `  files: ${receipt.files} (${formatBytes(receipt.totals?.bytes ?? 0)})`,
    );
    console.log(`  manifest sha256: ${result.manifestSha256}`);
    console.log(`  receipt: ${receiptPath}`);
  }
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
