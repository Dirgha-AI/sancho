import { playPrompt, stopPrompt } from "@/audio/player";
import { pickBestVoice, resolveSpeechLocale, type VoiceLike } from "@/audio/tts";
import { promptAudioUrl } from "./promptManifest";

/**
 * Honest prompt playback for the intake screen.
 *
 * The only evidence that a question was read aloud is the audio element's
 * `ended` event or the synthesis utterance's `onend` event. There is deliberately
 * no timer in this module: a missing recording plus a missing voice must never
 * turn into a chime, a pause, and a "prompt ended" event that the UI then treats
 * as a successful reading. When neither path can play, the caller receives an
 * `unavailable` decision with a persistent notice and must let the patient read
 * the question and use the buttons. `mayAdvanceAfterPrompt` is the single
 * predicate for moving the intake state on: only `ended` qualifies.
 *
 * Everything here is offline and on-device: bundled manifest entries and the
 * browser's installed Web Speech voices. No provider call, no network request.
 */

export const PROMPT_AUDIO_UNAVAILABLE_MESSAGE = "Audio unavailable. Read the question or use the buttons.";

export type PromptVoice = VoiceLike;

export interface PromptAudioNotice {
  readonly kind: "audio-unavailable";
  readonly message: typeof PROMPT_AUDIO_UNAVAILABLE_MESSAGE;
  readonly persistent: true;
  readonly dismissible: false;
  readonly role: "status";
  readonly ariaLive: "polite";
  /** Button answers stay available; only the spoken prompt is missing. */
  readonly allowsButtonAnswers: true;
  /** Never set: no audio was played, so the question has not been read aloud. */
  readonly spoken: false;
}

export const PROMPT_AUDIO_UNAVAILABLE_NOTICE: PromptAudioNotice = Object.freeze({
  kind: "audio-unavailable",
  message: PROMPT_AUDIO_UNAVAILABLE_MESSAGE,
  persistent: true,
  dismissible: false,
  role: "status",
  ariaLive: "polite",
  allowsButtonAnswers: true,
  spoken: false,
});

export type PromptAudioUnavailableReason = "no-voice" | "empty-text" | "no-synthesis-port";

export type PromptAudioDecision =
  | {
      readonly kind: "recording";
      readonly questionId: string;
      readonly languageTag: string;
      readonly url: string;
    }
  | {
      readonly kind: "synthesis";
      readonly questionId: string;
      readonly languageTag: string;
      readonly text: string;
      readonly locale: string;
      readonly voice: PromptVoice | null;
    }
  | {
      readonly kind: "unavailable";
      readonly questionId: string;
      readonly languageTag: string;
      readonly reason: PromptAudioUnavailableReason;
      readonly notice: PromptAudioNotice;
    };

export interface ResolvePromptAudioInput {
  readonly questionId: string;
  readonly languageTag: string;
  readonly text: string;
  /** Installed voices. An empty list means the device has no speech voice today. */
  readonly voices?: readonly PromptVoice[];
  readonly manifest?: ReadonlySet<string>;
}

/**
 * Deterministic choice of recording, synthesis or an honest unavailable notice.
 * Same input, same decision; no I/O, no timers, no globals.
 */
export function resolvePromptAudioDecision(input: ResolvePromptAudioInput): PromptAudioDecision {
  const { questionId, languageTag, text } = input;

  const url = promptAudioUrl(languageTag, questionId, input.manifest);
  if (url !== null) {
    return { kind: "recording", questionId, languageTag, url };
  }

  if (text.trim() === "") {
    return {
      kind: "unavailable",
      questionId,
      languageTag,
      reason: "empty-text",
      notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
    };
  }

  const voices = input.voices ?? [];
  if (voices.length === 0) {
    return {
      kind: "unavailable",
      questionId,
      languageTag,
      reason: "no-voice",
      notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
    };
  }

  const locale = resolveSpeechLocale(languageTag);
  return {
    kind: "synthesis",
    questionId,
    languageTag,
    text,
    locale,
    // A device can have voices but none for this language. The utterance still
    // carries `locale`; the browser either speaks or reports an error, and an
    // error is reported as a failure rather than as a reading.
    voice: pickBestVoice(voices, locale),
  };
}

export type PromptAudioVia = "recording" | "synthesis";

export type PromptAudioOutcome =
  | { readonly kind: "ended"; readonly via: PromptAudioVia }
  | {
      readonly kind: "unavailable";
      readonly reason: PromptAudioUnavailableReason;
      readonly notice: PromptAudioNotice;
    }
  | {
      readonly kind: "failed";
      readonly via: PromptAudioVia;
      readonly notice: PromptAudioNotice;
      readonly detail?: string;
    }
  | { readonly kind: "stopped"; readonly via: PromptAudioVia };

/** The only outcome that may end the prompting phase. */
export function mayAdvanceAfterPrompt(outcome: PromptAudioOutcome): boolean {
  return outcome.kind === "ended";
}

export interface PromptSynthesisRequest {
  readonly text: string;
  readonly lang: string;
  readonly voice: PromptVoice | null;
  readonly onStart: () => void;
  readonly onEnd: () => void;
  readonly onError: (detail?: string) => void;
}

export interface PromptSynthesisPort {
  speak(request: PromptSynthesisRequest): void;
  cancel(): void;
}

export interface PromptAudioPorts {
  readonly playRecording?: (url: string) => Promise<"ended" | "error" | "stopped">;
  readonly stopRecording?: () => void;
  readonly synthesis?: PromptSynthesisPort | null;
}

export interface PromptAudioHandlers {
  readonly onStart?: (via: PromptAudioVia) => void;
  readonly onEnd?: (via: PromptAudioVia) => void;
  readonly onUnavailable?: (notice: PromptAudioNotice) => void;
  readonly onFailed?: (notice: PromptAudioNotice, via: PromptAudioVia) => void;
}

export interface PromptAudioSession {
  readonly outcome: Promise<PromptAudioOutcome>;
  /** Cancels the current playback. The outcome resolves as `stopped`, never `ended`. */
  stop(): void;
}

/**
 * Plays the plan and resolves only on real evidence. `onEnd` is called only for a
 * genuine `ended`/`onend`, so wiring it to the intake `promptEnded` event cannot
 * mark an unheard question as read.
 */
export function startPromptAudio(
  decision: PromptAudioDecision,
  ports: PromptAudioPorts = {},
  handlers: PromptAudioHandlers = {},
): PromptAudioSession {
  if (decision.kind === "unavailable") {
    handlers.onUnavailable?.(decision.notice);
    return {
      outcome: Promise.resolve({
        kind: "unavailable",
        reason: decision.reason,
        notice: decision.notice,
      }),
      stop: () => undefined,
    };
  }

  if (decision.kind === "recording") {
    if (!ports.playRecording) {
      handlers.onFailed?.(PROMPT_AUDIO_UNAVAILABLE_NOTICE, "recording");
      return {
        outcome: Promise.resolve({
          kind: "failed",
          via: "recording",
          notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
          detail: "no-recording-port",
        }),
        stop: () => ports.stopRecording?.(),
      };
    }

    const outcome = ports.playRecording(decision.url).then(
      (result): PromptAudioOutcome => {
        if (result === "ended") {
          handlers.onEnd?.("recording");
          return { kind: "ended", via: "recording" };
        }
        if (result === "stopped") {
          return { kind: "stopped", via: "recording" };
        }
        handlers.onFailed?.(PROMPT_AUDIO_UNAVAILABLE_NOTICE, "recording");
        return {
          kind: "failed",
          via: "recording",
          notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
          detail: "recording-error",
        };
      },
      (error: unknown): PromptAudioOutcome => {
        handlers.onFailed?.(PROMPT_AUDIO_UNAVAILABLE_NOTICE, "recording");
        return {
          kind: "failed",
          via: "recording",
          notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
          detail: error instanceof Error ? error.message : String(error),
        };
      },
    );
    return { outcome, stop: () => ports.stopRecording?.() };
  }

  const synthesis = ports.synthesis ?? null;
  if (synthesis === null) {
    handlers.onUnavailable?.(PROMPT_AUDIO_UNAVAILABLE_NOTICE);
    return {
      outcome: Promise.resolve({
        kind: "unavailable",
        reason: "no-synthesis-port",
        notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
      }),
      stop: () => undefined,
    };
  }

  let settled = false;
  let resolveOutcome: (outcome: PromptAudioOutcome) => void = () => undefined;
  const outcome = new Promise<PromptAudioOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  const settle = (result: PromptAudioOutcome): void => {
    if (settled) return;
    settled = true;
    resolveOutcome(result);
  };
  const fail = (detail?: string): void => {
    if (settled) return;
    handlers.onFailed?.(PROMPT_AUDIO_UNAVAILABLE_NOTICE, "synthesis");
    settle({
      kind: "failed",
      via: "synthesis",
      notice: PROMPT_AUDIO_UNAVAILABLE_NOTICE,
      detail,
    });
  };
  const stop = (): void => {
    if (settled) return;
    try {
      synthesis.cancel();
    } catch {
      // Cancelling in a restricted environment is best effort; the outcome is
      // still `stopped`, never `ended`.
    }
    settle({ kind: "stopped", via: "synthesis" });
  };

  try {
    synthesis.speak({
      text: decision.text,
      lang: decision.locale,
      voice: decision.voice,
      onStart: () => {
        if (!settled) handlers.onStart?.("synthesis");
      },
      onEnd: () => {
        if (settled) return;
        handlers.onEnd?.("synthesis");
        settle({ kind: "ended", via: "synthesis" });
      },
      onError: (detail) => {
        fail(detail);
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  return { outcome, stop };
}

function browserSynth(): SpeechSynthesis | null {
  if (typeof window === "undefined") return null;
  if (!("speechSynthesis" in window)) return null;
  try {
    return window.speechSynthesis ?? null;
  } catch {
    return null;
  }
}

/** Installed Web Speech voices, or an empty list when the device has none. */
export function readPromptVoices(synth: SpeechSynthesis | null = browserSynth()): readonly PromptVoice[] {
  if (synth === null) return [];
  try {
    return synth.getVoices();
  } catch {
    return [];
  }
}

/**
 * Notifies when the voice list arrives or changes. Browsers populate voices
 * asynchronously after first use; this listens for the event only, without a
 * timer, so the UI can recompute the decision when the list actually fills.
 */
export function subscribePromptVoices(listener: () => void, synth: SpeechSynthesis | null = browserSynth()): () => void {
  if (synth === null || typeof synth.addEventListener !== "function") return () => undefined;
  const handler = (): void => listener();
  synth.addEventListener("voiceschanged", handler);
  return () => synth.removeEventListener("voiceschanged", handler);
}

/** The real Web Speech port, or null when the browser has no synthesis. */
export function browserSynthesisPort(synth: SpeechSynthesis | null = browserSynth()): PromptSynthesisPort | null {
  if (synth === null) return null;
  if (typeof SpeechSynthesisUtterance === "undefined") return null;

  return {
    speak(request) {
      const utterance = new SpeechSynthesisUtterance(request.text);
      utterance.lang = request.lang;
      utterance.rate = 0.94;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;
      if (request.voice !== null) {
        // Resolve the structural voice back to the browser's own instance; a
        // plain object is not accepted by every engine.
        let installed: readonly SpeechSynthesisVoice[] = [];
        try {
          installed = synth.getVoices();
        } catch {
          installed = [];
        }
        const match = installed.find(
          (candidate) => candidate.name === request.voice?.name && candidate.lang === request.voice?.lang,
        );
        if (match) utterance.voice = match;
      }
      utterance.onstart = () => request.onStart();
      utterance.onend = () => request.onEnd();
      utterance.onerror = (event) => request.onError(event.error);
      synth.speak(utterance);
    },
    cancel() {
      synth.cancel();
    },
  };
}

/** Resolves the plan against this device's installed voices. No network. */
export function resolveBrowserPromptAudio(input: Omit<ResolvePromptAudioInput, "voices">): PromptAudioDecision {
  return resolvePromptAudioDecision({ ...input, voices: readPromptVoices() });
}

/** Starts playback with the real recording player and Web Speech. */
export function startBrowserPromptAudio(
  decision: PromptAudioDecision,
  handlers: PromptAudioHandlers = {},
): PromptAudioSession {
  return startPromptAudio(
    decision,
    { playRecording: playPrompt, stopRecording: stopPrompt, synthesis: browserSynthesisPort() },
    handlers,
  );
}
