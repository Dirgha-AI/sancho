import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, it } from "vitest";
import {
  BOUNDARY_MIN_RATIO,
  BOUNDARY_PAIRS,
  TEXT_MIN_RATIO,
  TEXT_PAIRS,
  contrastRatio,
  readPalettes,
} from "./contrast-tokens";

// Property 7: for any text or boundary token pair in theme.css, in both themes, the contrast ratio meets
// the minimum for its kind. Validates Requirement 1.3.
describe("Property 7: theme pairs meet contrast minimums", () => {
  const palettes = readPalettes(readFileSync(new URL("./theme.css", import.meta.url), "utf8"));
  const themes = [palettes.light, palettes.dark];
  const textCases = TEXT_PAIRS.map(([fg, bg]) => ({ kind: "text" as const, fg, bg, min: TEXT_MIN_RATIO }));
  const boundaryCases = BOUNDARY_PAIRS.map(([fg, bg]) => ({
    kind: "boundary" as const,
    fg,
    bg,
    min: BOUNDARY_MIN_RATIO,
  }));
  const cases = [...textCases, ...boundaryCases];

  it("holds for any pair and any theme", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...cases),
        fc.constantFrom(0, 1),
        (pair, themeIndex) => {
          const palette = themes[themeIndex];
          if (palette === undefined) {
            throw new Error("theme index out of range");
          }
          const ratio = contrastRatio(palette[pair.fg]!, palette[pair.bg]!);
          return ratio >= pair.min;
        },
      ),
    );
  });
});
