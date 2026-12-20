import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  androidComponents,
  buildSbom,
  componentProblems,
  mergeGradleComponents,
  webComponents,
  withRegisterFallback,
} from "./lib/mobile-sbom.mjs";
import { parseRegister } from "./lib/licences.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/** @param {string} name @param {string} fallback */
function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

/** @param {string} file */
function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * @param {unknown} field
 * @returns {string | undefined}
 */
function licenceOf(field) {
  if (typeof field === "string") return field;
  if (field !== null && typeof field === "object" && "type" in field && typeof field.type === "string") return field.type;
  return undefined;
}

const webDir = join(repoRoot, "apps/web");
const webManifest = readJson(join(webDir, "package.json"));
const rootManifest = readJson(join(repoRoot, "package.json"));
const register = parseRegister(readFileSync(join(repoRoot, "docs/licences.md"), "utf8"));

/**
 * @param {string} workspaceDir
 * @param {string} name
 */
function resolveInstalled(workspaceDir, name) {
  const manifestPath = [join(workspaceDir, "node_modules", name), join(repoRoot, "node_modules", name)]
    .map((dir) => join(dir, "package.json"))
    .find((candidate) => existsSync(candidate));
  const installed = manifestPath ? readJson(manifestPath) : undefined;
  const row = register.find((candidate) => candidate.name === name && candidate.version === installed?.version);
  const version = installed?.version ?? row?.version;
  if (version === undefined) return undefined;
  return { version, license: licenceOf(installed?.license) ?? row?.licence };
}

const web = withRegisterFallback(webComponents(webManifest, (name) => resolveInstalled(webDir, name)), register);
const android = androidComponents({
  variablesGradle: readFileSync(join(webDir, "android/variables.gradle"), "utf8"),
  capacitorAndroidVersion: webManifest.dependencies?.["@capacitor/android"],
});

const gradleSbomPath = arg("--gradle-sbom", "");
const merged = gradleSbomPath ? mergeGradleComponents(readJson(resolve(gradleSbomPath))) : [];
if (gradleSbomPath) console.error(`merged ${merged.length} Gradle components from ${gradleSbomPath}`);

const explicitTimestamp = arg("--timestamp", "");
let timestamp;
if (explicitTimestamp !== "") {
  timestamp = explicitTimestamp;
} else if ((process.env.SOURCE_DATE_EPOCH ?? "") !== "") {
  const seconds = Number(process.env.SOURCE_DATE_EPOCH);
  if (!Number.isFinite(seconds) || seconds < 0) {
    console.error("SOURCE_DATE_EPOCH must be a non-negative number of seconds");
    process.exit(2);
  }
  timestamp = new Date(seconds * 1000).toISOString();
}
if (timestamp !== undefined && Number.isNaN(Date.parse(timestamp))) {
  console.error(`invalid timestamp "${timestamp}"`);
  process.exit(2);
}

const components = [...web, ...android, ...merged];
const problems = componentProblems(components);
for (const line of problems.review) console.error(`review: ${line}`);
for (const line of problems.unknown) console.error(`unknown licence: ${line}`);
if (problems.copyleft.length > 0) {
  for (const line of problems.copyleft) console.error(`copyleft runtime dependency: ${line}`);
  console.error("refusing to write an SBOM with copyleft runtime dependencies");
  process.exit(1);
}

const sbom = buildSbom({ name: "sancho-mobile-web", version: String(rootManifest.version), components, timestamp });
const out = arg("--out", "");
const text = `${JSON.stringify(sbom, null, 2)}\n`;
if (out !== "") {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), text);
  console.error(`wrote ${out}: ${components.length} components, 0 copyleft runtime dependencies`);
} else {
  process.stdout.write(text);
}
