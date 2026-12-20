#!/usr/bin/env node
/**
 * Terminology licence gate CLI.
 *
 * Usage: node scripts/terminology-licence-gate.mjs [--root <dir>]
 * Exits 1 when bundled terminology content lacks licence/attribution metadata,
 * is not an allowed clean-room fixture, or exceeds the register's cap.
 */
import { fileURLToPath } from "node:url";
import { runGate } from "./lib/terminology-licence-gate.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const rootFlagIndex = process.argv.indexOf("--root");
const root = rootFlagIndex >= 0 && process.argv[rootFlagIndex + 1] ? process.argv[rootFlagIndex + 1] : repoRoot;

const { problems, filesChecked } = runGate(root);

if (problems.length > 0) {
  for (const problem of problems) {
    console.error(problem);
  }
  console.error(`terminology licence gate failed: ${problems.length} problem(s)`);
  process.exitCode = 1;
} else {
  console.log(`terminology licence gate ok: ${filesChecked.length} content file(s) checked against the licence register`);
}
