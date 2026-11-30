import { describe, expect, it } from "vitest";
import { renderNotices } from "../lib/notices.mjs";

describe("renderNotices", () => {
  it("sorts rows by name and version deterministically", () => {
    const rows = [
      { name: "zeta", version: "1.0.0", licence: "MIT", purpose: "Z" },
      { name: "alpha", version: "2.0.0", licence: "MIT", purpose: "A2" },
      { name: "alpha", version: "1.0.0", licence: "MIT", purpose: "A1" },
    ];
    const output = renderNotices(rows);
    expect(output.indexOf("| alpha | 1.0.0")).toBeLessThan(output.indexOf("| alpha | 2.0.0"));
    expect(output.indexOf("| alpha | 2.0.0")).toBeLessThan(output.indexOf("| zeta | 1.0.0"));
    expect(renderNotices(rows)).toBe(output);
  });
});
