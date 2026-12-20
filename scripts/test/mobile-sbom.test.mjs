import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  androidComponents,
  buildSbom,
  classifyRuntimeLicence,
  componentProblems,
  deterministicUuid,
  mergeGradleComponents,
  npmPurl,
  parseGradleVariables,
  webComponents,
  withRegisterFallback,
} from "../lib/mobile-sbom.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("classifyRuntimeLicence", () => {
  it("denies every strong-copyleft family", () => {
    for (const licence of ["GPL-3.0-only", "AGPL-3.0", "LGPL-2.1", "SSPL-1.0", "BUSL-1.1", "BSL-1.1", "Elastic-2.0", "CC-BY-NC-4.0"]) {
      expect(classifyRuntimeLicence(licence).status, licence).toBe("denied");
    }
  });

  it("flags weak copyleft for review instead of silently allowing it", () => {
    expect(classifyRuntimeLicence("MPL-2.0").status).toBe("review");
    expect(classifyRuntimeLicence("EPL-2.0").status).toBe("review");
  });

  it("allows the permissive licences the repository ships", () => {
    for (const licence of ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "OFL-1.1", "Unlicense"]) {
      expect(classifyRuntimeLicence(licence).status, licence).toBe("allowed");
    }
  });

  it("treats a missing licence as unknown, never as allowed", () => {
    expect(classifyRuntimeLicence(undefined).status).toBe("unknown");
  });

  it("evaluates every part of a licence expression", () => {
    expect(classifyRuntimeLicence("MIT OR Apache-2.0").status).toBe("allowed");
    expect(classifyRuntimeLicence("MIT OR GPL-3.0-only").status).toBe("denied");
    expect(classifyRuntimeLicence("MPL-2.0 OR MIT").status).toBe("review");
  });
});

describe("componentProblems", () => {
  it("reports copyleft and keeps a permissive set at zero", () => {
    const problems = componentProblems([
      { name: "ok", version: "1.0.0", licence: "MIT" },
      { name: "bad", version: "2.0.0", licence: "GPL-3.0-only" },
      { name: "weak", version: "3.0.0", licence: "MPL-2.0" },
    ]);
    expect(problems.copyleft).toHaveLength(1);
    expect(problems.copyleft[0]).toContain("bad@2.0.0");
    expect(problems.review).toHaveLength(1);
  });
});

describe("deterministic output", () => {
  const components = [
    { name: "zod", version: "4.6.7", licence: "MIT", purl: npmPurl("zod", "4.6.7") },
    { name: "react", version: "19.3.1", licence: "MIT", purl: npmPurl("react", "19.3.1") },
  ];

  it("produces the same bytes for the same content", () => {
    const a = JSON.stringify(buildSbom({ name: "sancho", version: "0.2.2", components }));
    const b = JSON.stringify(buildSbom({ name: "sancho", version: "0.2.2", components: [...components].reverse() }));
    expect(a).toBe(b);
  });

  it("changes the serial number when the content changes", () => {
    const a = buildSbom({ name: "sancho", version: "0.2.2", components });
    const b = buildSbom({ name: "sancho", version: "0.2.2", components: components.slice(0, 1) });
    expect(a.serialNumber).not.toBe(b.serialNumber);
    expect(a.serialNumber).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("emits a timestamp only when one is supplied", () => {
    expect(buildSbom({ name: "sancho", version: "0.2.2", components }).metadata).not.toHaveProperty("timestamp");
    expect(
      buildSbom({ name: "sancho", version: "0.2.2", components, timestamp: "2026-01-01T00:00:00.000Z" }).metadata,
    ).toHaveProperty("timestamp", "2026-01-01T00:00:00.000Z");
  });

  it("derives a stable UUID v5-shaped serial seed", () => {
    expect(deterministicUuid("same")).toBe(deterministicUuid("same"));
    expect(deterministicUuid("same")).not.toBe(deterministicUuid("other"));
  });

  it("keeps one entry per ref and prefers the copy that carries a licence", () => {
    const sbom = buildSbom({
      name: "sancho",
      version: "0.2.2",
      components: [
        { name: "@capacitor/android", version: "9.2.0", purl: "pkg:npm/%40capacitor/android@9.2.0" },
        { name: "@capacitor/android", version: "9.2.0", licence: "MIT", purl: "pkg:npm/%40capacitor/android@9.2.0" },
      ],
    });
    expect(sbom.components).toHaveLength(1);
    expect(sbom.components[0].licenses).toEqual([{ license: { id: "MIT" } }]);
  });
});

describe("withRegisterFallback", () => {
  it("fills a missing licence from the register by name and version", () => {
    const [filled, untouched] = withRegisterFallback(
      [
        { name: "@capacitor/core", version: "9.2.0" },
        { name: "mystery", version: "1.0.0" },
      ],
      [{ name: "@capacitor/core", version: "9.2.0", licence: "MIT", purpose: "bridge" }],
    );
    expect(filled.licence).toBe("MIT");
    expect(untouched.licence).toBeUndefined();
  });
});

describe("webComponents", () => {
  it("resolves installed versions and skips first-party workspaces", () => {
    const components = webComponents(
      { dependencies: { react: "19.3.1", "@sancho/core": "0.0.0", unknown: "1.2.3" } },
      (name) => (name === "react" ? { version: "19.3.1", license: "MIT" } : undefined),
    );
    expect(components.map((component) => component.name)).toEqual(["react", "unknown"]);
    expect(components[0].purl).toBe("pkg:npm/react@19.3.1");
    expect(components[1]).toMatchObject({ version: "1.2.3", licence: undefined });
  });
});

describe("androidComponents", () => {
  const variablesGradle = `
ext {
    minSdkVersion = 24
    androidxAppCompatVersion = '1.7.1'
    androidxCoordinatorLayoutVersion = '1.3.0'
    coreSplashScreenVersion = '1.2.0'
}`;

  it("parses the ext block", () => {
    expect(parseGradleVariables(variablesGradle)).toMatchObject({ androidxAppCompatVersion: "1.7.1", coreSplashScreenVersion: "1.2.0" });
  });

  it("maps the declared Android libraries to Maven purls", () => {
    const components = androidComponents({ variablesGradle, capacitorAndroidVersion: "9.2.0" });
    expect(components.map((component) => component.purl)).toEqual([
      "pkg:maven/androidx.appcompat/appcompat@1.7.1",
      "pkg:maven/androidx.coordinatorlayout/coordinatorlayout@1.3.0",
      "pkg:maven/androidx.core/core-splashscreen@1.2.0",
      "pkg:npm/%40capacitor/android@9.2.0",
    ]);
    expect(componentProblems(components).copyleft).toEqual([]);
  });
});

describe("mergeGradleComponents", () => {
  it("keeps Maven components and their licence from a Gradle-produced SBOM", () => {
    const merged = mergeGradleComponents({
      components: [
        { type: "library", group: "org.jetbrains.kotlin", name: "kotlin-stdlib", version: "2.1.0", purl: "pkg:maven/org.jetbrains.kotlin/kotlin-stdlib@2.1.0", licenses: [{ license: { id: "Apache-2.0" } }] },
        { type: "library", name: "not-maven", version: "1.0.0", licenses: [{ license: { id: "MIT" } }] },
      ],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ name: "org.jetbrains.kotlin:kotlin-stdlib", licence: "Apache-2.0" });
  });
});

describe("this repository's runtime set", () => {
  it("has zero copyleft runtime dependencies", () => {
    const webDir = join(repoRoot, "apps/web");
    const manifest = JSON.parse(readFileSync(join(webDir, "package.json"), "utf8"));
    const components = webComponents(manifest, (name) => {
      const candidate = [join(webDir, "node_modules", name), join(repoRoot, "node_modules", name)]
        .map((dir) => join(dir, "package.json"))
        .find((file) => existsSync(file));
      return candidate ? JSON.parse(readFileSync(candidate, "utf8")) : undefined;
    });
    const android = androidComponents({
      variablesGradle: readFileSync(join(webDir, "android/variables.gradle"), "utf8"),
    });
    expect(componentProblems([...components, ...android]).copyleft).toEqual([]);
  });
});
