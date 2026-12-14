import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const scriptPath = path.join(repoRoot, "deploy/backup/sancho-backup.sh");
const ENV_MARKER = "synthetic-env-marker-x17";
const QUEUE_MARKER = "synthetic-queue-marker-x20";
const VALID_RECIPIENT = `age1${"q".repeat(58)}`;

function probe(command, args) {
  return spawnSync(command, args, { encoding: "utf8" }).status === 0;
}

const hasSqlite3 = probe("sqlite3", ["--version"]);
const hasTar = probe("tar", ["--version"]);
const hasRealAge = probe("age", ["--version"]);

// Fake age for wiring tests: records the recipient, copies the input
// plaintext tar aside for inspection when AGE_STUB_COPY is set, and emits
// a transformed stream (never the input bytes verbatim after its header).
// This proves sancho-backup.sh passes the recipient, encrypts via age,
// publishes only the .age archive, and removes the plaintext tree; the
// real age binary round-trip is an operator-host check (docs/ops/backup.md).
const AGE_STUB = [
  "#!/bin/sh",
  'if [ "${AGE_STUB_FAIL:-}" = "1" ]; then echo "age-stub: forced failure" >&2; exit 3; fi',
  'recipient=""; out=""; input=""',
  "while [ $# -gt 0 ]; do",
  '  case "$1" in',
  '    -r) recipient="$2"; shift 2 ;;',
  '    -o) out="$2"; shift 2 ;;',
  '    -*) echo "age-stub: unsupported option $1" >&2; exit 2 ;;',
  '    *) input="$1"; shift ;;',
  "  esac",
  "done",
  '[ -n "$recipient" ] && [ -n "$out" ] && [ -n "$input" ] || { echo "age-stub: missing -r/-o/input" >&2; exit 2; }',
  'if [ -n "${AGE_STUB_RECIPIENT_LOG:-}" ]; then printf \'%s\' "$recipient" > "$AGE_STUB_RECIPIENT_LOG"; fi',
  'if [ -n "${AGE_STUB_COPY:-}" ]; then cp "$input" "$AGE_STUB_COPY"; fi',
  '{ printf \'%s\\n\' "age-stub-header"; printf \'recipient:%s\\n\' "$recipient"; cat "$input"; } > "$out"',
  "",
].join("\n");

function makeFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "sancho-backup-x17-"));
  const dataDir = path.join(root, "data");
  const unitDir = path.join(root, "units");
  const caddyDir = path.join(root, "caddy");
  const backupRoot = path.join(root, "backups");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(unitDir, { recursive: true });
  mkdirSync(caddyDir, { recursive: true });
  const db = path.join(dataDir, "sancho.db");
  const created = spawnSync("sqlite3", [db, "CREATE TABLE probe (note TEXT); INSERT INTO probe VALUES ('synthetic-case');"], {
    encoding: "utf8",
  });
  if (created.status !== 0) throw new Error(`sqlite3 fixture failed: ${created.stderr}`);
  writeFileSync(path.join(dataDir, "audit-ledger.json"), '{"synthetic":true}\n');
  const envFile = path.join(root, "sancho.env");
  writeFileSync(envFile, `SYNTHETIC_MARKER=${ENV_MARKER}\n`);
  writeFileSync(path.join(unitDir, "sancho.service"), "[Unit]\nDescription=synthetic fixture\n");
  writeFileSync(path.join(caddyDir, "Caddyfile"), "synthetic caddy fixture\n");
  const queueFile = path.join(root, "SANCHO-AUTONOMOUS-QUEUE.md");
  writeFileSync(queueFile, `# synthetic queue\n${QUEUE_MARKER}\n`);
  const heartbeatLog = path.join(root, "sancho-heartbeat.log");
  writeFileSync(heartbeatLog, "synthetic heartbeat line\n");
  return { root, dataDir, db, envFile, unitDir, caddyDir, backupRoot, queueFile, heartbeatLog };
}

function stampDirs(backupRoot) {
  if (!existsSync(backupRoot)) return [];
  return readdirSync(backupRoot).filter((name) => /^\d{8}T\d{6}Z$/.test(name));
}

function runBackup(fixture, extraEnv) {
  const env = {
    ...process.env,
    SANCHO_BACKUP_ROOT: fixture.backupRoot,
    SANCHO_DATA_DIR: fixture.dataDir,
    SANCHO_DB: fixture.db,
    SANCHO_ENV_FILE: fixture.envFile,
    SANCHO_UNIT_DIR: fixture.unitDir,
    SANCHO_CADDY_DIR: fixture.caddyDir,
    SANCHO_QUEUE_FILE: fixture.queueFile,
    SANCHO_HEARTBEAT_LOG: fixture.heartbeatLog,
    ...extraEnv,
  };
  if (extraEnv?.SANCHO_BACKUP_AGE_RECIPIENT === undefined) {
    delete env.SANCHO_BACKUP_AGE_RECIPIENT;
  }
  return spawnSync("sh", [scriptPath], { encoding: "utf8", env });
}

function stubAgeBin(fixture) {
  const binDir = path.join(fixture.root, "bin");
  mkdirSync(binDir, { recursive: true });
  const agePath = path.join(binDir, "age");
  writeFileSync(agePath, AGE_STUB);
  chmodSync(agePath, 0o755);
  return `${binDir}:${process.env.PATH ?? ""}`;
}

function readAllText(dir) {
  const chunks = [];
  for (const entry of readdirSync(dir, { recursive: true })) {
    const abs = path.join(dir, String(entry));
    try {
      chunks.push(readFileSync(abs, "utf8"));
    } catch {
      // directories in the recursive listing cannot be read as files
    }
  }
  return chunks.join("\n");
}

describe.skipIf(!hasSqlite3 || !hasTar)("sancho-backup.sh age encryption (X17)", () => {
  it("plaintext mode (recipient unset) warns loudly and keeps the old layout", () => {
    const fixture = makeFixture();
    try {
      const run = runBackup(fixture, {});
      expect(run.status, run.stderr).toBe(0);
      expect(`${run.stdout}\n${run.stderr}`).toMatch(/WARNING.*PLAINTEXT/);
      expect(`${run.stdout}\n${run.stderr}`).toMatch(/SANCHO_BACKUP_AGE_RECIPIENT/);
      const stamps = stampDirs(fixture.backupRoot);
      expect(stamps).toHaveLength(1);
      const dest = path.join(fixture.backupRoot, stamps[0]);
      expect(existsSync(path.join(dest, "data/sancho.db"))).toBe(true);
      expect(existsSync(path.join(dest, "config/env/sancho.env"))).toBe(true);
      expect(readFileSync(path.join(dest, "BACKUP-META.txt"), "utf8")).toContain("plaintext: true");
      // X20: automation scope rides along when present on the host.
      const queueCopy = path.join(dest, "config/automation/SANCHO-AUTONOMOUS-QUEUE.md");
      expect(existsSync(queueCopy)).toBe(true);
      expect(readFileSync(queueCopy, "utf8")).toContain(QUEUE_MARKER);
      expect(existsSync(path.join(dest, "config/automation/sancho-heartbeat.log"))).toBe(true);
      const meta = readFileSync(path.join(dest, "BACKUP-META.txt"), "utf8");
      expect(meta).toContain("automation_queue: copied (SANCHO-AUTONOMOUS-QUEUE.md)");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("encrypted mode publishes only the .age archive and removes plaintext", () => {
    const fixture = makeFixture();
    try {
      const recipientLog = path.join(fixture.root, "recipient.log");
      const plainCopy = path.join(fixture.root, "plain.tar.gz");
      const run = runBackup(fixture, {
        PATH: stubAgeBin(fixture),
        SANCHO_BACKUP_AGE_RECIPIENT: VALID_RECIPIENT,
        AGE_STUB_RECIPIENT_LOG: recipientLog,
        AGE_STUB_COPY: plainCopy,
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/encrypted: age/);
      expect(`${run.stdout}\n${run.stderr}`).not.toMatch(/WARNING.*PLAINTEXT/);
      expect(readFileSync(recipientLog, "utf8")).toBe(VALID_RECIPIENT);

      const stamps = stampDirs(fixture.backupRoot);
      expect(stamps).toHaveLength(1);
      const dest = path.join(fixture.backupRoot, stamps[0]);
      expect(readdirSync(fixture.backupRoot)).toEqual(stamps);
      expect(existsSync(path.join(dest, "sancho-backup.tar.gz.age"))).toBe(true);
      expect(existsSync(path.join(dest, "data"))).toBe(false);
      expect(existsSync(path.join(dest, "config"))).toBe(false);
      expect(readAllText(dest)).not.toContain(ENV_MARKER);

      const meta = readFileSync(path.join(dest, "BACKUP-META.txt"), "utf8");
      expect(meta).toContain("encryption: age");
      expect(meta).toContain("plaintext: false");
      const ageBytes = readFileSync(path.join(dest, "sancho-backup.tar.gz.age"));
      const digest = createHash("sha256").update(ageBytes).digest("hex");
      expect(readFileSync(path.join(dest, "SHA256SUMS"), "utf8")).toContain(digest);

      const listing = spawnSync("tar", ["-tzf", plainCopy], { encoding: "utf8" });
      expect(listing.status).toBe(0);
      expect(listing.stdout).toContain("data/sancho.db");
      expect(listing.stdout).toContain("config/env/sancho.env");
      expect(listing.stdout).toContain("config/automation/SANCHO-AUTONOMOUS-QUEUE.md");
      expect(listing.stdout).toContain("SHA256SUMS");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("malformed recipient fails closed with no backup published", () => {
    const fixture = makeFixture();
    try {
      const run = runBackup(fixture, {
        PATH: stubAgeBin(fixture),
        SANCHO_BACKUP_AGE_RECIPIENT: "age1not-a-valid-recipient",
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/SANCHO_BACKUP_AGE_RECIPIENT/);
      expect(stampDirs(fixture.backupRoot)).toEqual([]);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("age failure leaves no partial or plaintext backup behind", () => {
    const fixture = makeFixture();
    try {
      const run = runBackup(fixture, {
        PATH: stubAgeBin(fixture),
        SANCHO_BACKUP_AGE_RECIPIENT: VALID_RECIPIENT,
        AGE_STUB_FAIL: "1",
      });
      expect(run.status).toBe(1);
      expect(stampDirs(fixture.backupRoot)).toEqual([]);
      if (existsSync(fixture.backupRoot)) {
        expect(readdirSync(fixture.backupRoot)).toEqual([]);
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("absent queue and heartbeat log are recorded, not fatal (sovereign hosts)", () => {
    const fixture = makeFixture();
    try {
      const run = runBackup(fixture, {
        SANCHO_QUEUE_FILE: path.join(fixture.root, "no-such-queue.md"),
        SANCHO_HEARTBEAT_LOG: path.join(fixture.root, "no-such-heartbeat.log"),
      });
      expect(run.status, run.stderr).toBe(0);
      const stamps = stampDirs(fixture.backupRoot);
      expect(stamps).toHaveLength(1);
      const meta = readFileSync(path.join(fixture.backupRoot, stamps[0], "BACKUP-META.txt"), "utf8");
      expect(meta).toContain("automation_queue: absent");
      expect(existsSync(path.join(fixture.backupRoot, stamps[0], "config/automation"))).toBe(true);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it.skipIf(hasRealAge)("recipient set but age missing fails closed before writing", () => {
    const fixture = makeFixture();
    try {
      const run = runBackup(fixture, {
        SANCHO_BACKUP_AGE_RECIPIENT: VALID_RECIPIENT,
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/age is not found on PATH/);
      expect(stampDirs(fixture.backupRoot)).toEqual([]);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
