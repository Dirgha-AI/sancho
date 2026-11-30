import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Mascot from "../Mascot";
import { MASCOT_STATES } from "../types";

describe("Mascot", () => {
  it.each(MASCOT_STATES)("renders the %s state as decorative SVG", (state) => {
    const html = renderToStaticMarkup(<Mascot state={state} audio={null} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`data-state="${state}"`);
    expect(html).not.toMatch(/>[^<]+</);
  });

  it("does not import icon packages", () => {
    const source = readFileSync(resolve(__dirname, "../Mascot.tsx"), "utf8");
    expect(source).not.toMatch(/lucide|@phosphor-icons/);
  });
});
