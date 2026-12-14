import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const scriptPath = path.join(repoRoot, "scripts/queue-lock.sh");

function probe(command, args) {
  return spawnSync(command, args, { encoding: "utf8" }).status === 0;
}
const hasBash = probe("bash", ["--version"]);
const hasFlock = probe("flock", ["--version"]);

function makeFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "sancho-queue-lock-"));
  const lockDir = path.join(root, "lock");
  const env = {
    ...process.env,
    SANCHO_QUEUE_LOCK_DIR: lockDir,
    SANCHO_QUEUE_LOCK_STALE_SECONDS: "3",
    SANCHO_QUEUE_LOCK_HOLDER_INTERVAL_SECONDS: "1",
  };
  return { root, lockDir, env };
}

function runLock(fixture, verb) {
  return spawnSync("bash", [scriptPath, verb], { encoding: "utf8", env: fixture.env });
}

function readHolderPid(lockDir) {
  try {
    return Number(readFileSync(path.join(lockDir, "owner.pid"), "utf8").trim());
  } catch {
    return 0;
  }
}

function cleanup(fixture) {
  runLock(fixture, "release");
  const pid = readHolderPid(fixture.lockDir);
  if (pid > 0) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  rmSync(fixture.root, { recursive: true, force: true });
}

describe.skipIf(!hasBash || !hasFlock)("queue-lock.sh flock/PID/heartbeat (X20)", () => {
  it("acquire holds exclusively, status reports the holder PID, release frees", () => {
    const fixture = makeFixture();
    try {
      expect(runLock(fixture, "status").status).toBe(1);
      expect(runLock(fixture, "heartbeat").status).toBe(1);

      const acquired = runLock(fixture, "acquire");
      expect(acquired.status, acquired.stderr).toBe(0);
      const pid = readHolderPid(fixture.lockDir);
      expect(pid).toBeGreaterThan(0);
      expect(acquired.stdout).toContain(`pid=${pid}`);
      expect(existsSync(path.join(fixture.lockDir, "started"))).toBe(true);
      expect(existsSync(path.join(fixture.lockDir, "heartbeat"))).toBe(true);

      const status = runLock(fixture, "status");
      expect(status.status).toBe(0);
      expect(status.stdout).toContain("state=locked");
      expect(status.stdout).toContain(`pid=${pid}`);

      const second = runLock(fixture, "acquire");
      expect(second.status).toBe(75);
      expect(second.stdout).toMatch(/locked/);

      expect(runLock(fixture, "heartbeat").status).toBe(0);

      expect(runLock(fixture, "release").status).toBe(0);
      expect(runLock(fixture, "status").status).toBe(1);
      expect(runLock(fixture, "release").status).toBe(0);
    } finally {
      cleanup(fixture);
    }
  }, 20000);

  it("reclaims the lock dir of a killed holder (crash without release)", () => {
    const fixture = makeFixture();
    try {
      expect(runLock(fixture, "acquire").status).toBe(0);
      const pid = readHolderPid(fixture.lockDir);
      process.kill(pid, "SIGKILL");
      const status = runLock(fixture, "status");
      expect(status.status).toBe(2);
      expect(status.stdout).toContain("state=stale");

      const reclaimed = runLock(fixture, "acquire");
      expect(reclaimed.status, reclaimed.stderr).toBe(0);
      expect(runLock(fixture, "release").status).toBe(0);
    } finally {
      cleanup(fixture);
    }
  }, 20000);

  it("honours a fresh legacy mkdir-only lock, reclaims it once stale", () => {
    const fixture = makeFixture();
    try {
      mkdirSync(fixture.lockDir, { recursive: true });
      const started = new Date();
      writeFileSync(
        path.join(fixture.lockDir, "started"),
        `${started.toISOString().slice(0, 19)}Z\n`,
      );
      const legacyStatus = runLock(fixture, "status");
      expect(legacyStatus.status).toBe(0);
      expect(legacyStatus.stdout).toContain("state=locked-legacy");
      expect(runLock(fixture, "acquire").status).toBe(75);

      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      utimesSync(path.join(fixture.lockDir, "started"), twoHoursAgo, twoHoursAgo);
      const staleStatus = runLock(fixture, "status");
      expect(staleStatus.status).toBe(2);
      expect(runLock(fixture, "acquire").status).toBe(0);
      expect(runLock(fixture, "release").status).toBe(0);
    } finally {
      cleanup(fixture);
    }
  });
});
