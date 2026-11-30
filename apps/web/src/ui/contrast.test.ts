import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BOUNDARY_MIN_RATIO,
  BOUNDARY_PAIRS,
  TEXT_MIN_RATIO,
  TEXT_PAIRS,
  contrastRatio,
  readPalettes,
} from "./contrast-tokens";

const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const palettes = readPalettes(css);
const themes = [
  ["light", palettes.light],
  ["dark", palettes.dark],
] as const;

describe("theme.css colour tokens", () => {
  it("define every token used by a contrast pair in both themes", () => {
    for (const [, palette] of themes) {
      for (const [foreground, background] of [...TEXT_PAIRS, ...BOUNDARY_PAIRS]) {
        expect(palette[foreground], `missing --color-${foreground}`).toBeDefined();
        expect(palette[background], `missing --color-${background}`).toBeDefined();
      }
    }
  });

  it("keeps the prefers-color-scheme dark values identical to the data-theme dark values", () => {
    expect(palettes.mediaDark).toEqual(palettes.dark);
  });
});

describe("contrast ratios", () => {
  for (const [name, palette] of themes) {
    for (const [foreground, background] of TEXT_PAIRS) {
      it(`${name}: text ${foreground} on ${background} reaches ${TEXT_MIN_RATIO}:1`, () => {
        const ratio = contrastRatio(palette[foreground]!, palette[background]!);
        expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN_RATIO);
      });
    }
    for (const [foreground, background] of BOUNDARY_PAIRS) {
      it(`${name}: boundary ${foreground} on ${background} reaches ${BOUNDARY_MIN_RATIO}:1`, () => {
        const ratio = contrastRatio(palette[foreground]!, palette[background]!);
        expect(ratio).toBeGreaterThanOrEqual(BOUNDARY_MIN_RATIO);
      });
    }
  }
});

describe("contrastRatio", () => {
  it("returns 21 for black on white", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });
});
