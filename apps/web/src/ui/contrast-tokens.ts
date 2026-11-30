/**
 * Reads colour tokens from theme.css and computes WCAG 2.x contrast ratios. Used by contrast.test.ts and
 * contrast.property.test.ts. Only 6-digit hex colours are accepted, so a token cannot hide behind a
 * function call.
 */

/** Text pairs (foreground, background) must reach 4.5:1 (WCAG AA, normal text). */
export const TEXT_PAIRS: readonly (readonly [string, string])[] = [
  ["ink", "canvas"],
  ["ink", "surface"],
  ["ink-muted", "canvas"],
  ["ink-muted", "surface"],
  ["action-ink", "action"],
  ["ink", "pastel-mint"],
  ["ink-muted", "pastel-mint"],
  ["action", "pastel-mint"],
  ["ink", "pastel-sky"],
  ["ink-muted", "pastel-sky"],
  ["action", "pastel-sky"],
  ["ink", "pastel-butter"],
  ["ink-muted", "pastel-butter"],
  ["action", "pastel-butter"],
  ["ink", "pastel-lavender"],
  ["ink-muted", "pastel-lavender"],
  ["action", "pastel-lavender"],
  ["danger", "canvas"],
  ["warning", "canvas"],
];

/** Boundary and icon pairs must reach 3:1 (WCAG 1.4.11). */
export const BOUNDARY_PAIRS: readonly (readonly [string, string])[] = [
  ["boundary", "canvas"],
  ["boundary", "surface"],
  ["focus", "canvas"],
  ["action", "canvas"],
];

export const TEXT_MIN_RATIO = 4.5;
export const BOUNDARY_MIN_RATIO = 3;

export type Palette = Readonly<Record<string, string>>;

export interface Palettes {
  readonly light: Palette;
  readonly dark: Palette;
  /** The prefers-color-scheme copy of the dark values. It must equal `dark`. */
  readonly mediaDark: Palette;
}

/** Returns the text between the first `{` after `header` and the next `}`. */
function blockBody(css: string, header: string): string {
  const start = css.indexOf(header);
  if (start < 0) {
    throw new Error(`theme.css block not found: ${header}`);
  }
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

/** Collects `--color-<name>: #rrggbb;` declarations from one block. */
function colours(body: string): Palette {
  const palette: Record<string, string> = {};
  for (const match of body.matchAll(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) {
      palette[name] = value.toLowerCase();
    }
  }
  return palette;
}

/** Reads the three colour palettes from the stylesheet source. */
export function readPalettes(css: string): Palettes {
  return {
    light: colours(blockBody(css, "@theme static {")),
    dark: colours(blockBody(css, ':root[data-theme="dark"] {')),
    mediaDark: colours(blockBody(css, ':root:not([data-theme="light"]) {')),
  };
}

function channelToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a #rrggbb colour. */
export function relativeLuminance(hex: string): number {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
    throw new Error("colour must be #rrggbb");
  }
  const r = channelToLinear(Number.parseInt(hex.slice(1, 3), 16));
  const g = channelToLinear(Number.parseInt(hex.slice(3, 5), 16));
  const b = channelToLinear(Number.parseInt(hex.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
