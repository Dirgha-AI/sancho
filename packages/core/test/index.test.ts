import { describe, expect, it } from "vitest";
import { CORE_PACKAGE_NAME } from "../src/index.js";

describe("@sancho/core", () => {
  it("exports the package name", () => {
    expect(CORE_PACKAGE_NAME).toBe("@sancho/core");
  });
});
