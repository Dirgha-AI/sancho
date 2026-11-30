import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findPhysicalDirection } from "./physical-direction";
import { SRC_ROOT, readSourceFiles } from "./source-scan";

const TEST_FILE = /\.(?:property\.)?test\.tsx?$/;

const files = [
  ...readSourceFiles(join(SRC_ROOT, "ui")),
  ...readSourceFiles(join(SRC_ROOT, "i18n")),
].filter((file) => !TEST_FILE.test(file.path) && !file.path.endsWith("ui/physical-direction.ts"));

describe("logical properties", () => {
  it("scans a non-trivial set of design-system and i18n files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("uses no physical direction classes or CSS properties in src/ui or src/i18n", () => {
    const offenders = files
      .map((file) => ({ path: file.path, found: findPhysicalDirection(file.text) }))
      .filter((offender) => offender.found !== undefined);
    expect(offenders).toEqual([]);
  });
});

describe("findPhysicalDirection", () => {
  it("flags each physical form the design system must not use", () => {
    for (const sample of ["ml-4", "-mr-2", "pl-1", "pr-3", "left-1/2", "right-0", "text-left", "text-right"]) {
      expect(findPhysicalDirection(`class="${sample}"`), sample).toBeDefined();
    }
    expect(findPhysicalDirection("margin-left: 1px")).toBeDefined();
    expect(findPhysicalDirection("padding-right: 1px")).toBeDefined();
    expect(findPhysicalDirection("  left: 0;")).toBeDefined();
  });

  it("accepts the logical forms", () => {
    for (const sample of ["ms-4", "me-2", "ps-1", "pe-3", "start-1/2", "end-0", "text-start", "text-end", "-translate-x-1/2"]) {
      expect(findPhysicalDirection(`class="${sample}"`), sample).toBeUndefined();
    }
  });
});
