#!/usr/bin/env node
/**
 * Verify a backup folder against its manifest.json.
 *
 * Usage:
 *   node scripts/ops/verify.mjs <backup-dir> [--dry-run]
 *   node scripts/ops/verify.mjs --backup <backup-dir> [--dry-run]
 *
 * Verification is read-only (hashes only, writes nothing), so --dry-run is
 * accepted for symmetry with backup/restore and needs no acknowledgement.
 * No secret env vars are read.
 *
 * Checks presence, regular-file type, exact size and SHA-256 for every manifest
 * entry, and rejects extra files, duplicate entries and inconsistent totals.
 * Prints PASS/FAIL per file plus a summary. Exit code 1 on any mismatch.
 */
import path from "node:path";
import { formatBytes, parseCli, verifyBackup } from "./lib.mjs";

const USAGE = "usage: node scripts/ops/verify.mjs <backup-dir> [--dry-run]";

try {
  const args = parseCli(process.argv.slice(2), { options: ["backup"], flags: ["help", "dry-run"] });
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const value = typeof args.backup === "string" ? args.backup : args._[0];
  if (typeof value !== "string") {
    throw new Error(USAGE);
  }

  const result = await verifyBackup(path.resolve(value));
  if (args["dry-run"] === true) {
    console.log("dry-run: read-only verification; nothing written");
  }
  let passed = 0;
  let failed = 0;
  let bytes = 0;
  for (const entry of result.results) {
    if (entry.status === "PASS") {
      passed += 1;
      bytes += entry.size ?? 0;
      console.log(`PASS ${entry.path} (${entry.size} bytes)`);
    } else {
      failed += 1;
      console.log(`FAIL ${entry.path}: ${entry.reason}`);
    }
  }
  for (const extra of result.extras) {
    console.log(`FAIL ${extra}: not in manifest`);
  }
  for (const problem of result.manifestErrors) {
    console.log(`FAIL manifest: ${problem}`);
  }
  console.log(
    `Summary: ${passed} passed, ${failed} failed, ${result.extras.length} extra, ` +
      `${result.manifest.files.length} entries, ${formatBytes(bytes)} verified`,
  );
  console.log(result.ok ? "PASS" : "FAIL");
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
