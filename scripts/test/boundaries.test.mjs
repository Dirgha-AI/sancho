import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findBoundaryViolations } from "../lib/boundaries.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

/** @param {string} relativeDir */
function readSources(relativeDir) {
  const absoluteDir = path.join(repoRoot, relativeDir);
  return readdirSync(absoluteDir, { recursive: true })
    .map((name) => String(name).replaceAll("\\", "/"))
    .filter((name) => SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext)))
    .map((name) => ({
      path: `${relativeDir}/${name}`,
      source: readFileSync(path.join(absoluteDir, name), "utf8"),
    }));
}

describe("findBoundaryViolations", () => {
  it("finds no violations in the real apps/web/src and apps/api/src", () => {
    const files = [...readSources("apps/web/src"), ...readSources("apps/api/src")];
    expect(files.length).toBeGreaterThan(0);
    expect(findBoundaryViolations(files)).toEqual([]);
  });

  it("allows relative imports that stay inside the app", () => {
    const files = [
      { path: "apps/web/src/a.tsx", source: `import { x } from "./b";` },
      { path: "apps/web/src/lib/c/d.ts", source: `import "../../util";` },
    ];
    expect(findBoundaryViolations(files)).toEqual([]);
  });

  it("reports a relative import that climbs into another app", () => {
    const files = [
      { path: "apps/web/src/a/b.ts", source: `export * from "../../../../api/src/server";` },
    ];
    expect(findBoundaryViolations(files)).toHaveLength(1);
  });

  it("ignores bare package specifiers such as @sancho/core", () => {
    const files = [{ path: "apps/api/src/a.ts", source: `import { CORE_PACKAGE_NAME } from "@sancho/core";` }];
    expect(findBoundaryViolations(files)).toEqual([]);
  });
});
