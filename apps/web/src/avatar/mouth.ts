import type { Viseme } from "./types";

export const FRAME_MIN_GAP_MS = 1000 / 30;
export const AMPLITUDE_OPEN_THRESHOLD = 0.05;
export const BLINK_MIN_MS = 2000;
export const BLINK_MAX_MS = 6000;

const HEAD_AUDIO_MAP: Record<string, Viseme> = {
  viseme_aa: "open",
  viseme_E: "wide",
  viseme_I: "narrow",
  viseme_O: "round",
  viseme_U: "narrow",
  viseme_PP: "closed",
  viseme_SS: "narrow",
  viseme_TH: "narrow",
  viseme_DD: "closed",
  viseme_FF: "closed",
  viseme_kk: "closed",
  viseme_nn: "closed",
  viseme_RR: "narrow",
  viseme_CH: "wide",
  viseme_sil: "rest",
};

export function mapHeadAudioViseme(name: string): Viseme {
  return HEAD_AUDIO_MAP[name] ?? "rest";
}

export function amplitudeToMouth(rms: number): "open" | "closed" {
  return Number.isFinite(rms) && rms >= AMPLITUDE_OPEN_THRESHOLD ? "open" : "closed";
}

export function nextBlinkDelayMs(random: () => number): number {
  const value = Math.min(1, Math.max(0, random()));
  return BLINK_MIN_MS + value * (BLINK_MAX_MS - BLINK_MIN_MS);
}

export function shouldRenderFrame(nowMs: number, lastFrameMs: number | null): boolean {
  return lastFrameMs === null || nowMs - lastFrameMs >= FRAME_MIN_GAP_MS;
}
