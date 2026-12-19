/**
 * Pluggable text-to-speech adapter for voice read-back and clinician dictation
 * confirmation.
 *
 * The UI never touches `window.speechSynthesis` directly: it speaks through
 * `TtsAdapter`, so tests inject `FakeTtsAdapter`, an offline/airplane device
 * uses the browser's on-device voice only, and a device with no TTS reports
 * `unavailable` honestly instead of pretending to speak.
 *
 * No transcript or audio metadata is logged: adapters emit sanitized telemetry
 * (locale, adapter name, outcome, timing) through `voiceTelemetry`.
 */

import type { VoiceTelemetryOutcome, VoiceTelemetrySink } from "./voiceTelemetry";

export type TtsOutcome = "ended" | "stopped" | "unavailable" | "failed" | "blocked";

export type TtsUnavailableReason =
  | "no_speech_synthesis"
  | "no_matching_voice"
  | "no_local_voice_offline";

export type TtsAvailability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: TtsUnavailableReason };

export interface TtsSpeakOptions {
  readonly text: string;
  readonly languageTag: string;
  readonly signal?: AbortSignal;
  readonly onStart?: () => void;
  readonly onEnd?: () => void;
}

export interface TtsAdapter {
  readonly name: string;
  /** True when this adapter can speak without any network path. */
  readonly offlineCapable: boolean;
  availability(): TtsAvailability;
  speak(options: TtsSpeakOptions): Promise<TtsOutcome>;
  stop(): void;
}

export function resolveSpeechLocale(languageTag: string): string {
  const tag = languageTag.toLowerCase();
  if (tag === "hi" || tag === "hi-latn" || tag.startsWith("hi-")) return "hi-IN";
  if (tag === "ta" || tag.startsWith("ta-")) return "ta-IN";
  if (tag === "ar" || tag.startsWith("ar-")) return "ar-SA";
  return "en-IN";
}

export interface SpeechVoiceLike {
  readonly lang: string;
  readonly name: string;
  readonly localService?: boolean;
}

/** Picks a voice for a locale, preferring an on-device voice when available. */
export function pickVoiceForLocale<T extends SpeechVoiceLike>(voices: readonly T[], locale: string): T | null {
  if (voices.length === 0) return null;
  const target = locale.toLowerCase();
  const base = target.split("-")[0] ?? "en";
  const exact = voices.filter((voice) => voice.lang.toLowerCase().replace("_", "-") === target);
  const prefix = voices.filter((voice) => {
    const lang = voice.lang.toLowerCase().replace("_", "-");
    return lang.startsWith(`${base}-`) || lang === base;
  });
  const pool = exact.length > 0 ? exact : prefix;
  if (pool.length === 0) return null;
  return pool.find((voice) => voice.localService === true) ?? pool[0] ?? null;
}

export interface UtteranceLike {
  text: string;
  lang: string;
  rate: number;
  voice: SpeechVoiceLike | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

export interface SpeechSynthesisLike {
  getVoices?(): readonly SpeechVoiceLike[];
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  pause?(): void;
  resume?(): void;
  readonly paused?: boolean;
}

export interface WebSpeechDeps {
  readonly synth?: SpeechSynthesisLike | null;
  readonly Utterance?: (new (text: string) => UtteranceLike) | null;
  /** Defaults to `navigator.onLine !== false`; false means airplane/offline mode. */
  readonly isOnline?: () => boolean;
  readonly telemetry?: VoiceTelemetrySink;
  readonly now?: () => number;
}

interface BrowserSpeechWindow {
  readonly speechSynthesis?: SpeechSynthesisLike;
  readonly SpeechSynthesisUtterance?: new (text: string) => UtteranceLike;
}

function browserWindow(): BrowserSpeechWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as BrowserSpeechWindow;
}

function defaultIsOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

/**
 * Web Speech adapter. On-device voices (`localService`) are used offline;
 * when offline and only remote voices exist (or no voice list is populated),
 * `availability()` reports `no_local_voice_offline` and nothing is spoken.
 */
export function createWebSpeechTtsAdapter(deps: WebSpeechDeps = {}): TtsAdapter {
  const now = deps.now ?? (() => Date.now());
  const online = deps.isOnline ?? defaultIsOnline;
  const telemetry = deps.telemetry;
  let pendingStop: (() => void) | null = null;

  const getSynth = (): SpeechSynthesisLike | null => {
    if (deps.synth !== undefined) return deps.synth;
    return browserWindow()?.speechSynthesis ?? null;
  };
  const getUtteranceCtor = (): (new (text: string) => UtteranceLike) | null => {
    if (deps.Utterance !== undefined) return deps.Utterance;
    return browserWindow()?.SpeechSynthesisUtterance ?? null;
  };
  const voices = (synth: SpeechSynthesisLike): readonly SpeechVoiceLike[] => synth.getVoices?.() ?? [];

  const availability = (): TtsAvailability => {
    const synth = getSynth();
    const Ctor = getUtteranceCtor();
    if (synth === null || Ctor === null) return { available: false, reason: "no_speech_synthesis" };
    const list = voices(synth);
    const offline = !online();
    if (offline) {
      if (list.length === 0) return { available: false, reason: "no_local_voice_offline" };
      const hasLocal = list.some((voice) => voice.localService === true);
      if (!hasLocal) return { available: false, reason: "no_local_voice_offline" };
      return { available: true };
    }
    if (list.length > 0) {
      // The voice list is populated; availability depends on the locale asked
      // for at speak time. Report available so the caller can try; `speak`
      // returns `unavailable` honestly when no voice matches.
      return { available: true };
    }
    // Online with an empty list: the browser may still have a default voice.
    return { available: true };
  };

  const emit = (outcome: TtsOutcome, locale: string, startedAt: number, offline: boolean): void => {
    if (telemetry === undefined) return;
    telemetry.record({
      surface: "readback",
      locale,
      adapter: "web-speech",
      outcome: outcome as VoiceTelemetryOutcome,
      atMs: now(),
      durationMs: Math.max(0, now() - startedAt),
      offline,
    });
  };

  const stop = (): void => {
    const synth = getSynth();
    try {
      synth?.cancel();
    } catch {
      // Restricted environments can throw on cancel; stopping is best effort.
    }
    const stopCurrent = pendingStop;
    pendingStop = null;
    stopCurrent?.();
  };

  const speak = (options: TtsSpeakOptions): Promise<TtsOutcome> => {
    const text = options.text.trim();
    if (text === "") return Promise.resolve("unavailable");
    const synth = getSynth();
    const Ctor = getUtteranceCtor();
    if (synth === null || Ctor === null) return Promise.resolve("unavailable");
    const offline = !online();
    const locale = resolveSpeechLocale(options.languageTag);
    const startedAt = now();
    const list = voices(synth);
    const matched = pickVoiceForLocale(list, locale);
    if (offline) {
      if (matched === null || matched.localService !== true) {
        emit("unavailable", locale, startedAt, true);
        return Promise.resolve("unavailable");
      }
    } else if (list.length > 0 && matched === null) {
      emit("unavailable", locale, startedAt, false);
      return Promise.resolve("unavailable");
    }
    if (options.signal?.aborted) {
      emit("stopped", locale, startedAt, offline);
      return Promise.resolve("stopped");
    }

    return new Promise<TtsOutcome>((resolve) => {
      let settled = false;
      const utterance = new Ctor(text);
      utterance.lang = locale;
      utterance.rate = 0.94;
      utterance.voice = matched;

      const cleanup = (): void => {
        options.signal?.removeEventListener?.("abort", onAbort);
        if (pendingStop === stopHandler) pendingStop = null;
        utterance.onstart = null;
        utterance.onend = null;
        utterance.onerror = null;
      };
      const finish = (outcome: TtsOutcome): void => {
        if (settled) return;
        settled = true;
        cleanup();
        emit(outcome, locale, startedAt, offline);
        if (outcome === "ended" || outcome === "stopped") options.onEnd?.();
        resolve(outcome);
      };
      const stopHandler = (): void => finish("stopped");
      const onAbort = (): void => {
        try {
          synth.cancel();
        } catch {
          // Best effort.
        }
        finish("stopped");
      };
      utterance.onstart = () => {
        if (settled) return;
        options.onStart?.();
      };
      utterance.onend = () => finish("ended");
      utterance.onerror = (event) => {
        const code = event.error ?? "";
        finish(code === "canceled" || code === "interrupted" ? "stopped" : "failed");
      };
      pendingStop = stopHandler;
      options.signal?.addEventListener?.("abort", onAbort, { once: true });
      try {
        if (synth.paused === true) synth.resume?.();
        synth.speak(utterance);
      } catch {
        finish("failed");
      }
    });
  };

  return {
    name: "web-speech",
    offlineCapable: true,
    availability,
    speak,
    stop,
  };
}

export interface FakeTtsOptions {
  readonly available?: boolean;
  readonly unavailableReason?: TtsUnavailableReason;
  readonly offlineCapable?: boolean;
  /** When true, `speak` stays pending until `releaseAll()` or `stop()`. */
  readonly holdOpen?: boolean;
  readonly fail?: boolean;
  readonly blocked?: boolean;
  readonly startLatencyMs?: number;
  readonly clock?: { advance(ms: number): void };
  readonly now?: () => number;
  readonly telemetry?: VoiceTelemetrySink;
}

/**
 * Scripted test double. It records only closed-set metadata (adapter, locale,
 * outcome, timing) — never the spoken text — mirroring production telemetry.
 */
export class FakeTtsAdapter implements TtsAdapter {
  readonly name = "fake";
  readonly offlineCapable: boolean;
  readonly metadata: { readonly locale: string; readonly outcome: TtsOutcome; readonly timeToStartMs: number }[] = [];
  speakCalls = 0;
  stopCalls = 0;
  private readonly options: FakeTtsOptions;
  private readonly pending: ((outcome: TtsOutcome) => void)[] = [];

  constructor(options: FakeTtsOptions = {}) {
    this.options = options;
    this.offlineCapable = options.offlineCapable ?? true;
  }

  availability(): TtsAvailability {
    if (this.options.available === false) {
      return { available: false, reason: this.options.unavailableReason ?? "no_speech_synthesis" };
    }
    return { available: true };
  }

  speak(options: TtsSpeakOptions): Promise<TtsOutcome> {
    this.speakCalls += 1;
    const locale = resolveSpeechLocale(options.languageTag);
    const startedAt = this.options.now?.() ?? 0;
    if (this.availability().available === false) {
      this.metadata.push({ locale, outcome: "unavailable", timeToStartMs: 0 });
      return Promise.resolve("unavailable");
    }
    if (options.signal?.aborted) {
      this.metadata.push({ locale, outcome: "stopped", timeToStartMs: 0 });
      return Promise.resolve("stopped");
    }
    if (this.options.fail === true) {
      this.metadata.push({ locale, outcome: "failed", timeToStartMs: 0 });
      return Promise.resolve("failed");
    }
    if (this.options.blocked === true) {
      this.metadata.push({ locale, outcome: "blocked", timeToStartMs: 0 });
      return Promise.resolve("blocked");
    }
    const latency = this.options.startLatencyMs ?? 0;
    if (latency > 0) this.options.clock?.advance(latency);
    options.onStart?.();
    const timeToStartMs = Math.max(0, (this.options.now?.() ?? startedAt + latency) - startedAt);

    if (this.options.holdOpen === true) {
      return new Promise<TtsOutcome>((resolve) => {
        let done = false;
        const settle = (outcome: TtsOutcome): void => {
          if (done) return;
          done = true;
          this.metadata.push({ locale, outcome, timeToStartMs });
          if (outcome === "ended" || outcome === "stopped") options.onEnd?.();
          this.options.telemetry?.record({
            surface: "readback",
            locale,
            adapter: this.name,
            outcome: outcome as VoiceTelemetryOutcome,
            atMs: startedAt + timeToStartMs,
            timeToStartMs,
          });
          resolve(outcome);
        };
        this.pending.push(settle);
        options.signal?.addEventListener?.("abort", () => settle("stopped"), { once: true });
      });
    }
    this.metadata.push({ locale, outcome: "ended", timeToStartMs });
    options.onEnd?.();
    return Promise.resolve("ended");
  }

  /** Settles every held utterance (tests use "ended"). */
  releaseAll(outcome: TtsOutcome = "ended"): void {
    const list = this.pending.splice(0);
    for (const settle of list) settle(outcome);
  }

  stop(): void {
    this.stopCalls += 1;
    const list = this.pending.splice(0);
    for (const settle of list) settle("stopped");
  }
}
