import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  keystoreProperties,
  parseAndroidVersion,
  redactedKeystoreProperties,
  releasePlan,
  validateReleaseInputs,
} from "./lib/android-release.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/** @param {string} name @param {string} fallback */
function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const asJson = process.argv.includes("--json");
const checkOnly = process.argv.includes("--check");
const writeKeystoreProperties = process.argv.includes("--write-keystore-properties");
const distDir = resolve(repoRoot, arg("--dist", "apps/web/dist"));
const androidDir = join(repoRoot, "apps/web/android");

const env = process.env;
const packageVersion = String(JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version);
const buildGradle = readFileSync(join(androidDir, "app/build.gradle"), "utf8");
const gitignore = readFileSync(join(repoRoot, ".gitignore"), "utf8");
const version = parseAndroidVersion(buildGradle);

const problems = validateReleaseInputs({
  env,
  packageVersion,
  buildGradle,
  gradlewExists: existsSync(join(androidDir, "gradlew")),
  webDistIndexHtmlExists: existsSync(join(distDir, "index.html")),
  keystoreFileExists:
    (env.ANDROID_KEYSTORE_PATH ?? "").trim() !== "" && existsSync(env.ANDROID_KEYSTORE_PATH),
  keystorePropertiesIgnored: /keystore\.properties/.test(gitignore),
});

const keystorePropertiesPath = join(androidDir, "keystore.properties");
if (writeKeystoreProperties && problems.length === 0) {
  writeFileSync(keystorePropertiesPath, keystoreProperties(env), { mode: 0o600 });
  console.log(`wrote ${keystorePropertiesPath} (mode 0600, git-ignored) — delete it after the signed build`);
} else if (writeKeystoreProperties) {
  problems.push("refusing to write keystore.properties while release inputs are incomplete");
}

const steps = releasePlan();
const missing = ["ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"].filter(
  (key) => (env[key] ?? "").trim() === "",
);

if (asJson) {
  console.log(
    JSON.stringify(
      {
        ok: problems.length === 0,
        version,
        signing: {
          present: ["ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"].filter(
            (key) => (env[key] ?? "").trim() !== "",
          ),
          missing: missing.filter((key) => key.startsWith("ANDROID_KEY") || key === "ANDROID_KEYSTORE_PATH"),
        },
        keystoreProperties: redactedKeystoreProperties(env),
        steps,
        problems,
      },
      null,
      2,
    ),
  );
} else {
  console.log("Sancho Android release plan (dry run, no Gradle invoked)");
  console.log(`version: ${version.versionName ?? "?"} (versionCode ${version.versionCode ?? "?"})`);
  console.log(`signing inputs: ${problems.some((problem) => problem.startsWith("missing signing")) ? "INCOMPLETE" : "present"} (values are never printed)`);
  console.log("keystore.properties (git-ignored; only for a local signed build):");
  console.log(
    redactedKeystoreProperties(env)
      .trimEnd()
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n"),
  );
  if (!checkOnly) {
    console.log("plan:");
    steps.forEach((step, index) => {
      console.log(`  ${index + 1}. [${step.kind}] ${step.name}`);
      console.log(`     $ ${step.command}`);
      if (step.cwd) console.log(`     cwd: ${step.cwd}`);
      if (step.outputs?.length) console.log(`     out: ${step.outputs.join(", ")}`);
      if (step.requires) console.log(`     needs: ${step.requires}`);
    });
  }
  if (problems.length > 0) {
    console.log("problems:");
    for (const problem of problems) console.log(`  - ${problem}`);
  } else {
    console.log("release inputs ok");
  }
}

if (problems.length > 0) {
  process.exitCode = 1;
}
