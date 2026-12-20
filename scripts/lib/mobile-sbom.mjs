/**
 * CycloneDX SBOM for the mobile/web artifacts, with a copyleft policy gate.
 *
 * The npm side resolves the real installed tree (the same data the licence
 * register uses). The Android side lists the platform libraries the app
 * declares directly plus Capacitor; the full Gradle dependency graph needs
 * the Android toolchain, so a CycloneDX file produced there can be merged in
 * (`mergeGradleComponents`) rather than guessed here.
 *
 * Output is deterministic: components are sorted and deduplicated, the
 * serial number is derived from the content, and the timestamp is emitted
 * only when the caller supplies one (SOURCE_DATE_EPOCH or --timestamp).
 */
import { createHash } from "node:crypto";

/** Licences that must never ship in a runtime artifact. */
const DENIED = [
  /^A?GPL/i,
  /^LGPL/i,
  /^SSPL/i,
  /^BUSL/i,
  /^BSL-1\.1$/i,
  /^Elastic/i,
  /^CC-BY-NC/i,
  /^Commons-Clause/i,
  /^JSON$/i,
  /^EUPL/i,
  /^OSL/i,
  /^CDDL/i,
  /^CPL/i,
  /^IPL/i,
  /^MS-RL/i,
  /^Sleepycat/i,
];
/** Weak copyleft: allowed by the repository policy, but an SBOM consumer must see it. */
const REVIEW = [/^MPL/i, /^EPL/i, /^Artistic/i, /^CC-BY-SA/i];

/**
 * @param {string} text
 * @returns {"allowed" | "review" | "denied" | "unknown"}
 */
function classifySingle(text) {
  if (text.trim() === "") return "unknown";
  if (DENIED.some((pattern) => pattern.test(text))) return "denied";
  if (REVIEW.some((pattern) => pattern.test(text))) return "review";
  return "allowed";
}

/**
 * Classifies one licence field. Expressions are split on OR/AND and the
 * strictest part wins: a dual-licensed "MIT OR GPL-3.0" package is still
 * reported as copyleft so a human decides, never the gate silently.
 *
 * @param {string | undefined} licence
 * @returns {{ status: "allowed" | "review" | "denied" | "unknown"; reason: string }}
 */
export function classifyRuntimeLicence(licence) {
  const text = (licence ?? "").trim();
  if (text === "") return { status: "unknown", reason: "licence field is missing" };
  const parts = text.split(/\s+(?:OR|AND)\s+/i);
  const statuses = parts.map(classifySingle);
  if (statuses.includes("denied")) return { status: "denied", reason: `copyleft licence "${text}"` };
  if (statuses.includes("review")) return { status: "review", reason: `weak copyleft "${text}" needs review` };
  if (statuses.includes("unknown")) return { status: "unknown", reason: `licence "${text}" is not understood` };
  return { status: "allowed", reason: "" };
}

/**
 * @typedef {{ name: string; version: string; licence?: string; purl?: string; scope?: "required" | "optional" }} SbomComponent
 */

/**
 * Reports every component that must not ship, plus the ones that need a
 * human decision. Empty `copyleft` is the release gate (0 copyleft).
 *
 * @param {readonly SbomComponent[]} components
 * @returns {{ copyleft: string[]; review: string[]; unknown: string[] }}
 */
export function componentProblems(components) {
  const result = { copyleft: [], review: [], unknown: [] };
  for (const component of components) {
    const { status, reason } = classifyRuntimeLicence(component.licence);
    const label = `${component.name}@${component.version}: ${reason}`;
    if (status === "denied") result.copyleft.push(label);
    else if (status === "review") result.review.push(label);
    else if (status === "unknown") result.unknown.push(label);
  }
  return result;
}

/**
 * @param {SbomComponent} component
 * @returns {string}
 */
export function componentRef(component) {
  return component.purl ?? `${component.name}@${component.version}`;
}

/**
 * @param {SbomComponent} component
 */
function licensesFor(component) {
  const text = (component.licence ?? "").trim();
  if (text === "") return [];
  if (/\b(OR|AND)\b/i.test(text)) return [{ expression: text }];
  if (/^[A-Za-z0-9.+-]+$/.test(text) && !/^unknown$/i.test(text)) return [{ license: { id: text } }];
  return [{ license: { name: text } }];
}

/**
 * A stable UUID-shaped serial number derived from the SBOM content.
 *
 * @param {string} seed
 * @returns {string}
 */
export function deterministicUuid(seed) {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20, 32).join("")}`;
}

/**
 * @param {{
 *   name: string;
 *   version: string;
 *   components: readonly SbomComponent[];
 *   timestamp?: string;
 * }} input
 */
export function buildSbom(input) {
  const byRef = new Map();
  // Deterministic dedupe: same ref, prefer a component that carries a licence.
  const ordered = [...input.components].sort(
    (a, b) =>
      componentRef(a).localeCompare(componentRef(b)) ||
      Number(b.licence !== undefined) - Number(a.licence !== undefined) ||
      String(a.licence ?? "").localeCompare(String(b.licence ?? "")),
  );
  for (const component of ordered) {
    const ref = componentRef(component);
    if (!byRef.has(ref)) byRef.set(ref, component);
  }
  const components = [...byRef.values()].sort((a, b) => componentRef(a).localeCompare(componentRef(b)));
  const rootRef = `pkg:generic/${input.name}@${input.version}`;
  const seed = JSON.stringify({
    name: input.name,
    version: input.version,
    components: components.map((component) => [componentRef(component), component.licence ?? ""]),
  });
  /** @type {Record<string, unknown>} */
  const metadata = {
    tools: [{ vendor: "Dirgha AI", name: "sancho-mobile-sbom", version: "1" }],
    component: {
      type: "application",
      "bom-ref": rootRef,
      name: input.name,
      version: input.version,
      purl: rootRef,
    },
  };
  if (input.timestamp !== undefined) metadata.timestamp = input.timestamp;
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    serialNumber: `urn:uuid:${deterministicUuid(seed)}`,
    metadata,
    components: components.map((component) => {
      const ref = componentRef(component);
      return {
        type: "library",
        "bom-ref": ref,
        name: component.name,
        version: component.version,
        ...(component.purl ? { purl: component.purl } : {}),
        scope: component.scope ?? "required",
        licenses: licensesFor(component),
      };
    }),
    dependencies: [
      {
        ref: rootRef,
        dependsOn: components.map(componentRef),
      },
    ],
  };
}

/**
 * @param {string} name
 * @param {string} version
 */
export function npmPurl(name, version) {
  return `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;
}

/**
 * Runtime npm components of one workspace, resolved from what is installed.
 *
 * @param {{ dependencies?: Record<string, string> }} manifest
 * @param {(name: string) => { version?: string; license?: string } | undefined} resolveInstalled
 * @returns {SbomComponent[]}
 */
export function webComponents(manifest, resolveInstalled) {
  const components = [];
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (name.startsWith("@sancho/")) continue;
    const installed = resolveInstalled(name);
    const version = installed?.version ?? String(spec);
    components.push({
      name,
      version,
      licence: installed?.license,
      purl: npmPurl(name, version),
      scope: "required",
    });
  }
  return components;
}

/**
 * Parses the `ext { key = 'value' }` block of variables.gradle.
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseGradleVariables(text) {
  /** @type {Record<string, string>} */
  const variables = {};
  for (const match of text.matchAll(/^\s*(\w+)\s*=\s*'([^']+)'/gm)) variables[match[1]] = match[2];
  return variables;
}

/** Android runtime libraries the app declares directly, with their licence. */
const ANDROID_LIBRARIES = [
  { group: "androidx.appcompat", artifact: "appcompat", variable: "androidxAppCompatVersion", licence: "Apache-2.0" },
  { group: "androidx.coordinatorlayout", artifact: "coordinatorlayout", variable: "androidxCoordinatorLayoutVersion", licence: "Apache-2.0" },
  { group: "androidx.core", artifact: "core-splashscreen", variable: "coreSplashScreenVersion", licence: "Apache-2.0" },
];

/**
 * The declared Android runtime components. `minSdk`/`targetSdk` are recorded
 * as metadata elsewhere; this list is about shipped libraries.
 *
 * @param {{ variablesGradle: string; capacitorAndroidVersion?: string }} input
 * @returns {SbomComponent[]}
 */
export function androidComponents(input) {
  const variables = parseGradleVariables(input.variablesGradle);
  const components = [];
  for (const library of ANDROID_LIBRARIES) {
    const version = variables[library.variable];
    if (version === undefined) continue;
    components.push({
      name: `${library.group}:${library.artifact}`,
      version,
      licence: library.licence,
      purl: `pkg:maven/${library.group}/${library.artifact}@${version}`,
      scope: "required",
    });
  }
  if (input.capacitorAndroidVersion) {
    components.push({
      name: "@capacitor/android",
      version: input.capacitorAndroidVersion,
      licence: "MIT",
      purl: npmPurl("@capacitor/android", input.capacitorAndroidVersion),
      scope: "required",
    });
  }
  return components;
}

/**
 * Fills a missing licence from the repository's licence register (the same
 * docs/licences.md the licence gate reads) instead of guessing.
 *
 * @param {readonly SbomComponent[]} components
 * @param {readonly { name: string; version: string; licence: string }[]} register
 * @returns {SbomComponent[]}
 */
export function withRegisterFallback(components, register) {
  return components.map((component) => {
    if (component.licence !== undefined) return component;
    const row =
      register.find((candidate) => candidate.name === component.name && candidate.version === component.version) ??
      register.find((candidate) => candidate.name === component.name);
    return row ? { ...component, licence: row.licence } : component;
  });
}

/**
 * @param {unknown} entry
 * @returns {string | undefined}
 */
function licenceText(entry) {
  if (entry === null || typeof entry !== "object") return undefined;
  const licenses = /** @type {{ licenses?: unknown }} */ (entry).licenses;
  if (!Array.isArray(licenses)) return undefined;
  const parts = [];
  for (const item of licenses) {
    if (item === null || typeof item !== "object") continue;
    const licence = /** @type {{ license?: { id?: string; name?: string }; expression?: string }} */ (item);
    if (licence.expression) parts.push(licence.expression);
    else if (licence.license?.id) parts.push(licence.license.id);
    else if (licence.license?.name) parts.push(licence.license.name);
  }
  return parts.length > 0 ? parts.join(" OR ") : undefined;
}

/**
 * Merges the Maven/Gradle components of a CycloneDX file produced by the
 * Android toolchain (e.g. the CycloneDX Gradle plugin) into this SBOM.
 *
 * @param {{ components?: unknown[] }} gradleSbom
 * @returns {SbomComponent[]}
 */
export function mergeGradleComponents(gradleSbom) {
  /** @type {SbomComponent[]} */
  const components = [];
  for (const raw of gradleSbom.components ?? []) {
    if (raw === null || typeof raw !== "object") continue;
    const entry = /** @type {{ type?: string; group?: string; name?: string; version?: string; purl?: string }} */ (raw);
    const purl = entry.purl ?? "";
    if (!purl.startsWith("pkg:maven/")) continue;
    if (!entry.name || !entry.version) continue;
    components.push({
      name: entry.group ? `${entry.group}:${entry.name}` : entry.name,
      version: entry.version,
      licence: licenceText(raw),
      purl,
      scope: "required",
    });
  }
  return components;
}
