import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditPwaRelease } from "./lib/pwa-release.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/** @param {string} name @param {string} fallback */
function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

/**
 * @param {string} dir
 * @returns {Map<string, Buffer>} paths relative to dir, slash-separated
 */
function readTree(dir) {
  /** @type {Map<string, Buffer>} */
  const files = new Map();
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.set(relative(dir, full).split("\\").join("/"), readFileSync(full));
    }
  };
  walk(dir);
  return files;
}

const distDir = resolve(repoRoot, arg("--dist", "apps/web/dist"));
const asJson = process.argv.includes("--json");
const required = ["index.html", "sw.js", "manifest.webmanifest"];
const missing = required.filter((file) => !existsSync(join(distDir, file)));
if (missing.length > 0) {
  console.error(`PWA release: ${distDir} is incomplete (${missing.join(", ")}): run npm run build -w @sancho/web first`);
  process.exit(2);
}

const appDir = join(repoRoot, "apps/web");
const files = readTree(distDir);
const version = String(JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version);
const problems = auditPwaRelease({
  manifest: JSON.parse(readFileSync(join(distDir, "manifest.webmanifest"), "utf8")),
  files,
  indexHtml: readFileSync(join(distDir, "index.html"), "utf8"),
  swText: readFileSync(join(distDir, "sw.js"), "utf8"),
  sources: {
    main: readFileSync(join(appDir, "src/main.tsx"), "utf8"),
    update: readFileSync(join(appDir, "src/pwa/update.ts"), "utf8"),
    prompt: readFileSync(join(appDir, "src/pwa/UpdatePrompt.tsx"), "utf8"),
    app: readFileSync(join(appDir, "src/App.tsx"), "utf8"),
  },
  version,
});

if (asJson) {
  console.log(JSON.stringify({ ok: problems.length === 0, version, files: files.size, problems }, null, 2));
} else if (problems.length === 0) {
  console.log(`PWA release ok: ${files.size} dist files, version ${version}, precache revisioned, offline shell and update prompt wired`);
} else {
  console.error(`PWA release: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
}
if (problems.length > 0) process.exitCode = 1;
