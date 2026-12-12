#!/usr/bin/env node
/**
 * Record evidence around a deletion the caller performs. This script never
 * deletes data itself: it hashes files and reports only.
 *
 * Usage:
 *   node scripts/ops/deletion-evidence.mjs tombstone \
 *        --target <file-or-dir> --reason <text> --out <tombstone.json> [--by <name>] [--dry-run]
 *
 *   node scripts/ops/deletion-evidence.mjs post --tombstone <tombstone.json> \
 *        [--target <file-or-dir>] [--out <report.json>] [--dry-run]
 *
 * `tombstone` hashes every file below the target and writes a manifest of what
 * will be deleted, when, by whom and why, plus a digest over the canonical
 * manifest body. Run it BEFORE deleting. `post` re-reads the tombstone, checks
 * its digest, then reports survivors, unexpected files and missing entries;
 * exit code 1 when anything survived or the tombstone was tampered with.
 *
 * Sovereign port notes (following the backup/verify/restore subset):
 * - Env fallbacks (CLI wins): `--target` <- SANCHO_DELETION_TARGET,
 *   `--tombstone` <- SANCHO_DELETION_TOMBSTONE, `--out` <-
 *   SANCHO_DELETION_OUT (the tombstone manifest in `tombstone` mode, the
 *   report in `post` mode). `--reason` and `--by` stay CLI-only: both are
 *   recorded in the manifest and must carry no case content or identifiers.
 * - Basename-only artifacts: the manifest records the target as a basename,
 *   entries stay manifest-relative, and the report records the tombstone path
 *   and target as basenames — no absolute workstation paths in artifacts.
 *   Because of that, `post` resolves its target from an explicit `--target`,
 *   then SANCHO_DELETION_TARGET, then the tombstone file's directory joined
 *   with the recorded basename (see resolveDeletionPostTarget in lib.mjs).
 * - No host identity: `--by` defaults to "unspecified"; no username or
 *   hostname is captured. No secret env vars are read and env values are
 *   never printed (errors name variables only), so no plaintext
 *   acknowledgement is needed — this script copies and deletes nothing.
 * - Fail closed: refuses an empty/missing reason, a missing or unsupported
 *   target, an existing output, and a malformed tombstone; a tampered digest,
 *   a type mismatch, any survivor, or any unexpected file is a FAIL (exit 1).
 * - `--dry-run`: `tombstone` validates, hashes, and prints the plan without
 *   writing anything (no output directory is created); `post` inspects and
 *   prints the report but writes no report file.
 *
 * The tombstone → caller deletes → post cycle is the evidence half of the
 * deletion contract; the restore-time replay contract that consumes these
 * manifests is documented in docs/ops/backup.md ("Deletion evidence and
 * tombstone replay"). This script by itself implements no deletion queue,
 * SLA clock, or signed certificate.
 */
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import {
  DELETION_REPORT_SCHEMA,
  TOMBSTONE_SCHEMA,
  canonicalJson,
  formatBytes,
  isoNow,
  loadDeletionConfig,
  parseCli,
  pathExists,
  resolveDeletionPostTarget,
  sha256File,
  sha256Text,
  walkTree,
  writeJsonExclusive,
} from "./lib.mjs";

const USAGE = [
  "usage:",
  "  node scripts/ops/deletion-evidence.mjs tombstone --target <file-or-dir> --reason <text> --out <tombstone.json> [--by <name>] [--dry-run]",
  "  node scripts/ops/deletion-evidence.mjs post --tombstone <tombstone.json> [--target <file-or-dir>] [--out <report.json>] [--dry-run]",
  "  env fallbacks (CLI wins): SANCHO_DELETION_TARGET, SANCHO_DELETION_TOMBSTONE, SANCHO_DELETION_OUT",
].join("\n");

/**
 * @param {any} tombstone
 * @param {string} target resolved path to re-inspect (basename-only in artifacts)
 */
async function inspectTarget(tombstone, target) {
  const targetExists = await pathExists(target);
  const expectedPaths = tombstone.entries.map((entry) => entry.path);
  if (!targetExists) {
    return {
      targetExists: false,
      typeMismatch: false,
      survivors: [],
      unexpected: [],
      missing: expectedPaths,
    };
  }

  const info = await lstat(target);
  if (tombstone.targetType === "file") {
    if (!info.isFile()) {
      return {
        targetExists: true,
        typeMismatch: true,
        survivors: [],
        unexpected: [],
        missing: expectedPaths,
      };
    }
    const entry = tombstone.entries[0];
    const actual = await sha256File(target);
    return {
      targetExists: true,
      typeMismatch: false,
      survivors: [
        {
          path: entry?.path ?? path.basename(target),
          expectedSha256: entry?.sha256 ?? null,
          actualSha256: actual,
          state: entry !== undefined && entry.sha256 === actual ? "unchanged" : "modified",
        },
      ],
      unexpected: [],
      missing: [],
    };
  }

  if (!info.isDirectory()) {
    return {
      targetExists: true,
      typeMismatch: true,
      survivors: [],
      unexpected: [],
      missing: expectedPaths,
    };
  }

  const tree = await walkTree(target);
  const current = new Map(tree.files.map((file) => [file.path, file.abs]));
  const expected = new Map(tombstone.entries.map((entry) => [entry.path, entry]));
  const survivors = [];
  const missing = [];
  for (const [rel, entry] of expected) {
    if (current.has(rel)) {
      const actual = await sha256File(current.get(rel));
      survivors.push({
        path: rel,
        expectedSha256: entry.sha256,
        actualSha256: actual,
        state: actual === entry.sha256 ? "unchanged" : "modified",
      });
    } else {
      missing.push(rel);
    }
  }
  const unexpected = [...current.keys()].filter((rel) => !expected.has(rel)).sort();
  return { targetExists: true, typeMismatch: false, survivors, unexpected, missing };
}

try {
  const deletionConfig = loadDeletionConfig();
  const args = parseCli(process.argv.slice(2), {
    options: ["target", "reason", "out", "by", "tombstone"],
    flags: ["help", "dry-run"],
  });
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const dryRun = args["dry-run"] === true;
  const mode = args._[0];
  if (mode !== "tombstone" && mode !== "post") {
    throw new Error(USAGE);
  }

  if (mode === "tombstone") {
    const targetArg = typeof args.target === "string" ? args.target : deletionConfig.targetPath;
    const outArg = typeof args.out === "string" ? args.out : deletionConfig.outPath;
    if (typeof targetArg !== "string" || typeof args.reason !== "string" || typeof outArg !== "string") {
      throw new Error(USAGE);
    }
    const target = path.resolve(targetArg);
    const reason = args.reason.trim();
    if (reason.length === 0) {
      throw new Error("--reason must not be empty");
    }
    const out = path.resolve(outArg);
    if (!(await pathExists(target))) {
      throw new Error(`target missing: ${target}`);
    }
    if (await pathExists(out)) {
      throw new Error(`refusing to overwrite existing tombstone: ${out}`);
    }

    const info = await lstat(target);
    const targetType = info.isDirectory() ? "directory" : info.isFile() ? "file" : "other";
    if (targetType === "other") {
      throw new Error(`unsupported target type: ${target}`);
    }
    const tree = await walkTree(target);
    const entries = [];
    for (const file of tree.files) {
      entries.push({
        path: file.path,
        size: file.size,
        sha256: await sha256File(file.abs),
      });
    }
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const body = {
      schema: TOMBSTONE_SCHEMA,
      createdAt: isoNow(),
      // Basename only: no absolute workstation path in the artifact. `post`
      // re-resolves the location (see resolveDeletionPostTarget).
      target: path.basename(target),
      targetType,
      reason,
      by:
        typeof args.by === "string" && args.by.trim() !== ""
          ? { name: args.by.trim() }
          : { name: "unspecified" },
      entries,
      directories: tree.dirs,
      totals: {
        files: entries.length,
        bytes: entries.reduce((total, entry) => total + entry.size, 0),
      },
    };
    const tombstone = { ...body, digest: sha256Text(canonicalJson(body)) };

    if (dryRun) {
      console.log(`dry-run: would write tombstone to ${out}`);
      console.log(`dry-run: target: ${body.target} (${targetType})`);
      console.log(
        `dry-run: files: ${tombstone.totals.files} (${formatBytes(tombstone.totals.bytes)}), directories: ${tree.dirs.length}`,
      );
      console.log(`dry-run: digest: ${tombstone.digest}`);
      console.log("dry-run: no files written");
    } else {
      await writeJsonExclusive(out, tombstone);

      console.log(`Tombstone written: ${out}`);
      console.log(`  target: ${body.target} (${targetType})`);
      console.log(`  files: ${tombstone.totals.files} (${formatBytes(tombstone.totals.bytes)}), directories: ${tree.dirs.length}`);
      console.log(`  digest: ${tombstone.digest}`);
      console.log("Delete the target only after this manifest exists, then run:");
      console.log(`  node scripts/ops/deletion-evidence.mjs post --tombstone "${out}"`);
    }
  } else {
    const tombstoneArg =
      typeof args.tombstone === "string" ? args.tombstone : deletionConfig.tombstonePath;
    if (typeof tombstoneArg !== "string") {
      throw new Error(USAGE);
    }
    const tombstonePath = path.resolve(tombstoneArg);
    const raw = await readFile(tombstonePath, "utf8");
    /** @type {any} */
    const tombstone = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (tombstone?.schema !== TOMBSTONE_SCHEMA || !Array.isArray(tombstone.entries)) {
      throw new Error(`${tombstonePath} is not a ${TOMBSTONE_SCHEMA} manifest`);
    }
    const validTarget =
      typeof tombstone.target === "string" &&
      path.basename(tombstone.target) !== "" &&
      path.basename(tombstone.target) !== ".";
    const validType = tombstone.targetType === "file" || tombstone.targetType === "directory";
    const validEntries = tombstone.entries.every(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.path === "string" &&
        entry.path !== "" &&
        typeof entry.sha256 === "string",
    );
    if (!validTarget || !validType || !validEntries) {
      throw new Error(
        `${path.basename(tombstonePath)} has no valid target, targetType, or entries (${TOMBSTONE_SCHEMA})`,
      );
    }
    const { digest, ...body } = tombstone;
    const recomputedDigest = sha256Text(canonicalJson(body));
    const digestValid = typeof digest === "string" && digest === recomputedDigest;

    const resolvedTarget = resolveDeletionPostTarget(
      tombstone.target,
      tombstonePath,
      typeof args.target === "string" ? args.target : undefined,
    );
    const inspection = await inspectTarget(tombstone, resolvedTarget);
    const status =
      digestValid &&
      !inspection.typeMismatch &&
      inspection.survivors.length === 0 &&
      inspection.unexpected.length === 0
        ? "PASS"
        : "FAIL";

    const report = {
      schema: DELETION_REPORT_SCHEMA,
      checkedAt: isoNow(),
      tombstone: {
        // Basename only: no absolute workstation path in the artifact.
        path: path.basename(tombstonePath),
        digest: typeof digest === "string" ? digest : null,
        digestValid,
        recomputedDigest,
      },
      target: path.basename(tombstone.target),
      targetType: tombstone.targetType,
      reason: tombstone.reason,
      targetExists: inspection.targetExists,
      typeMismatch: inspection.typeMismatch,
      status,
      survivors: inspection.survivors,
      unexpected: inspection.unexpected,
      missing: inspection.missing,
      summary: {
        entries: tombstone.entries.length,
        survivors: inspection.survivors.length,
        unexpected: inspection.unexpected.length,
        missing: inspection.missing.length,
      },
    };

    const outArg = typeof args.out === "string" ? args.out : deletionConfig.outPath;
    if (typeof outArg === "string") {
      const out = path.resolve(outArg);
      if (dryRun) {
        console.error(`dry-run: would write report to ${out}`);
      } else {
        await writeJsonExclusive(out, report);
      }
    }
    console.log(JSON.stringify(report, null, 2));
    if (typeof outArg === "string") {
      if (dryRun) {
        console.error("dry-run: no files written");
      } else {
        console.error(`report: ${path.resolve(outArg)}`);
      }
    } else if (dryRun) {
      console.error("dry-run: no files written");
    }
    process.exitCode = status === "PASS" ? 0 : 1;
  }
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
