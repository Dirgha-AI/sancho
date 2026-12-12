/**
 * Speech provider contract + Web Speech implementation (R12 PR3).
 *
 * The explainer player never talks to `window.speechSynthesis` directly:
 * it speaks through this interface so tests can inject a scripted fake
 * and a future recorded-audio provider can slot in without UI changes.
 * `speak` resolves exactly once per utterance — at natural end, at error,
 * or at cancellation — even if the platform fires both `onend` and
 * `onerror` for the same utterance (double-fire guard below).
 */

export interface SpeechVoiceInfo {
  readonly id: string;
  readonly label: string;
  readonly lang: string;
}

export interface SpeakOptions {
  readonly lang?: string;
  readonly rate?: number;
}

export interface SpeechProvider {
  /** Resolves when the utterance finishes; rejects on error/cancel/unavailable. */
  speak(text: string, options?: SpeakOptions): Promise<void>;
  stop(): void;
  voicesAvailable(): readonly SpeechVoiceInfo[];
  /** Optional: providers that can freeze mid-utterance implement these. */
  pause?(): void;
  resume?(): void;
}

/** Speech is not available at all (SSR, no window, no speechSynthesis). */
export class SpeechUnavailableError extends Error {
  readonly code = "speech_unavailable" as const;
  constructor(message = "Speech synthesis is unavailable on this device") {
    super(message);
    this.name = "SpeechUnavailableError";
  }
}

/** The utterance was cancelled (stop/barge-in), not a failure. */
export class SpeechAbortedError extends Error {
  readonly code = "speech_aborted" as const;
  constructor(message = "Speech was stopped") {
    super(message);
    this.name = "SpeechAbortedError";
  }
}

/** Platform speech error with its raw error code preserved for logging/tests. */
export class SpeechProviderError extends Error {
  readonly code = "speech_error" as const;
  readonly providerCode: string;
  constructor(providerCode: string, message = "Speech synthesis failed") {
    super(message);
    this.name = "SpeechProviderError";
    this.providerCode = providerCode;
  }
}

export const DEFAULT_SPEECH_RATE = 0.95;

interface UtteranceLike {
  text: string;
  lang: string;
  rate: number;
  voice: SpeechVoiceInfo | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

interface SpeechSynthesisLike {
  getVoices(): readonly { readonly name: string; readonly lang: string; readonly voiceURI?: string }[];
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  pause?(): void;
  resume?(): void;
}

interface SpeechWindowLike {
  readonly speechSynthesis?: SpeechSynthesisLike;
  readonly SpeechSynthesisUtterance?: new (text: string) => UtteranceLike;
}

function speechWindow(): SpeechWindowLike | null {
  const candidate = (globalThis as { window?: SpeechWindowLike }).window;
  if (candidate === undefined || candidate.speechSynthesis === undefined || candidate.SpeechSynthesisUtterance === undefined) {
    return null;
  }
  return candidate;
}

function toVoiceInfo(voice: { readonly name: string; readonly lang: string; readonly voiceURI?: string }): SpeechVoiceInfo {
  return { id: voice.voiceURI ?? voice.name, label: voice.name, lang: voice.lang };
}

/** Picks the first voice whose language matches by prefix (`hi` → `hi-IN…`), else null. */
export function pickVoiceByLang(
  voices: readonly SpeechVoiceInfo[],
  lang: string,
): SpeechVoiceInfo | null {
  const wanted = lang.toLowerCase();
  return voices.find((voice) => voice.lang.toLowerCase().startsWith(wanted)) ?? null;
}

export class WebSpeechProvider implements SpeechProvider {
  voicesAvailable(): readonly SpeechVoiceInfo[] {
    const win = speechWindow();
    if (win === null) return [];
    return win.speechSynthesis!.getVoices().map(toVoiceInfo);
  }

  speak(text: string, options: SpeakOptions = {}): Promise<void> {
    const win = speechWindow();
    if (win === null) {
      return Promise.reject(new SpeechUnavailableError());
    }
    const synth = win.speechSynthesis!;
    const lang = options.lang ?? "en";
    const rate = options.rate ?? DEFAULT_SPEECH_RATE;
    const utterance = new win.SpeechSynthesisUtterance!(text);
    utterance.lang = lang;
    utterance.rate = rate;
    utterance.voice = pickVoiceByLang(this.voicesAvailable(), lang);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settleOnce = (complete: () => void): void => {
        if (settled) return;
        settled = true;
        complete();
      };
      utterance.onend = () => settleOnce(resolve);
      utterance.onerror = (event) => {
        const code = event.error ?? "unknown";
        settleOnce(() => {
          if (code === "canceled" || code === "interrupted") {
            reject(new SpeechAbortedError());
          } else {
            reject(new SpeechProviderError(code));
          }
        });
      };
      synth.speak(utterance);
    });
  }

  stop(): void {
    speechWindow()?.speechSynthesis?.cancel();
  }

  pause(): void {
    speechWindow()?.speechSynthesis?.pause?.();
  }

  resume(): void {
    speechWindow()?.speechSynthesis?.resume?.();
  }
}
