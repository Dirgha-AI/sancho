import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const hookSource = path.join(repoRoot, ".githooks/pre-commit");

function probe(command, args, env) {
  return spawnSync(command, args, { encoding: "utf8", env }).status === 0;
}
const hasGit = probe("git", ["--version"]);
// A PATH without gitleaks (it lives under /usr/local/bin on the dev host)
// exercises the grep fallback inside the hook.
const FALLBACK_PATH = "/usr/bin:/bin";
const hasFallbackTools = hasGit
  && probe("git", ["--version"], { ...process.env, PATH: FALLBACK_PATH })
  && probe("sh", ["-c", "true"], { ...process.env, PATH: FALLBACK_PATH })
  && probe("grep", ["--version"], { ...process.env, PATH: FALLBACK_PATH });

// Synthetic secret material is assembled at runtime from pieces so no
// credential-shaped literal ever lands in this tracked test file. The
// fixture files live in a temp repo outside this tree and are removed.
const FAKE_BODY = ["QUJDREVGR0", "hJSktMTU5P", "UFFSU1RVVldZWVo="].join("");
const FAKE_KEY_HEAD = ["-----BEGIN RSA PRIV", "ATE KEY-----"].join("");
const FAKE_KEY_TAIL = ["-----END RSA PRIV", "ATE KEY-----"].join("");
const FALLBACK_VALUE = ["fallback-marker-value", "1234567890"].join("-");

function makeRepo() {
  const root = mkdtempSync(path.join(tmpdir(), "sancho-githook-"));
  const git = (args) =>
    spawnSync("git", args, { cwd: root, encoding: "utf8" });
  expect(git(["init", "-q"]).status, "git init").toBe(0);
  cpSync(path.dirname(hookSource), path.join(root, ".githooks"), { recursive: true });
  expect(git(["config", "core.hooksPath", ".githooks"]).status).toBe(0);
  const hookPath = path.join(root, ".githooks/pre-commit");
  return { root, git, hookPath };
}

function stage(root, git, name, content) {
  writeFileSync(path.join(root, name), content);
  expect(git(["add", name]).status, `git add ${name}`).toBe(0);
}

function unstage(root, git, name) {
  git(["rm", "--cached", "-q", "--ignore-unmatch", name]);
  rmSync(path.join(root, name), { force: true });
}

function runHook(root, hookPath, env) {
  return spawnSync("sh", [hookPath], { cwd: root, encoding: "utf8", env });
}

describe.skipIf(!hasGit || !existsSync(hookSource))("pre-commit secret hook (X20)", () => {
  it("passes clean staged content", () => {
    const { root, git, hookPath } = makeRepo();
    try {
      stage(root, git, "clean.txt", "clean synthetic content\n");
      const run = runHook(root, hookPath, process.env);
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("blocks a synthetic private-key fixture and never prints its body", () => {
    const { root, git, hookPath } = makeRepo();
    try {
      stage(root, git, "leak.txt", `${FAKE_KEY_HEAD}\n${FAKE_BODY}\n${FAKE_KEY_TAIL}\n`);
      const run = runHook(root, hookPath, process.env);
      expect(run.status).toBe(1);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(output).toMatch(/blocked/);
      expect(output).not.toContain(FAKE_BODY);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasFallbackTools)("grep fallback also blocks a synthetic private-key fixture", () => {
    const { root, git, hookPath } = makeRepo();
    try {
      stage(root, git, "leak.txt", `${FAKE_KEY_HEAD}\n${FAKE_BODY}\n${FAKE_KEY_TAIL}\n`);
      const run = runHook(root, hookPath, { ...process.env, PATH: FALLBACK_PATH });
      expect(run.status).toBe(1);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(output).toMatch(/private-key/);
      expect(output).not.toContain(FAKE_BODY);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasFallbackTools)("grep fallback blocks a provider assignment without echoing the value", () => {
    const { root, git, hookPath } = makeRepo();
    try {
      const assignment = `${["OPENROUTER_API", "_KEY="].join("")}${FALLBACK_VALUE}\n`;
      stage(root, git, "conf.txt", assignment);
      const run = runHook(root, hookPath, { ...process.env, PATH: FALLBACK_PATH });
      expect(run.status).toBe(1);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(output).toMatch(/provider-assignment/);
      expect(output).not.toContain(FALLBACK_VALUE);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasFallbackTools)("grep fallback allows an explicitly synthetic fixture value", () => {
    const { root, git, hookPath } = makeRepo();
    try {
      const assignment = `${["OPENROUTER_API", "_KEY="].join("")}synthetic-fixture-value-1234567890\n`;
      stage(root, git, "conf.txt", assignment);
      const run = runHook(root, hookPath, { ...process.env, PATH: FALLBACK_PATH });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
