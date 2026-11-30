import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateLicences, parseRegister } from "./lib/licences.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/**
 * @param {string} file
 * @returns {any}
 */
function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Returns a string licence from the package.json license field, or undefined.
 * @param {unknown} field
 * @returns {string | undefined}
 */
function licenceOf(field) {
  if (typeof field === "string") {
    return field;
  }
  if (field !== null && typeof field === "object" && "type" in field && typeof field.type === "string") {
    return field.type;
  }
  return undefined;
}

const rootManifest = readJson(join(repoRoot, "package.json"));
const workspaceDirs = ["", ...(rootManifest.workspaces ?? [])];

/** @type {import("./lib/licences.mjs").DirectDep[]} */
const deps = [];
for (const relativeDir of workspaceDirs) {
  const dir = join(repoRoot, relativeDir);
  const manifest = readJson(join(dir, "package.json"));
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  for (const [name, spec] of Object.entries(declared)) {
    const installedManifest = [join(dir, "node_modules", name), join(repoRoot, "node_modules", name)]
      .map((packageDir) => join(packageDir, "package.json"))
      .find((candidate) => existsSync(candidate));
    const installed = installedManifest ? readJson(installedManifest) : undefined;
    deps.push({
      name,
      spec: String(spec),
      workspace: relativeDir === "" ? "root" : relativeDir,
      installedVersion: installed?.version,
      installedLicence: installed ? licenceOf(installed.license) : undefined,
    });
  }
}

const register = parseRegister(readFileSync(join(repoRoot, "docs", "licences.md"), "utf8"));
const problems = evaluateLicences(deps, register);

if (problems.length > 0) {
  for (const problem of problems) {
    console.error(problem);
  }
  process.exitCode = 1;
} else {
  console.log(`licences ok: ${deps.length} direct dependencies checked against docs/licences.md`);
}
