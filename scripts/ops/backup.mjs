#!/usr/bin/env node
/**
 * Backup a Sancho case SQLite database (db + -wal + -shm when present) and an
 * artifact directory into a timestamped, self-describing backup folder.
 *
 * Usage:
 *   node scripts/ops/backup.mjs --db <case.db> [--out <parent-dir>]
 *        [--artifacts <dir>] [--name <folder-name>] [--dry-run]
 *
 * Env fallbacks (CLI wins): --db <- SANCHO_BACKUP_DB, --artifacts <-
 * SANCHO_BACKUP_ARTIFACTS, --out <- SANCHO_BACKUP_DIR, else <repo>/backups.
 * A real run requires SANCHO_BACKUP_ALLOW_PLAINTEXT=1 (fail closed): this
 * script copies bytes verbatim, so the backup is plaintext — synthetic/demo
 * data or documented operator-accepted risk only, until the
 * backup-encryption wrapper lands. --dry-run validates and prints the plan
 * without writing anything (and needs no acknowledgement). No secret env
 * vars are read; env values are never printed. Manifest source paths are
 * basenames only (no absolute workstation paths in the artifact).
 *
 * The backup is written atomically: files are copied into a hidden temp folder
 * next to the target, hashed, and only then renamed into place. Refuses to run
 * when the target already exists or a source is missing.
 *
 * Layout:
 *   <out>/<name>/manifest.json
 *   <out>/<name>/db/<db-basename>[-wal|-shm]
 *   <out>/<name>/artifacts/...
 *
 * Consistency note: this copies SQLite files byte-for-byte. Stop writers (or
 * checkpoint the WAL) before running it against a live database; a -wal/-shm
 * presence warning is printed when that matters.
 */
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  BACKUP_SCHEMA,
  formatBytes,
  isoNow,
  loadOpsConfig,
  parseCli,
  pathExists,
  requirePlaintextAcknowledgement,
  resolveBackupOutDir,
  sha256File,
  stampNow,
  walkTree,
  writeJsonExclusive,
} from "./lib.mjs";

const USAGE = [
  "usage: node scripts/ops/backup.mjs --db <case.db> [--out <parent-dir>] [--artifacts <dir>] [--name <folder-name>] [--dry-run]",
  "  --db may come from SANCHO_BACKUP_DB; --out defaults to SANCHO_BACKUP_DIR or <repo>/backups;",
  "  --artifacts may come from SANCHO_BACKUP_ARTIFACTS. A real run requires SANCHO_BACKUP_ALLOW_PLAINTEXT=1.",
].join("\n");

try {
  const opsConfig = loadOpsConfig();
  const args = parseCli(process.argv.slice(2), {
    options: ["db", "artifacts", "out", "name"],
    flags: ["help", "dry-run"],
  });
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const dryRun = args["dry-run"] === true;
  const dbArg = typeof args.db === "string" ? args.db : opsConfig.dbPath;
  if (typeof dbArg !== "string") {
    throw new Error(USAGE);
  }
  if (!dryRun) {
    requirePlaintextAcknowledgement(process.env, "backup");
  }

  const db = path.resolve(dbArg);
  const artifactsArg = typeof args.artifacts === "string" ? args.artifacts : opsConfig.artifactsPath;
  const artifacts = typeof artifactsArg === "string" ? path.resolve(artifactsArg) : undefined;
  const out = resolveBackupOutDir(typeof args.out === "string" ? args.out : undefined);
  const name = typeof args.name === "string" ? args.name : `backup-${stampNow()}`;
  if (name === "" || name === "." || name === ".." || /[\\/]/.test(name)) {
    throw new Error(`invalid --name: ${name}`);
  }
  const target = path.join(out, name);
  const temp = path.join(out, `.${name}.tmp-${process.pid}-${Date.now()}`);

  const dbInfo = await lstat(db).catch(() => undefined);
  if (dbInfo === undefined) {
    throw new Error(`database source missing: ${db}`);
  }
  if (!dbInfo.isFile()) {
    throw new Error(`database source is not a regular file: ${db}`);
  }
  if (artifacts !== undefined) {
    const artifactInfo = await lstat(artifacts).catch(() => undefined);
    if (artifactInfo === undefined) {
      throw new Error(`artifact source missing: ${artifacts}`);
    }
    if (!artifactInfo.isDirectory()) {
      throw new Error(`artifact source is not a directory: ${artifacts}`);
    }
  }
  if (await pathExists(target)) {
    throw new Error(`target already exists, refusing to overwrite: ${target}`);
  }

  if (dryRun) {
    let planFiles = 1;
    let planBytes = dbInfo.size;
    let planWal = false;
    let planShm = false;
    for (const suffix of ["-wal", "-shm"]) {
      const candidate = `${db}${suffix}`;
      if (await pathExists(candidate)) {
        const info = await lstat(candidate);
        if (!info.isFile()) {
          throw new Error(`database companion is not a regular file: ${candidate}`);
        }
        planFiles += 1;
        planBytes += info.size;
        if (suffix === "-wal") planWal = true;
        if (suffix === "-shm") planShm = true;
      }
    }
    if (artifacts !== undefined) {
      const tree = await walkTree(artifacts);
      planFiles += tree.files.length;
      planBytes += tree.files.reduce((total, file) => total + file.size, 0);
    }
    console.log(`dry-run: would write backup to ${target}`);
    console.log(`dry-run: db: ${db}${planWal ? " (+wal)" : ""}${planShm ? " (+shm)" : ""}`);
    if (artifacts !== undefined) {
      console.log(`dry-run: artifacts: ${artifacts}`);
    }
    console.log(`dry-run: files: ${planFiles} (${formatBytes(planBytes)}), encryption: none (plaintext)`);
    console.log("dry-run: no files written");
  } else {
  await mkdir(out, { recursive: true });
  await mkdir(temp, { recursive: false });

  let completed = false;
  try {
    const dbBase = path.basename(db);
    const dbSources = [{ abs: db, rel: `db/${dbBase}`, kind: "db" }];
    for (const suffix of ["-wal", "-shm"]) {
      const candidate = `${db}${suffix}`;
      if (await pathExists(candidate)) {
        const info = await lstat(candidate);
        if (!info.isFile()) {
          throw new Error(`database companion is not a regular file: ${candidate}`);
        }
        dbSources.push({ abs: candidate, rel: `db/${dbBase}${suffix}`, kind: `db${suffix}` });
      }
    }
    const wal = dbSources.some((source) => source.kind === "db-wal");
    const shm = dbSources.some((source) => source.kind === "db-shm");

    for (const source of dbSources) {
      const destination = path.join(temp, source.rel);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(source.abs, destination, fsConstants.COPYFILE_EXCL);
    }

    /** @type {Array<{rel: string, kind: string}>} */
    const artifactSources = [];
    let artifactDirs = [];
    if (artifacts !== undefined) {
      const tree = await walkTree(artifacts);
      artifactDirs = tree.dirs.map((dir) => `artifacts/${dir}`);
      await mkdir(path.join(temp, "artifacts"), { recursive: true });
      for (const dir of tree.dirs) {
        await mkdir(path.join(temp, "artifacts", dir), { recursive: true });
      }
      for (const file of tree.files) {
        const rel = `artifacts/${file.path}`;
        const destination = path.join(temp, rel);
        await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(file.abs, destination, fsConstants.COPYFILE_EXCL);
        artifactSources.push({ rel, kind: "artifact" });
      }
    }

    const files = [];
    for (const source of [...dbSources, ...artifactSources]) {
      const abs = path.join(temp, source.rel);
      const info = await stat(abs);
      files.push({
        path: source.rel,
        kind: source.kind,
        size: info.size,
        sha256: await sha256File(abs),
      });
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const manifest = {
      schema: BACKUP_SCHEMA,
      createdAt: isoNow(),
      generator: "scripts/ops/backup.mjs",
      plaintext: true,
      encryption: "none",
      source: {
        db: { path: path.basename(db), wal, shm },
        artifacts: artifacts === undefined ? null : { path: path.basename(artifacts) },
      },
      files,
      directories: artifactDirs,
      totals: {
        files: files.length,
        bytes: files.reduce((total, file) => total + file.size, 0),
      },
    };
    await writeJsonExclusive(path.join(temp, "manifest.json"), manifest);
    await rename(temp, target);
    completed = true;

    console.log(`Backup complete: ${target}`);
    console.log(`  db: ${db}${wal ? " (+wal)" : ""}${shm ? " (+shm)" : ""}`);
    if (artifacts !== undefined) {
      console.log(`  artifacts: ${artifacts}`);
    }
    console.log(`  files: ${manifest.totals.files} (${formatBytes(manifest.totals.bytes)})`);
    console.log("  encryption: none (plaintext backup; see header restriction)");
    console.log(`  manifest: ${path.join(target, "manifest.json")}`);
    if (wal || shm) {
      console.warn(
        "warning: WAL/SHM files were present. Stop writers or run PRAGMA wal_checkpoint(TRUNCATE) before relying on this snapshot.",
      );
    }
  } finally {
    if (!completed) {
      await rm(temp, { recursive: true, force: true });
    }
  }
  }
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
