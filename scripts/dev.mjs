import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// Build the API once so that node --watch has a file to start from.
const initialBuild = spawnSync("npm run build -w apps/api", { cwd: root, shell: true, stdio: "inherit" });
if (initialBuild.status !== 0) {
  console.error("dev: the initial API build failed");
  process.exit(initialBuild.status ?? 1);
}

/** @type {import("node:child_process").ChildProcess[]} */
const children = [];
let stopping = false;

/**
 * Stops every child and exits. Calling it twice has no extra effect.
 * @param {number} code
 */
function stopAll(code) {
  if (stopping) {
    return;
  }
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill();
    }
  }
  process.exit(code);
}

/**
 * @param {string} name label for log lines
 * @param {() => import("node:child_process").ChildProcess} start
 */
function launch(name, start) {
  const child = start();
  children.push(child);
  child.on("exit", (code, signal) => {
    if (!stopping) {
      console.error(`dev: ${name} exited (${code ?? signal}); stopping the other processes`);
      stopAll(code || 1);
    }
  });
}

launch("API type watch", () =>
  spawn("npm run build:watch -w apps/api", { cwd: root, shell: true, stdio: "inherit" }),
);
launch("API server", () =>
  spawn(process.execPath, ["--watch", "apps/api/dist/server.js"], { cwd: root, stdio: "inherit" }),
);
launch("web dev server", () =>
  spawn("npm run dev -w apps/web", { cwd: root, shell: true, stdio: "inherit" }),
);

process.on("SIGINT", () => stopAll(0));
