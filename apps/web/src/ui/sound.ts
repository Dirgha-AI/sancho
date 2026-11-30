import { browserStorage } from "@/i18n/prefs";

const SOUND_STORAGE_KEY = "vc.sound";

export function readSoundEnabled(): boolean {
  const saved = browserStorage()?.getItem(SOUND_STORAGE_KEY);
  return saved !== "off";
}

export function writeSoundEnabled(enabled: boolean): void {
  browserStorage()?.setItem(SOUND_STORAGE_KEY, enabled ? "on" : "off");
}

export type ChimeKind = "tap" | "success" | "calm";

/**
 * Plays a gentle, low-volume Web Audio harmonic chime when interactions succeed.
 * Zero external audio downloads, 100% offline, safe no-op in headless/SSR environments.
 */
export function playChime(kind: ChimeKind = "tap"): void {
  if (!readSoundEnabled()) return;
  if (typeof window === "undefined") return;
  try {
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const notes =
      kind === "success"
        ? [523.25, 659.25, 783.99] // C5 -> E5 -> G5 joyful triad
        : kind === "calm"
          ? [392.0, 523.25] // G4 -> C5 soft interval
          : [587.33]; // D5 soft marimba tap

    const base = ctx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, base + idx * 0.08);
      gain.gain.setValueAtTime(0.001, base + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.055, base + idx * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + idx * 0.08 + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + idx * 0.08);
      osc.stop(base + idx * 0.08 + 0.36);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 650);
  } catch {
    // Ignore audio context restrictions before user gesture or in test environments
  }
}
