import { Component, useEffect, useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";
import { Orb } from "orb-ui";
import type { OrbSignal, OrbTheme } from "orb-ui";
import { cn } from "@/ui/utils";

export type VoiceOrbState = "idle" | "listening" | "speaking" | "error";
export type VoiceOrbSize = "sm" | "md" | "lg";

export interface VoiceOrbProps {
  readonly state: VoiceOrbState;
  readonly level: number;
  readonly label: string;
  readonly size?: VoiceOrbSize;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/** orb-ui accepts a numeric pixel size; the fallback uses the matching Tailwind size utility. */
const ORB_SIZES: Readonly<Record<VoiceOrbSize, number>> = {
  sm: 96,
  md: 160,
  lg: 224,
};

const SIZE_CLASSES: Readonly<Record<VoiceOrbSize, string>> = {
  sm: "size-24",
  md: "size-40",
  lg: "size-56",
};

/**
 * The radial theme paints its own WebGL canvas, so a `text-*` utility on `Orb` never
 * reaches the pixels. Its public theming API is the only supported colour channel:
 * `defineOrbTheme`/theme config with `appearance` colours for every theme preset.
 *
 * Limitation: radial takes literal hex colours (the shader parses `#rrggbb` and
 * rejects CSS variables), and it has one palette for all states rather than the
 * per-state `colors` map that circle/bars expose. We therefore resolve Sancho's
 * semantic tokens from the live document, translate them into the radial palette,
 * and carry error indication outside the canvas (label + outline). Circle or bars
 * would give per-state colours but would replace the radial artwork entirely.
 */
interface SanchoOrbPalette {
  readonly deepColor: string;
  readonly cobaltColor: string;
  readonly aquaColor: string;
  readonly paleColor: string;
  readonly membraneColor: string;
  readonly seamColor: string;
  readonly idleControlColor: string;
  readonly activeControlColor: string;
  readonly connectingControlColor: string;
}

/** Sancho's light tokens, used for server rendering and when the document is unavailable. */
const LIGHT_TOKENS = {
  canvas: "#ffffff",
  action: "#0f6b40",
  boundary: "#587565",
} as const;

type FallbackReason = "reduced-motion" | "webgl-unavailable" | "render-error";
type FallbackShape = "ring" | "bars" | "wave" | "alert";

interface FallbackLook {
  readonly shape: FallbackShape;
  readonly className: string;
}

/**
 * Reduced motion and unavailable-WebGL output. Shape, glyph and the caller's
 * state-specific label differ per state, so the signal never depends on colour.
 */
const FALLBACK_LOOKS: Readonly<Record<VoiceOrbState, FallbackLook>> = {
  idle: {
    shape: "ring",
    className: "rounded-full border-dashed border-boundary bg-surface text-ink-muted",
  },
  listening: {
    shape: "bars",
    className: "rounded-full border-action bg-surface text-action",
  },
  speaking: {
    shape: "wave",
    className: "rounded-[1.15rem] border-action bg-surface text-action",
  },
  error: {
    shape: "alert",
    className: "rounded-md border-danger bg-danger/10 text-danger",
  },
};

const GLYPH_CLASS = "h-1/2 w-1/2";

const STATE_GLYPHS: Readonly<Record<VoiceOrbState, JSX.Element>> = {
  idle: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={GLYPH_CLASS}>
      <circle cx="12" cy="12" r="2.75" fill="currentColor" />
      <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  ),
  listening: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={GLYPH_CLASS}>
      <rect x="3.5" y="9.5" width="2.6" height="5" rx="1.3" fill="currentColor" />
      <rect x="8.8" y="5.5" width="2.6" height="13" rx="1.3" fill="currentColor" />
      <rect x="14.1" y="7.5" width="2.6" height="9" rx="1.3" fill="currentColor" />
      <rect x="19.4" y="10" width="2.6" height="4" rx="1.3" fill="currentColor" />
    </svg>
  ),
  speaking: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={GLYPH_CLASS}>
      <path d="M4 9.5h3l4-3.5v12l-4-3.5H4z" fill="currentColor" />
      <path
        d="M15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  ),
  error: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={GLYPH_CLASS}>
      <path d="M12 3.75 20.5 19h-17z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M12 9v4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="16.4" r="1" fill="currentColor" />
    </svg>
  ),
};

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * orb-ui silently stops drawing when `getContext("webgl")` returns null, but keeps
 * its requestAnimationFrame loop alive. Refuse to mount the canvas at all when the
 * browser cannot create a context, instead of letting it fail every frame.
 */
function supportsWebgl(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    return context !== null;
  } catch {
    return false;
  }
}

function clampLevel(level: number): number {
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

function makeSignal(state: VoiceOrbState, level: number): OrbSignal {
  return {
    state,
    inputVolume: state === "listening" ? level : 0,
    outputVolume: state === "speaking" ? level : 0,
  };
}

function normalizeHex(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null;
}

function readToken(name: string, fallback: string): string {
  if (typeof document === "undefined" || typeof window === "undefined") return fallback;
  if (typeof window.getComputedStyle !== "function") return fallback;
  try {
    const value = window.getComputedStyle(document.documentElement).getPropertyValue(name);
    return normalizeHex(value) ?? fallback;
  } catch {
    return fallback;
  }
}

function channels(hex: string): readonly [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function toChannel(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0");
}

function mixHex(from: string, to: string, amount: number): string {
  const [fromR, fromG, fromB] = channels(from);
  const [toR, toG, toB] = channels(to);
  return `#${toChannel(fromR + (toR - fromR) * amount)}${toChannel(fromG + (toG - fromG) * amount)}${toChannel(fromB + (toB - fromB) * amount)}`;
}

function relativeLuminance(hex: string): number {
  const linear = channels(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = linear;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Translates Sancho's semantic tokens (light or dark) into the radial palette. */
function readPalette(): SanchoOrbPalette {
  const action = readToken("--color-action", LIGHT_TOKENS.action);
  const boundary = readToken("--color-boundary", LIGHT_TOKENS.boundary);
  const canvas = readToken("--color-canvas", LIGHT_TOKENS.canvas);
  const dark = relativeLuminance(canvas) < 0.4;

  if (dark) {
    return {
      deepColor: mixHex(action, canvas, 0.72),
      cobaltColor: action,
      aquaColor: mixHex(action, canvas, 0.48),
      paleColor: mixHex(action, "#ffffff", 0.86),
      membraneColor: mixHex(action, canvas, 0.3),
      seamColor: mixHex(action, "#ffffff", 0.92),
      idleControlColor: mixHex(action, "#ffffff", 0.12),
      activeControlColor: action,
      connectingControlColor: mixHex(action, boundary, 0.5),
    };
  }

  return {
    deepColor: mixHex(action, "#000000", 0.48),
    cobaltColor: action,
    aquaColor: mixHex(action, "#ffffff", 0.45),
    paleColor: canvas,
    membraneColor: boundary,
    seamColor: "#ffffff",
    idleControlColor: action,
    activeControlColor: action,
    connectingControlColor: boundary,
  };
}

function samePalette(left: SanchoOrbPalette, right: SanchoOrbPalette): boolean {
  return left.deepColor === right.deepColor
    && left.cobaltColor === right.cobaltColor
    && left.aquaColor === right.aquaColor
    && left.paleColor === right.paleColor
    && left.membraneColor === right.membraneColor
    && left.seamColor === right.seamColor
    && left.idleControlColor === right.idleControlColor
    && left.activeControlColor === right.activeControlColor
    && left.connectingControlColor === right.connectingControlColor;
}

function buildRadialTheme(palette: SanchoOrbPalette): OrbTheme {
  return { name: "radial", appearance: palette };
}

interface VoiceOrbErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
}

interface VoiceOrbErrorBoundaryState {
  readonly failed: boolean;
}

/**
 * orb-ui exposes no render-error callback, so a thrown WebGL/shader failure is
 * contained here and replaced by the same static indicator used for reduced motion.
 * Exported so the fallback contract can be tested without a DOM.
 */
export class VoiceOrbErrorBoundary extends Component<
  VoiceOrbErrorBoundaryProps,
  VoiceOrbErrorBoundaryState
> {
  state: VoiceOrbErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): VoiceOrbErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(): void {
    // The static fallback is the report; decorative failures never include app data.
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function StaticOrb({
  state,
  size,
  reason,
}: {
  readonly state: VoiceOrbState;
  readonly size: VoiceOrbSize;
  readonly reason: FallbackReason;
}): JSX.Element {
  const look = FALLBACK_LOOKS[state];
  return (
    <span
      aria-hidden="true"
      data-voice-orb-fallback="true"
      data-voice-orb-fallback-reason={reason}
      data-voice-orb-glyph={state}
      data-voice-orb-shape={look.shape}
      className={cn(
        "flex shrink-0 items-center justify-center border-2",
        SIZE_CLASSES[size],
        look.className,
      )}
    >
      {STATE_GLYPHS[state]}
    </span>
  );
}

/** Passive voice activity indicator. Sancho retains ownership of microphone and session controls. */
export function VoiceOrb({ state, level, label, size = "md" }: VoiceOrbProps): JSX.Element {
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [webglAvailable] = useState(supportsWebgl);
  const [palette, setPalette] = useState<SanchoOrbPalette>(readPalette);
  const normalizedLevel = clampLevel(level);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  // Re-resolve Sancho tokens when the OS or the app flips the theme. The palette is
  // state, so a level change cannot recreate the orb-ui theme or its WebGL context.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const refresh = () => {
      setPalette((current) => {
        const next = readPalette();
        return samePalette(current, next) ? current : next;
      });
    };
    const query = typeof window.matchMedia === "function"
      ? window.matchMedia(COLOR_SCHEME_QUERY)
      : null;
    refresh();
    query?.addEventListener?.("change", refresh);
    const observer = typeof MutationObserver === "function"
      ? new MutationObserver(refresh)
      : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => {
      query?.removeEventListener?.("change", refresh);
      observer?.disconnect();
    };
  }, []);

  const theme = useMemo(() => buildRadialTheme(palette), [palette]);
  const signal = useMemo(() => makeSignal(state, normalizedLevel), [state, normalizedLevel]);

  const fallbackReason: FallbackReason | null = reducedMotion
    ? "reduced-motion"
    : webglAvailable
      ? null
      : "webgl-unavailable";

  return (
    <div
      data-state={state}
      data-level={normalizedLevel}
      data-size={size}
      data-voice-orb-renderer={fallbackReason ? "static" : "orb"}
      className="inline-flex max-w-full flex-col items-start gap-3 font-sans sm:flex-row sm:items-center"
    >
      <span
        className={cn(
          "inline-flex shrink-0 rounded-full",
          state === "error" && !fallbackReason && "outline outline-2 outline-offset-4 outline-danger/70",
        )}
      >
        {fallbackReason ? (
          <StaticOrb state={state} size={size} reason={fallbackReason} />
        ) : (
          <VoiceOrbErrorBoundary
            fallback={<StaticOrb state={state} size={size} reason="render-error" />}
          >
            <Orb
              signal={signal}
              theme={theme}
              interactive={false}
              aria-label={label}
              size={ORB_SIZES[size]}
              className="shrink-0"
            />
          </VoiceOrbErrorBoundary>
        )}
      </span>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          "min-w-0 wrap-anywhere text-body font-medium",
          state === "error" ? "text-danger" : "text-ink-muted",
        )}
      >
        {label}
      </span>
    </div>
  );
}
