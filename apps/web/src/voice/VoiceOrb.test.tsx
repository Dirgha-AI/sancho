import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import {
  STILL_LEVEL_FAULT_MS,
  STILL_LEVEL_THRESHOLD,
  VOICE_ORB_STATES,
  VoiceOrb,
  createStillLevelWatchdog,
  type VoiceOrbState,
} from "./VoiceOrb";

const HINT = "Mic seems quiet - tap the mic button or move closer";

function markup(state: VoiceOrbState, props: { level?: number | null; reducedMotion?: boolean } = {}): string {
  return renderToStaticMarkup(<VoiceOrb state={state} stillLevelHint={HINT} {...props} />);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("VoiceOrb state rendering", () => {
  it.each(VOICE_ORB_STATES)("renders the %s state", (state) => {
    const html = markup(state, { level: state === "listening" ? 0.4 : null });
    expect(html).toContain("data-voice-orb");
    expect(html).toContain(`data-state="${state}"`);
    expect(html).toContain("data-voice-orb-disc");
    expect(html).toContain('aria-hidden="true"');
  });

  it("scales from the plumbed level instead of a CSS pulse while listening with level data", () => {
    const html = markup("listening", { level: 0.5 });
    expect(html).toContain('data-level-source="provided"');
    expect(html).not.toContain("animate-pulse");
    expect(html).not.toContain("data-voice-orb-still-level-hint");
  });

  it("uses a CSS pulse tied to listening when no level is plumbed, never a fake level", () => {
    const html = markup("listening");
    expect(html).toContain('data-level-source="none"');
    expect(html).toContain("animate-pulse");
    expect(html).toContain("motion-reduce:animate-none");
  });

  it("pulses gently while processing and stays still while idle or in error", () => {
    expect(markup("processing")).toContain("animate-pulse");
    expect(markup("idle")).not.toContain("animate-pulse");
    const error = markup("error");
    expect(error).not.toContain("animate-pulse");
    expect(error).toContain("border-danger");
  });

  it("does not create its own analyser or microphone stream", () => {
    const source = readFileSync(resolve(__dirname, "VoiceOrb.tsx"), "utf8");
    expect(source).not.toContain("new AudioContext");
    expect(source).not.toContain("createAnalyser");
    expect(source).not.toContain("getUserMedia");
  });
});

describe("VoiceOrb reduced motion", () => {
  it("removes the pulse class and keeps the motion-reduce class when reduced motion is on", () => {
    const html = markup("listening", { reducedMotion: true });
    expect(html).toContain('data-reduced-motion="true"');
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).not.toContain("animate-pulse");
  });

  it("keeps the pulse available when reduced motion is off", () => {
    const html = markup("processing", { reducedMotion: false });
    expect(html).toContain('data-reduced-motion="false"');
    expect(html).toContain("animate-pulse");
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
