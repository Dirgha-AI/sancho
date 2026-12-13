import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import {
  MAX_LEVEL_SCALE,
  STILL_LEVEL_FAULT_MS,
  STILL_LEVEL_THRESHOLD,
  VOICE_ORB_STATES,
  VoiceOrb,
  clampLevel,
  createStillLevelWatchdog,
  rmsFromTimeDomain,
  scaleForLevel,
  smoothLevel,
  type AnalyserLike,
  type VoiceOrbState,
} from "./VoiceOrb";

const HINT = "Mic seems quiet - tap the mic button or move closer";

function markup(
  state: VoiceOrbState,
  props: {
    level?: number | AnalyserLike | null;
    reducedMotion?: boolean;
    stateLabel?: string;
    visibleLabel?: string;
    sizeClass?: string;
    onToggle?: () => void;
    toggleLabel?: string;
    togglePressed?: boolean;
    toggleDisabled?: boolean;
  } = {},
): string {
  return renderToStaticMarkup(<VoiceOrb state={state} stillLevelHint={HINT} {...props} />);
}

function fakeAnalyser(fill: number): AnalyserLike {
  return {
    fftSize: 8,
    getByteTimeDomainData(array: Uint8Array) {
      array.fill(fill);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("VoiceOrb state rendering", () => {
  it.each(VOICE_ORB_STATES)("renders the %s state", (state) => {
    const html = markup(state, { level: state === "listening" || state === "speaking" ? 0.4 : null });
    expect(html).toContain("data-voice-orb");
    expect(html).toContain(`data-state="${state}"`);
    expect(html).toContain("data-voice-orb-disc");
    expect(html).toContain('aria-hidden="true"');
  });

  it("scales deterministically from a numeric plumbed level while listening", () => {
    const html = markup("listening", { level: 0.5 });
    expect(html).toContain('data-level-source="provided"');
    expect(html).toContain(`transform:scale(${(1 + 0.5 * MAX_LEVEL_SCALE).toFixed(3)})`);
    expect(html).toContain('data-level="0.500"');
    expect(html).not.toContain("animate-pulse");
    expect(html).not.toContain("data-voice-orb-still-level-hint");
  });

  it("scales from a numeric level while speaking (output level)", () => {
    const html = markup("speaking", { level: 0.25 });
    expect(html).toContain('data-level-source="provided"');
    expect(html).toContain(`transform:scale(${(1 + 0.25 * MAX_LEVEL_SCALE).toFixed(3)})`);
    expect(html).not.toContain("animate-pulse");
  });

  it("ignores the level outside listening/speaking", () => {
    expect(markup("idle", { level: 0.9 })).not.toContain("transform:scale");
    expect(markup("processing", { level: 0.9 })).not.toContain("transform:scale");
    expect(markup("error", { level: 0.9 })).not.toContain("transform:scale");
  });

  it("uses a CSS pulse tied to state when no level is plumbed, never a fake level", () => {
    const html = markup("listening");
    expect(html).toContain('data-level-source="none"');
    expect(html).toContain("animate-pulse");
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).not.toContain("transform:scale");
  });

  it("breathes with a dashed ring while processing, pulses while speaking without level, stays still while idle or in error", () => {
    const processing = markup("processing");
    expect(processing).toContain("voice-ring");
    expect(processing).toContain("border-dashed");
    expect(processing).not.toContain("animate-pulse");
    expect(markup("speaking")).toContain("animate-pulse");
    expect(markup("idle")).not.toContain("animate-pulse");
    const error = markup("error");
    expect(error).not.toContain("animate-pulse");
    expect(error).toContain("border-danger");
  });

  it("renders the hero disc at 96px (112px from sm) by default", () => {
    const html = markup("idle");
    expect(html).toContain("size-24");
    expect(html).toContain("sm:size-28");
    expect(html).not.toContain("size-12");
  });

  it("renders the visible state label for sighted users while keeping the sr-only copy", () => {
    const html = markup("listening", { stateLabel: "Listening…", visibleLabel: "Listening…" });
    expect(html).toContain("text-base font-semibold");
    expect(html).toContain("Listening…");
    expect(html).toContain("sr-only");
  });

  it("renders as a labelled toggle button when onToggle is provided (chat dock)", () => {
    const html = markup("listening", { onToggle: () => undefined, toggleLabel: "Voice input", togglePressed: true });
    expect(html).toContain("<button");
    expect(html).toContain('aria-label="Voice input"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("size-24");
    expect(html).toContain("min-h-14");
  });

  it("marks an analyser level source without inventing a numeric scale in static markup", () => {
    const html = markup("listening", { level: fakeAnalyser(200) });
    expect(html).toContain('data-level-source="analyser"');
    // Static markup is pre-rAF: no deterministic scale, no CSS pulse.
    expect(html).not.toContain("transform:scale");
    expect(html).not.toContain("animate-pulse");
  });

  it("does not create its own AudioContext, analyser, or microphone stream", () => {
    const source = readFileSync(resolve(__dirname, "VoiceOrb.tsx"), "utf8");
    expect(source).not.toContain("new AudioContext");
    expect(source).not.toContain("createAnalyser");
    expect(source).not.toContain("getUserMedia");
  });

  it("announces the caller-provided state label for assistive tech", () => {
    const html = renderToStaticMarkup(<VoiceOrb state="listening" level={0.1} stateLabel="Listening" />);
    expect(html).toContain("sr-only");
    expect(html).toContain("Listening");
  });
});

describe("level math", () => {
  it("clamps level to 0..1 and treats non-finite as silence", () => {
    expect(clampLevel(-1)).toBe(0);
    expect(clampLevel(2)).toBe(1);
    expect(clampLevel(Number.NaN)).toBe(0);
    expect(clampLevel(Number.POSITIVE_INFINITY)).toBe(0);
    expect(scaleForLevel(0)).toBe(1);
    expect(scaleForLevel(1)).toBeCloseTo(1 + MAX_LEVEL_SCALE);
    expect(scaleForLevel(5)).toBeCloseTo(1 + MAX_LEVEL_SCALE);
  });

  it("computes RMS from unsigned 8-bit time-domain samples", () => {
    expect(rmsFromTimeDomain([])).toBe(0);
    expect(rmsFromTimeDomain(new Uint8Array([128, 128, 128]))).toBe(0);
    expect(rmsFromTimeDomain(new Uint8Array([255, 255]))).toBeCloseTo(127 / 128);
    expect(rmsFromTimeDomain(new Uint8Array([0, 255]))).toBeCloseTo(Math.sqrt(((128 / 128) ** 2 + (127 / 128) ** 2) / 2));
  });

  it("smooths with a faster attack than release", () => {
    expect(smoothLevel(0, 1)).toBeCloseTo(0.35);
    expect(smoothLevel(1, 0)).toBeCloseTo(0.8);
    expect(smoothLevel(0.5, 0.5)).toBe(0.5);
  });
});

describe("VoiceOrb reduced motion", () => {
  it("removes pulse and level scale when reduced motion is on", () => {
    const html = markup("listening", { level: 0.8, reducedMotion: true });
    expect(html).toContain('data-reduced-motion="true"');
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).not.toContain("animate-pulse");
    expect(html).not.toContain("transform:scale");
  });

  it("keeps the processing breathing ring available when reduced motion is off", () => {
    const html = markup("processing", { reducedMotion: false });
    expect(html).toContain('data-reduced-motion="false"');
    expect(html).toContain("voice-ring");
    expect(html).not.toContain("animate-pulse");
  });
});

describe("still-level watchdog", () => {
  it("fires at 3 s when no level above the threshold arrived", () => {
    vi.useFakeTimers();
    const onFault = vi.fn();
    const watchdog = createStillLevelWatchdog(onFault);
    watchdog.start();
    watchdog.noteLevel(0);
    watchdog.noteLevel(STILL_LEVEL_THRESHOLD / 2);
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS - 1);
    expect(onFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFault).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS * 2);
    expect(onFault).toHaveBeenCalledTimes(1);
  });

  it("fires at 3 s when no analyser data ever arrives", () => {
    vi.useFakeTimers();
    const onFault = vi.fn();
    const watchdog = createStillLevelWatchdog(onFault);
    watchdog.start();
    watchdog.noteLevel(null);
    watchdog.noteLevel(undefined);
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS);
    expect(onFault).toHaveBeenCalledTimes(1);
  });

  it("does not fire when a real level above the threshold arrives in time", () => {
    vi.useFakeTimers();
    const onFault = vi.fn();
    const watchdog = createStillLevelWatchdog(onFault);
    watchdog.start();
    vi.advanceTimersByTime(1000);
    watchdog.noteLevel(STILL_LEVEL_THRESHOLD + 0.01);
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS * 3);
    expect(onFault).not.toHaveBeenCalled();
  });

  it("does not fire after stop, and a fresh start re-arms it", () => {
    vi.useFakeTimers();
    const onFault = vi.fn();
    const watchdog = createStillLevelWatchdog(onFault);
    watchdog.start();
    watchdog.stop();
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS * 2);
    expect(onFault).not.toHaveBeenCalled();
    watchdog.start();
    vi.advanceTimersByTime(STILL_LEVEL_FAULT_MS);
    expect(onFault).toHaveBeenCalledTimes(1);
  });
});

describe("voice.stillLevelHint catalog", () => {
  it("has machine_draft en and hi text and missing entries elsewhere for English fallback", () => {
    expect(CATALOGS.get("en")?.["voice.stillLevelHint"]).toEqual({ text: HINT, review: "machine_draft", clinical: null });
    const hi = CATALOGS.get("hi")?.["voice.stillLevelHint"];
    expect(hi?.review).toBe("machine_draft");
    expect(hi?.text).toContain("माइक");
    expect(CATALOGS.get("ta")?.["voice.stillLevelHint"]).toEqual({ text: "", review: "missing", clinical: null });
    expect(CATALOGS.get("ar")?.["voice.stillLevelHint"]).toEqual({ text: "", review: "missing", clinical: null });
  });
});
