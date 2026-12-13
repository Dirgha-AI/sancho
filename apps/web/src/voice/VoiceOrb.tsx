import { useEffect, useRef, useState } from "react";
import { cn } from "@/ui/utils";

/**
 * VoiceOrb — one honest level-driven voice disc for the web intake.
 *
 * Sources (see THIRD_PARTY_NOTICES.md / docs/licences.md for the register):
 * - Base behaviour and the still-level watchdog: Sancho's own orbwork PR1.
 * - Time-domain RMS sampling of a caller-supplied analyser: adapted pattern
 *   from johnfrench3/voice-visualizer-react (MIT, Yurii Zarytskyi) — the same
 *   `getByteTimeDomainData` + RMS math the Sancho recorder already uses.
 * - Exponential smoothing of the displayed level: the one-pole pattern used
 *   by sukrutgametheory/pipecat-voice-ui-kit VoiceVisualizer (BSD-2-Clause,
 *   Daily). Constants here are our own tuning (asymmetric attack/release).
 * - State semantics (level only drives listening/speaking; error is frozen):
 *   adapted pattern from mahdidavoodi7/expo-thinking-orbs (MIT) — React
 *   Native/Skia code was not copied; this is a fresh web implementation.
 * No-license VoiceOrb repos found by code search (Valleymind-AI, tuvozamiga,
 * finvision, Parts) were pattern-only references; no code was taken from them.
 */

/** The orb states a voice surface can show. Still-level is a fault derived inside "listening", not a sixth state. */
export const VOICE_ORB_STATES = ["idle", "listening", "processing", "speaking", "error"] as const;
export type VoiceOrbState = (typeof VOICE_ORB_STATES)[number];

/** Listening this long without a level above the threshold (or without any level data) is a fault, not calm. */
export const STILL_LEVEL_FAULT_MS = 3000;
/** RMS above this counts as hearing the person. The recorder reports RMS in the range 0..1. */
export const STILL_LEVEL_THRESHOLD = 0.02;

/** Largest disc growth at level 1: scale = 1 + level * MAX_LEVEL_SCALE. */
export const MAX_LEVEL_SCALE = 0.18;

/** Clamp a level to the renderable 0..1 range. NaN/non-finite reads as silence. */
export function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(1, Math.max(0, level));
}

/** Deterministic disc scale for a numeric level. Pure so tests can pin it. */
export function scaleForLevel(level: number): number {
  return 1 + clampLevel(level) * MAX_LEVEL_SCALE;
}

/**
 * RMS of unsigned 8-bit time-domain samples around the 128 midpoint.
 * Adapted from the MIT voice-visualizer-react analyser pattern; identical
 * math to apps/web/src/intake/recorder.ts.
 */
export function rmsFromTimeDomain(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const n = ((samples[i] ?? 128) - 128) / 128;
    sum += n * n;
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * One-pole exponential smoothing with a faster attack than release, so the
 * disc jumps toward loud speech quickly but settles gently on quiet.
 */
export function smoothLevel(previous: number, target: number, attack = 0.35, release = 0.2): number {
  const clampedPrevious = clampLevel(previous);
  const clampedTarget = clampLevel(target);
  const rate = clampedTarget > clampedPrevious ? attack : release;
  return clampedPrevious + (clampedTarget - clampedPrevious) * rate;
}

export interface StillLevelWatchdog {
  /** Arms the fault timer. Call when listening starts. */
  start(): void;
  /** Records a real level sample. A sample above the threshold cancels the fault; null means no analyser data. */
  noteLevel(level: number | null | undefined): void;
  /** Clears the fault timer. Call when listening stops. */
  stop(): void;
}

/**
 * Fires `onFault` once if no level above `threshold` arrives within `delayMs` of `start()`.
 * With no analyser data (`noteLevel` never receives a number) the timer still fires, so a silent
 * recorder is reported instead of looking calm. (Sancho orbwork PR1.)
 */
export function createStillLevelWatchdog(onFault: () => void, delayMs: number = STILL_LEVEL_FAULT_MS, threshold: number = STILL_LEVEL_THRESHOLD): StillLevelWatchdog {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heard = false;
  const clear = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    start(): void {
      clear();
      heard = false;
      timer = setTimeout(() => {
        timer = undefined;
        if (!heard) onFault();
      }, delayMs);
    },
    noteLevel(level: number | null | undefined): void {
      if (level !== null && level !== undefined && level > threshold) {
        heard = true;
        clear();
      }
    },
    stop(): void {
      clear();
    },
  };
}

/**
 * Structural subset of AnalyserNode the orb samples. The caller owns the
 * AudioContext and the stream; the orb never creates either.
 */
export interface AnalyserLike {
  readonly fftSize: number;
  getByteTimeDomainData(array: Uint8Array): void;
}

export interface VoiceOrbProps {
  readonly state: VoiceOrbState;
  /**
   * Real level, three ways:
   * - number: RMS 0..1 from the caller's recorder. Rendering is deterministic
   *   (scale derived directly from the prop) so tests can pin it exactly.
   * - AnalyserLike: sampled on an internal requestAnimationFrame loop that
   *   runs only while this is provided (and motion is allowed).
   * - null/omitted: no level data exists; the orb uses a CSS pulse tied to
   *   state and never invents a level.
   * The level only drives the disc while "listening" or "speaking".
   */
  readonly level?: number | AnalyserLike | null;
  /** Plain-language still-level hint, already resolved in the active language by the caller. */
  readonly stillLevelHint?: string;
  /** Localised name for the current state, announced to assistive tech. */
  readonly stateLabel?: string;
  /** Sighted counterpart of `stateLabel`: rendered as visible text under the disc (the sr-only copy stays for AT). */
  readonly visibleLabel?: string;
  /** Disc size classes. Default is the hero 96px disc (112px from `sm:`); compact surfaces pass e.g. `size-12`. */
  readonly sizeClass?: string;
  /** When provided, the orb root becomes the voice toggle button itself. */
  readonly onToggle?: () => void;
  /** Accessible name for the toggle button. */
  readonly toggleLabel?: string;
  /** Whether voice input is currently active (toggle semantics). */
  readonly togglePressed?: boolean;
  readonly toggleDisabled?: boolean;
  /** Test/styling override for the media query. When omitted, `prefers-reduced-motion` is read live. */
  readonly reducedMotion?: boolean;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

const DISC_STYLES: Readonly<Record<VoiceOrbState, string>> = {
  idle: "border-boundary bg-surface",
  listening: "border-primary bg-primary/30 ring-4 ring-primary/20",
  processing: "border-action bg-action/10 border-dashed ring-4 ring-action/15",
  speaking: "border-primary bg-primary/15",
  error: "border-danger bg-danger/10",
};

function isAnalyserLike(level: number | AnalyserLike | null | undefined): level is AnalyserLike {
  return typeof level === "object" && level !== null && typeof level.getByteTimeDomainData === "function";
}

/**
 * One disc whose scale follows the caller's real level, or a CSS pulse when
 * no level is plumbed. A still disc while listening for 3 s is shown as a
 * fault with the caller's hint text. Error is frozen: no pulse, no scale.
 */
export function VoiceOrb({ state, level = null, stillLevelHint, stateLabel, visibleLabel, sizeClass = "size-24 sm:size-28", onToggle, toggleLabel, togglePressed, toggleDisabled = false, reducedMotion }: VoiceOrbProps): React.JSX.Element {
  const discRef = useRef<HTMLSpanElement | null>(null);
  const analyser = isAnalyserLike(level) ? level : null;
  const numericLevel = typeof level === "number" ? level : null;
  const hasLevel = numericLevel !== null || analyser !== null;
  const levelRef = useRef<number | null>(numericLevel);
  levelRef.current = numericLevel;
  const [mediaReduced, setMediaReduced] = useState(prefersReducedMotion);
  const [stillFault, setStillFault] = useState(false);
  const reduced = reducedMotion ?? mediaReduced;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setMediaReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  const watchdogRef = useRef<StillLevelWatchdog | null>(null);
  if (watchdogRef.current === null) {
    watchdogRef.current = createStillLevelWatchdog(() => setStillFault(true));
  }

  useEffect(() => {
    const watchdog = watchdogRef.current;
    if (watchdog === null) return;
    if (state !== "listening") {
      setStillFault(false);
      watchdog.stop();
      return;
    }
    watchdog.start();
    return () => watchdog.stop();
  }, [state]);

  useEffect(() => {
    if (state !== "listening") return;
    watchdogRef.current?.noteLevel(numericLevel);
    if (numericLevel !== null && numericLevel > STILL_LEVEL_THRESHOLD) setStillFault(false);
  }, [state, numericLevel]);

  const fault = state === "listening" && stillFault;
  const levelState = state === "listening" || state === "speaking";
  const numericDriven = levelState && numericLevel !== null && !reduced && !fault;
  const analyserDriven = levelState && analyser !== null && !reduced && !fault;

  // Internal rAF loop: runs only when an analyser is provided. Samples RMS,
  // smooths it, writes the disc transform directly (no per-frame re-render),
  // and feeds the still-level watchdog while listening.
  useEffect(() => {
    const disc = discRef.current;
    if (!analyserDriven || disc === null || analyser === null) return;
    const samples = new Uint8Array(analyser.fftSize > 0 ? analyser.fftSize : 2048);
    let raf = 0;
    let smoothed = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(samples);
      const rms = rmsFromTimeDomain(samples);
      smoothed = smoothLevel(smoothed, rms);
      disc.style.transform = `scale(${scaleForLevel(smoothed).toFixed(3)})`;
      disc.dataset.level = clampLevel(smoothed).toFixed(3);
      if (state === "listening") {
        watchdogRef.current?.noteLevel(rms);
        if (rms > STILL_LEVEL_THRESHOLD) setStillFault(false);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      disc.style.transform = "";
      delete disc.dataset.level;
    };
  }, [analyserDriven, analyser, state]);

  const pulsing = !reduced && !fault && state !== "error" && levelState && !hasLevel;
  const breathing = !reduced && !fault && state === "processing";

  const content = (
    <>
      <span
        ref={discRef}
        aria-hidden="true"
        data-voice-orb-disc
        {...(numericLevel !== null ? { "data-level": clampLevel(numericLevel).toFixed(3) } : {})}
        style={numericDriven && numericLevel !== null ? { transform: `scale(${scaleForLevel(numericLevel).toFixed(3)})` } : undefined}
        className={cn(
          sizeClass,
          "inline-block shrink-0 rounded-full border-2",
          fault ? "border-warning bg-warning/10" : DISC_STYLES[state],
          breathing ? "voice-ring" : null,
          pulsing ? "animate-pulse" : null,
          "motion-reduce:animate-none",
        )}
      />
      {visibleLabel ? (
        <span aria-hidden="true" className="text-base font-semibold leading-snug">
          {visibleLabel}
        </span>
      ) : null}
      {stateLabel ? <span className="sr-only">{stateLabel}</span> : null}
      {fault && stillLevelHint ? (
        <p role="alert" data-voice-orb-still-level-hint className="w-full max-w-md rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-left text-base text-warning">
          {stillLevelHint}
        </p>
      ) : null}
    </>
  );

  const rootData = {
    "data-voice-orb": true,
    "data-state": state,
    "data-level-source": analyser !== null ? "analyser" : numericLevel !== null ? "provided" : "none",
    "data-reduced-motion": reduced,
    ...(fault ? { "data-fault": "still-level" } : {}),
  } as const;

  if (onToggle !== undefined) {
    return (
      <button
        type="button"
        onClick={onToggle}
        disabled={toggleDisabled}
        aria-label={toggleLabel}
        aria-pressed={togglePressed}
        {...rootData}
        className="flex min-h-14 min-w-14 shrink-0 cursor-pointer flex-col items-center gap-3 rounded-full text-center focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {content}
      </button>
    );
  }

  return (
    <div {...rootData} className="flex flex-col items-center gap-3 text-center">
      {content}
    </div>
  );
}
