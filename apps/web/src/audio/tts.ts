import { playChime } from "@/ui/sound";

export interface VoiceLike {
  readonly lang: string;
  readonly name: string;
  readonly localService?: boolean;
}

const PREFERRED_HI = /google\s*हिन्दी|google\s*hindi|lekha|swara|hemant|kalpana/i;
const PREFERRED_EN_IN = /google|rishi|veena|sangeeta|india|en-in/i;

export function resolveSpeechLocale(languageTag: string): string {
  const tag = languageTag.toLowerCase();
  if (tag === "hi" || tag === "hi-latn" || tag.startsWith("hi-")) return "hi-IN";
  if (tag === "ta" || tag.startsWith("ta-")) return "ta-IN";
  if (tag === "ar" || tag.startsWith("ar-")) return "ar-SA";
  return "en-IN";
}

export function pickBestVoice<T extends VoiceLike>(voices: readonly T[], locale: string): T | null {
  if (voices.length === 0) return null;
  const target = locale.toLowerCase();
  const base = target.split("-")[0] ?? "en";

  const exactMatches = voices.filter((v) => v.lang.toLowerCase().replace("_", "-") === target);
  const prefixMatches = voices.filter((v) => v.lang.toLowerCase().startsWith(`${base}-`) || v.lang.toLowerCase() === base);
  const pool = exactMatches.length > 0 ? exactMatches : prefixMatches;
  if (pool.length === 0) return null;

  const preferredPattern = base === "hi" ? PREFERRED_HI : PREFERRED_EN_IN;
  const preferred = pool.find((v) => preferredPattern.test(v.name));
  if (preferred) return preferred;

  const local = pool.find((v) => v.localService);
  return local ?? pool[0] ?? null;
}

export function estimateSpeechDurationMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(4200, Math.max(1100, words * 280));
}

let activeTimer: ReturnType<typeof setTimeout> | null = null;
let activeToken = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeCleanup: (() => void) | null = null;

export function stopSpeech(): void {
  activeToken++;
  if (activeTimer !== null) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (activeAudio !== null) {
    activeAudio.pause();
    activeAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis cancel errors in restricted environments
    }
  }
  activeCleanup?.();
  activeCleanup = null;
}

function waitForVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const existing = synth.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      synth.removeEventListener?.("voiceschanged", onChanged);
      resolve(synth.getVoices());
    };
    const onChanged = () => finish();
    synth.addEventListener?.("voiceschanged", onChanged);
    setTimeout(finish, 160);
  });
}

export interface SpeakOptions {
  readonly text: string;
  readonly languageTag: string;
  readonly onStart?: () => void;
  readonly onEnd?: () => void;
}

/**
 * Bilingual Hindi + English TTS playback:
 * 1. Selects the native `hi-IN` / `en-IN` / `ta-IN` voice from Web Speech (handling async `voiceschanged`).
 * 2. Falls back cleanly to a calm tone cue + readable duration timer if no OS voice pack is loaded.
 */
export async function speakTextBilingual(options: SpeakOptions): Promise<void> {
  const text = options.text.trim();
  if (!text) return;

  stopSpeech();
  const token = activeToken;
  const locale = resolveSpeechLocale(options.languageTag);

  const finish = () => {
    if (token !== activeToken) return;
    activeCleanup = null;
    options.onEnd?.();
  };
  activeCleanup = () => options.onEnd?.();

  if (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined") {
    try {
      const synth = window.speechSynthesis;
      const voices = await waitForVoices(synth);
      if (token !== activeToken) return;

      const matched = pickBestVoice(voices, locale);
      if (matched || voices.length > 0) {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = locale;
        if (matched) utterance.voice = matched;
        utterance.rate = 0.94;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;

        let started = false;
        const safetyTimer = setTimeout(() => finish(), Math.max(5000, estimateSpeechDurationMs(text) * 2));
        utterance.onstart = () => {
          if (token === activeToken && !started) {
            started = true;
            options.onStart?.();
          }
        };
        utterance.onend = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        utterance.onerror = () => {
          clearTimeout(safetyTimer);
          finish();
        };

        options.onStart?.();
        started = true;
        synth.speak(utterance);
        return;
      }
    } catch {
      // Fall through to gentle acoustic fallback below
    }
  }

  if (token !== activeToken) return;
  options.onStart?.();
  playChime("calm");
  activeTimer = setTimeout(() => {
    activeTimer = null;
    finish();
  }, estimateSpeechDurationMs(text));
}
