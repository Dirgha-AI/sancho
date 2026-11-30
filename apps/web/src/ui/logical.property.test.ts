import { join } from "node:path";
import fc from "fast-check";
import { describe, it } from "vitest";
import { findPhysicalDirection } from "./physical-direction";
import { SRC_ROOT, readSourceFiles } from "./source-scan";

const TEST_FILE = /\.(?:property\.)?test\.tsx?$/;
const files = [...readSourceFiles(join(SRC_ROOT, "ui")), ...readSourceFiles(join(SRC_ROOT, "i18n"))].filter(
  (file) => !TEST_FILE.test(file.path) && !file.path.endsWith("ui/physical-direction.ts"),
);

// Property 8: for any file under src/ui or src/i18n, no class or CSS property uses a physical direction.
// Validates Requirement 4.2.
describe("Property 8: no physical direction in design-system files", () => {
  it("holds for any scanned file", () => {
    fc.assert(
      fc.property(fc.constantFrom(...files), (file) => findPhysicalDirection(file.text) === undefined),
    );
  });
});
