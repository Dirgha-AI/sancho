/**
 * Pure planning/validation for a signed Android release. No toolchain is
 * invoked here: the CLI prints the exact Gradle commands and checks every
 * input it can see from the repository, so a release can be rehearsed on a
 * machine without the Android SDK.
 *
 * Signing material is read from the environment only. Values are never
 * returned in a plan or printed; `redactedKeystoreProperties` shows which
 * inputs are present, not what they are.
 */

/** Every signing input a release needs. Presence is checked; values are never logged. */
export const SIGNING_ENV = Object.freeze([
  "ANDROID_KEYSTORE_PATH",
  "ANDROID_KEYSTORE_PASSWORD",
  "ANDROID_KEY_ALIAS",
  "ANDROID_KEY_PASSWORD",
]);

/**
 * @param {string} buildGradle
 * @returns {{ versionCode?: number; versionName?: string }}
 */
export function parseAndroidVersion(buildGradle) {
  const code = buildGradle.match(/\bversionCode\s+(\d+)/);
  const name = buildGradle.match(/\bversionName\s+"([^"]+)"/);
  return {
    versionCode: code ? Number(code[1]) : undefined,
    versionName: name?.[1],
  };
}

/**
 * The real `keystore.properties` body for a local signed build. Callers must
 * write it to a git-ignored path with owner-only permissions and delete it
 * afterwards; it is never part of the plan output.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function keystoreProperties(env) {
  return [
    `storeFile=${env.ANDROID_KEYSTORE_PATH ?? ""}`,
    `storePassword=${env.ANDROID_KEYSTORE_PASSWORD ?? ""}`,
    `keyAlias=${env.ANDROID_KEY_ALIAS ?? ""}`,
    `keyPassword=${env.ANDROID_KEY_PASSWORD ?? ""}`,
  ].join("\n") + "\n";
}

/**
 * What the plan may show: keys and presence, never a value.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function redactedKeystoreProperties(env) {
  const present = (key) => ((env[key] ?? "").trim() === "" ? "<missing>" : "<redacted>");
  return [
    `storeFile=${present("ANDROID_KEYSTORE_PATH")}`,
    `storePassword=${present("ANDROID_KEYSTORE_PASSWORD")}`,
    `keyAlias=${present("ANDROID_KEY_ALIAS")}`,
    `keyPassword=${present("ANDROID_KEY_PASSWORD")}`,
  ].join("\n") + "\n";
}

/**
 * @typedef {{
 *   name: string;
 *   command: string;
 *   cwd?: string;
 *   kind: "local" | "toolchain" | "external";
 *   outputs?: readonly string[];
 *   requires?: string;
 * }} ReleaseStep
 */

/**
 * The command plan. "local" steps run in this repository checkout;
 * "toolchain" steps need the Android SDK/JDK; "external" steps need
 * credentials or hardware this repository does not hold.
 *
 * @returns {ReleaseStep[]}
 */
export function releasePlan() {
  const android = "apps/web/android";
  return [
    {
      name: "check-release-inputs",
      command: "node scripts/release-android.mjs --check",
      kind: "local",
    },
    {
      name: "build-web-and-sync-capacitor",
      command: "npm run android:sync -w @sancho/web",
      kind: "local",
    },
    {
      name: "bundle-release-aab",
      command: "./gradlew :app:bundleRelease",
      cwd: android,
      kind: "toolchain",
      outputs: [`${android}/app/build/outputs/bundle/release/app-release.aab`],
      requires: "JDK 21, Android SDK 36, ANDROID_HOME",
    },
    {
      name: "assemble-release-apk",
      command: "./gradlew :app:assembleRelease",
      cwd: android,
      kind: "toolchain",
      outputs: [`${android}/app/build/outputs/apk/release/app-release.apk`],
      requires: "JDK 21, Android SDK 36, ANDROID_HOME",
    },
    {
      name: "lint-and-unit-tests",
      command: "./gradlew :app:lintRelease :app:testReleaseUnitTest",
      cwd: android,
      kind: "toolchain",
      requires: "JDK 21, Android SDK 36",
    },
    {
      name: "verify-apk-signature",
      command:
        "apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk",
      cwd: android,
      kind: "toolchain",
      requires: "Android build-tools (apksigner)",
    },
    {
      name: "verify-aab",
      command: "bundletool validate --bundle app/build/outputs/bundle/release/app-release.aab",
      cwd: android,
      kind: "external",
      requires: "bundletool",
    },
    {
      name: "play-upload",
      command:
        "bundletool upload-apks --bundle=app-release.aab --output=app-release.apks (or the Play Console upload)",
      kind: "external",
      requires: "Play Console account, service-account credentials, closed testing track",
    },
  ];
}

/**
 * @typedef {{
 *   env: Readonly<Record<string, string | undefined>>;
 *   packageVersion: string;
 *   buildGradle: string;
 *   gradlewExists: boolean;
 *   webDistIndexHtmlExists: boolean;
 *   keystoreFileExists: boolean;
 *   keystorePropertiesIgnored: boolean;
 * }} ReleaseInputs
 */

/**
 * Returns one line per problem; an empty list means the release inputs are
 * complete and the plan is safe to hand to a toolchain.
 *
 * @param {ReleaseInputs} input
 * @returns {string[]}
 */
export function validateReleaseInputs(input) {
  /** @type {string[]} */
  const problems = [];

  for (const key of SIGNING_ENV) {
    if ((input.env[key] ?? "").trim() === "") {
      problems.push(`missing signing input ${key} (set it in the environment; never commit it)`);
    }
  }
  if ((input.env.ANDROID_KEYSTORE_PATH ?? "").trim() !== "" && !input.keystoreFileExists) {
    problems.push("ANDROID_KEYSTORE_PATH does not point to an existing keystore file");
  }
  if (!input.keystorePropertiesIgnored) {
    problems.push("apps/web/android/keystore.properties is not git-ignored");
  }
  if (!/signingConfigs\s*\{/.test(input.buildGradle)) {
    problems.push("apps/web/android/app/build.gradle has no signingConfigs block");
  }
  if (!/signingConfig\s+signingConfigs\.release/.test(input.buildGradle)) {
    problems.push("apps/web/android/app/build.gradle does not apply signingConfigs.release");
  }
  if (!input.gradlewExists) {
    problems.push("apps/web/android/gradlew is missing");
  }
  if (!input.webDistIndexHtmlExists) {
    problems.push("apps/web/dist/index.html is missing: run the web build first");
  }

  const version = parseAndroidVersion(input.buildGradle);
  if (version.versionCode === undefined || !Number.isInteger(version.versionCode) || version.versionCode < 1) {
    problems.push("apps/web/android/app/build.gradle has no positive integer versionCode");
  }
  if (version.versionName === undefined) {
    problems.push("apps/web/android/app/build.gradle has no versionName");
  } else if (version.versionName !== input.packageVersion) {
    problems.push(
      `Android versionName ${version.versionName} does not match package version ${input.packageVersion}`,
    );
  }
  return problems;
}
