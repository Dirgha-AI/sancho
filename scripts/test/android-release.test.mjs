import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  keystoreProperties,
  parseAndroidVersion,
  redactedKeystoreProperties,
  releasePlan,
  SIGNING_ENV,
  validateReleaseInputs,
} from "../lib/android-release.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const buildGradle = `
android {
  defaultConfig {
    versionCode 3
    versionName "0.2.2"
  }
  signingConfigs { release { } }
  buildTypes { release { signingConfig signingConfigs.release } }
}`;

const secrets = {
  ANDROID_KEYSTORE_PATH: "/tmp/sancho-test.keystore",
  ANDROID_KEYSTORE_PASSWORD: "s3cr3t-store-pass",
  ANDROID_KEY_ALIAS: "sancho-release",
  ANDROID_KEY_PASSWORD: "s3cr3t-key-pass",
};

const baseInputs = {
  env: secrets,
  packageVersion: "0.2.2",
  buildGradle,
  gradlewExists: true,
  webDistIndexHtmlExists: true,
  keystoreFileExists: true,
  keystorePropertiesIgnored: true,
};

describe("parseAndroidVersion", () => {
  it("reads versionCode and versionName from the Gradle file", () => {
    expect(parseAndroidVersion(buildGradle)).toEqual({ versionCode: 3, versionName: "0.2.2" });
  });

  it("returns undefined fields when they are absent", () => {
    expect(parseAndroidVersion("android { }")).toEqual({ versionCode: undefined, versionName: undefined });
  });
});

describe("validateReleaseInputs", () => {
  it("accepts complete inputs", () => {
    expect(validateReleaseInputs(baseInputs)).toEqual([]);
  });

  it("names every missing signing input", () => {
    const problems = validateReleaseInputs({ ...baseInputs, env: {}, keystoreFileExists: false });
    for (const key of SIGNING_ENV) {
      expect(problems.some((problem) => problem.includes(key))).toBe(true);
    }
  });

  it("refuses a keystore path that does not exist", () => {
    const problems = validateReleaseInputs({ ...baseInputs, keystoreFileExists: false });
    expect(problems).toEqual(["ANDROID_KEYSTORE_PATH does not point to an existing keystore file"]);
  });

  it("refuses an unignored keystore.properties", () => {
    const problems = validateReleaseInputs({ ...baseInputs, keystorePropertiesIgnored: false });
    expect(problems.some((problem) => problem.includes("keystore.properties"))).toBe(true);
  });

  it("refuses a versionName that drifted from the package version", () => {
    const problems = validateReleaseInputs({ ...baseInputs, packageVersion: "0.3.0" });
    expect(problems.some((problem) => problem.includes("does not match package version"))).toBe(true);
  });

  it("refuses a missing versionCode", () => {
    const problems = validateReleaseInputs({
      ...baseInputs,
      buildGradle: buildGradle.replace("versionCode 3", ""),
    });
    expect(problems.some((problem) => problem.includes("versionCode"))).toBe(true);
  });

  it("refuses a build.gradle without the release signing config", () => {
    const problems = validateReleaseInputs({
      ...baseInputs,
      buildGradle: "android { defaultConfig { versionCode 1 versionName \"0.2.2\" } }",
    });
    expect(problems.some((problem) => problem.includes("signingConfigs block"))).toBe(true);
    expect(problems.some((problem) => problem.includes("does not apply signingConfigs.release"))).toBe(true);
  });
});

describe("signing material", () => {
  it("keeps values out of the redacted view", () => {
    const redacted = redactedKeystoreProperties(secrets);
    for (const value of Object.values(secrets)) {
      expect(redacted).not.toContain(value);
    }
    expect(redacted).toContain("storePassword=<redacted>");
    expect(redactedKeystoreProperties({})).toContain("storePassword=<missing>");
  });

  it("writes the real values only for the local git-ignored file", () => {
    const properties = keystoreProperties(secrets);
    expect(properties).toContain(`storeFile=${secrets.ANDROID_KEYSTORE_PATH}`);
    expect(properties).toContain(`keyAlias=${secrets.ANDROID_KEY_ALIAS}`);
  });
});

describe("releasePlan", () => {
  const plan = releasePlan();

  it("builds both the AAB and the APK before any upload", () => {
    const names = plan.map((step) => step.name);
    expect(names).toContain("bundle-release-aab");
    expect(names).toContain("assemble-release-apk");
    expect(names.indexOf("bundle-release-aab")).toBeLessThan(names.indexOf("play-upload"));
  });

  it("marks toolchain and external steps instead of pretending they run here", () => {
    expect(plan.find((step) => step.name === "bundle-release-aab")?.kind).toBe("toolchain");
    expect(plan.find((step) => step.name === "play-upload")?.kind).toBe("external");
    expect(plan.find((step) => step.name === "play-upload")?.requires).toMatch(/Play Console/);
  });

  it("carries no secret value", () => {
    const text = JSON.stringify(plan);
    for (const value of Object.values(secrets)) {
      expect(text).not.toContain(value);
    }
  });
});

describe("release-android CLI (dry run)", () => {
  function fixtureDist() {
    const dir = mkdtempSync(join(tmpdir(), "sancho-release-dist-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><div id=\"root\"></div>");
    return dir;
  }

  function run(env) {
    const keystore = join(mkdtempSync(join(tmpdir(), "sancho-keystore-")), "release.keystore");
    writeFileSync(keystore, "not a real keystore");
    return spawnSync(process.execPath, ["scripts/release-android.mjs", "--json", "--dist", fixtureDist()], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, ...env, ANDROID_KEYSTORE_PATH: keystore },
    });
  }

  it("prints a plan and exits 0 with complete signing inputs", () => {
    const result = run(secrets);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("bundle-release-aab");
    for (const value of Object.values(secrets)) {
      expect(result.stdout).not.toContain(value);
    }
    expect(result.stdout).not.toContain(join("sancho-keystore-"));
  });

  it("fails closed and names the missing input", () => {
    const result = run({ ...secrets, ANDROID_KEY_PASSWORD: "" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ANDROID_KEY_PASSWORD");
  });
});
