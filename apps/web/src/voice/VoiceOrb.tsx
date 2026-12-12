import { useEffect, useRef, useState } from "react";
import { cn } from "@/ui/utils";

/** The orb states a voice surface can show. Still-level is a fault derived inside "listening", not a fifth state. */
export const VOICE_ORB_STATES = ["idle", "listening", "processing", "error"] as const;
export type VoiceOrbState = (typeof VOICE_ORB_STATES)[number];

/** Listening this long without a level above the threshold (or without any level data) is a fault, not calm. */
export const STILL_LEVEL_FAULT_MS = 3000;
/** RMS above this counts as hearing the person. The recorder reports RMS in the range 0..1. */
export const STILL_LEVEL_THRESHOLD = 0.02;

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
 * recorder is reported instead of looking calm.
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

export interface VoiceOrbProps {
  readonly state: VoiceOrbState;
  /**
   * Real RMS (0..1) from the recorder's analyser, plumbed in by the caller.
   * Pass null or omit it when no analyser data exists; the orb then uses a CSS pulse
   * tied to the listening state and never invents a level.
   */
  readonly level?: number | null;
  /** Plain-language still-level hint, already resolved in the active language by the caller. */
  readonly stillLevelHint?: string;
  /** Test/styling override for the media query. When omitted, `prefers-reduced-motion` is read live. */
  readonly reducedMotion?: boolean;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

const DISC_STYLES: Readonly<Record<VoiceOrbState, string>> = {
  idle: "border-boundary bg-surface",
  listening: "border-primary bg-primary/20",
  processing: "border-action bg-action/10",
  error: "border-danger bg-danger/10",
};

/**
 * One honest recording state strip: a disc whose scale follows the caller's real level
 * (read through requestAnimationFrame), or a CSS pulse when no level is plumbed.
 * A still disc while listening for 3 s is shown as a fault with the caller's hint text.
 */
export function VoiceOrb({ state, level = null, stillLevelHint, reducedMotion }: VoiceOrbProps): React.JSX.Element {
  const discRef = useRef<HTMLSpanElement | null>(null);
  const levelRef = useRef<number | null>(level);
  levelRef.current = level;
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
    watchdogRef.current?.noteLevel(level);
    if (level !== null && level > STILL_LEVEL_THRESHOLD) setStillFault(false);
  }, [state, level]);

  const fault = state === "listening" && stillFault;
  const levelDriven = state === "listening" && level !== null && !reduced && !fault;

  useEffect(() => {
    const disc = discRef.current;
    if (!levelDriven || disc === null) return;
    let raf = 0;
    let scale = 1;
    const tick = () => {
      const current = levelRef.current ?? 0;
      const clamped = Math.min(1, Math.max(0, current));
      const target = 1 + clamped * 0.18;
      scale += (target - scale) * 0.35;
      disc.style.transform = `scale(${scale.toFixed(3)})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      disc.style.transform = "";
    };
  }, [levelDriven]);

  const pulsing = !reduced && !fault && ((state === "listening" && level === null) || state === "processing");

  return (
    <div data-voice-orb data-state={state} data-level-source={level === null ? "none" : "provided"} data-reduced-motion={reduced} {...(fault ? { "data-fault": "still-level" } : {})} className="flex flex-wrap items-center gap-3">
      <span
        ref={discRef}
        aria-hidden="true"
        data-voice-orb-disc
        className={cn(
          "inline-block size-12 shrink-0 rounded-full border-2",
          fault ? "border-warning bg-warning/10" : DISC_STYLES[state],
          pulsing ? "animate-pulse" : null,
          "motion-reduce:animate-none",
        )}
      />
      {fault && stillLevelHint ? (
        <p role="alert" data-voice-orb-still-level-hint className="min-w-0 flex-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
          {stillLevelHint}
        </p>
      ) : null}
    </div>
  );
}
