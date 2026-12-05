import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const cli = join(root, "apps", "api", "dist", "clinic", "cli.js");

function ensureApiBuild(): void {
  if (existsSync(cli)) return;
  execFileSync("npm", ["run", "build", "-w", "apps/api"], {
    cwd: root,
    stdio: "pipe",
    shell: true,
    timeout: 180_000,
  });
}

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function backupPath(stdout: string): string {
  const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith("backup: "));
  if (line === undefined) throw new Error(`backup printed no file path: ${stdout}`);
  return line.slice("backup: ".length).trim();
}

/**
 * Spawned-process tests for the backup/restore CLI (sancho-M8, finding F4).
 * The point is the process contract — exit code, code name, target untouched —
 * so these must not call runCli in-process.
 */
describe("clinic backup CLI refusal contract", () => {
  it("names a tampered restore by code, exits non-zero and leaves the box untouched; a good restore exits 0", async () => {
    ensureApiBuild();
    const box = mkdtempSync(join(tmpdir(), "sancho-cli-backup-"));
    try {
      const account = run("account", "add", "--dir", box, "--id", "dr-test", "--name", "Dr Test");
      expect(account.status, account.stderr).toBe(0);

      const database = join(box, "data", "sancho.db");
      const store = new SqliteCaseStore(database);
      try {
        await store.upsert(makeSyntheticCase());
      } finally {
        store.close();
      }

      const backup = run("backup", "--dir", box);
      expect(backup.status, backup.stderr).toBe(0);
      const file = backupPath(backup.stdout);
      expect(existsSync(file)).toBe(true);

      const bundle = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as {
        database: { base64: string };
      };
      const base64 = bundle.database.base64;
      bundle.database.base64 = `${base64.slice(0, 10)}${base64[10] === "A" ? "B" : "A"}${base64.slice(11)}`;
      const tampered = join(box, "backup-tampered.json.gz");
      writeFileSync(tampered, gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 9 }));

      const hashBefore = sha256File(database);
      const refused = run("restore", "--dir", box, "--file", tampered, "--yes", "--json");
      expect(refused.status).not.toBe(0);
      const report = JSON.parse(refused.stdout) as { ok: boolean; error: { code: string; message: string } };
      expect(report.ok).toBe(false);
      expect(report.error.code).toBe("clinic_backup_database_tampered");
      expect(report.error.message).toContain("does not match its SHA-256");
      expect(sha256File(database)).toBe(hashBefore);

      const prose = run("verify", "--file", tampered);
      expect(prose.status).not.toBe(0);
      expect(prose.stderr).toContain("clinic_backup_database_tampered: the backup database does not match its SHA-256");

      const unconfirmed = run("restore", "--dir", box, "--file", file, "--json");
      expect(unconfirmed.status).not.toBe(0);
      expect(JSON.parse(unconfirmed.stdout).error.code).toBe("clinic_restore_not_confirmed");
      expect(sha256File(database)).toBe(hashBefore);

      const restored = run("restore", "--dir", box, "--file", file, "--yes");
      expect(restored.status, restored.stderr).toBe(0);
      expect(restored.stdout).toContain("restore complete");
      expect(restored.stdout).toContain("cases: 1");

      const verified = run("verify", "--file", file);
      expect(verified.status, verified.stderr).toBe(0);
      expect(verified.stdout).toContain("backup is valid");
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  }, 180_000);
});
