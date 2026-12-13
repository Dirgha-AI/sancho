import { apiPath, TtsRequestSchema, TtsResponseSchema } from "@sancho/core";
import { playChime } from "@/ui/sound";

export interface VoiceLike {
  readonly lang: string;
  readonly name: string;
  readonly localService?: boolean;
}

export const DEFAULT_DEMO_CONSENT_ID = "00000000-0000-4000-8000-000000000099";
const DEFAULT_TTS_TIMEOUT_MS = 6000;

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
  // On-device (local) voices first: remote voices can be silent on Android
  // when the network speech engine is slow to start.
  const preferredLocal = pool.find((v) => v.localService && preferredPattern.test(v.name));
  if (preferredLocal) return preferredLocal;
  const local = pool.find((v) => v.localService);
  if (local) return local;
  const preferred = pool.find((v) => preferredPattern.test(v.name));
  return preferred ?? pool[0] ?? null;
}

export function estimateSpeechDurationMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(4200, Math.max(1100, words * 280));
}

let activeTimer: ReturnType<typeof setTimeout> | null = null;
let activeToken = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioCleanup: (() => void) | null = null;
let activeFetchAbort: AbortController | null = null;
let activeSpeechAbort: (() => void) | null = null;
let activeCleanup: (() => void) | null = null;

export function stopSpeech(): void {
  activeToken++;
  if (activeTimer !== null) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (activeFetchAbort !== null) {
    activeFetchAbort.abort();
    activeFetchAbort = null;
  }
  if (activeSpeechAbort !== null) {
    activeSpeechAbort();
    activeSpeechAbort = null;
  }
  if (activeAudio !== null) {
    try {
      activeAudio.pause?.();
    } catch {
      // Ignore audio pause errors in restricted environments
    }
    activeAudio = null;
  }
  if (activeAudioCleanup !== null) {
    activeAudioCleanup();
    activeAudioCleanup = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      // Only cancel when something is actually queued/speaking: a bare
      // cancel() immediately before speak() swallows the next utterance
      // on Android Chrome engines.
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // Ignore synthesis cancel errors in restricted environments
    }
  }
  activeCleanup?.();
  activeCleanup = null;
}

let speechUnlocked = false;
let sharedAudioContext: AudioContext | null = null;
const ttsDebugLog: string[] = [];

export function pushTtsDebug(line: string): void {
  ttsDebugLog.push(line);
  if (ttsDebugLog.length > 40) ttsDebugLog.splice(0, ttsDebugLog.length - 40);
}

export function getTtsDiagnostics(): readonly string[] {
  return ttsDebugLog;
}

/**
 * Gesture unlock: call from the first pointerdown. Resumes one shared
 * AudioContext and speaks a silent utterance so later auto-speak (after
 * async chat fetches) is allowed by Chrome's activation rules.
 */
export function primeSpeechUnlock(): void {
  try {
    if (typeof window === "undefined") return;
    if (!sharedAudioContext && typeof AudioContext !== "undefined") {
      sharedAudioContext = new AudioContext();
    }
    if (sharedAudioContext && sharedAudioContext.state === "suspended") {
      void sharedAudioContext.resume();
    }
  } catch {
    // Ignore restricted environments.
  }
  if (speechUnlocked) return;
  speechUnlocked = true;
  try {
    if ("speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined") {
      const synth = window.speechSynthesis;
      if (synth.paused) synth.resume();
      const silent = new SpeechSynthesisUtterance(" ");
      silent.volume = 0;
      synth.speak(silent);
    }
  } catch {
    // Ignore restricted environments.
  }
}

export function isSpeechUnlocked(): boolean {
  return speechUnlocked;
}

function waitForVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const existing = synth.getVoices?.() ?? [];
  if (existing.length > 0) return Promise.resolve(existing);

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (poll !== null) {
        clearInterval(poll);
        poll = null;
      }
      synth.removeEventListener?.("voiceschanged", onChanged);
      resolve(synth.getVoices?.() ?? []);
    };
    const onChanged = () => {
      if ((synth.getVoices?.() ?? []).length > 0) finish();
    };
    synth.addEventListener?.("voiceschanged", onChanged);
    // Android Chrome often populates voices 0.5-2s after the first call;
    // a 160ms wait raced that and silently fell through to the fixture.
    poll = setInterval(() => {
      if ((synth.getVoices?.() ?? []).length > 0) finish();
    }, 100);
    timer = setTimeout(finish, 2000);
  });
}

export interface SpeakOptions {
  readonly text: string;
  readonly languageTag: string;
  readonly consentId?: string;
  readonly caseId?: string;
  /**
   * Server voice role ("agent" | "kamala"), forwarded to POST /v1/tts so the
   * server provider picks the per-role voice. The Web Speech path ignores
   * this: the browser engine has no per-role server voices to select.
   */
  readonly voice?: "agent" | "kamala";
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onStart?: () => void;
  readonly onEnd?: () => void;
}

export interface ServerTtsOptions extends SpeakOptions {
  readonly signal?: AbortSignal;
}

interface AudioSource {
  readonly src: string;
  readonly revoke: () => void;
}

function decodeBase64(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function detectAudioMime(bytes: Uint8Array): string {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return "audio/wav";
  }
  if (
    bytes.length >= 3 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))
  ) {
    return "audio/mpeg";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "audio/ogg";
  }
  return "audio/wav";
}

function createAudioSource(audioBase64: string): AudioSource | null {
  const bytes = decodeBase64(audioBase64);
  if (!bytes || bytes.length === 0) return null;
  const mime = detectAudioMime(bytes);
  // Use Blob URLs when available so CSP `media-src 'self' blob:` allows playback; revoke on settle/stop.
  if (
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    try {
      const blob = new Blob([bytes.slice().buffer], { type: mime });
      const objectUrl = URL.createObjectURL(blob);
      let revoked = false;
      return {
        src: objectUrl,
        revoke: () => {
          if (revoked) return;
          revoked = true;
          try {
            URL.revokeObjectURL?.(objectUrl);
          } catch {
            // Ignore revoke errors in restricted environments
          }
        },
      };
    } catch {
      // Fall through to data URL if Blob URL creation is unavailable
    }
  }
  return {
    src: `data:${mime};base64,${audioBase64}`,
    revoke: () => undefined,
  };
}

function playTtsAudio(
  source: AudioSource,
  token: number,
  onStart?: () => void,
  onEnd?: () => void,
): Promise<boolean> {
  if (typeof Audio === "undefined") {
    source.revoke();
    return Promise.resolve(false);
  }

  let element: HTMLAudioElement;
  try {
    element = new Audio(source.src);
  } catch {
    source.revoke();
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;
    let audioStarted = false;

    const markStarted = () => {
      if (audioStarted || settled || token !== activeToken) return;
      audioStarted = true;
      onStart?.();
    };

    const cleanup = () => {
      if (activeAudio === element) {
        activeAudio = null;
      }
      if (activeAudioCleanup === stopHandler) {
        activeAudioCleanup = null;
      }
      element.removeEventListener?.("ended", handleEnded);
      element.removeEventListener?.("error", handleError);
      element.onended = null;
      element.onerror = null;
      source.revoke();
    };

    const handleEnded = () => {
      if (settled) return;
      markStarted();
      settled = true;
      cleanup();
      if (token === activeToken) {
        onEnd?.();
      }
      resolve(true);
    };

    const handleError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (audioStarted) {
        if (token === activeToken) {
          onEnd?.();
        }
        resolve(true);
      } else {
        resolve(false);
      }
    };

    const stopHandler = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (audioStarted) {
        onEnd?.();
      }
      resolve(audioStarted);
    };

    activeAudio = element;
    activeAudioCleanup = stopHandler;

    if (typeof element.addEventListener === "function") {
      element.addEventListener("ended", handleEnded, { once: true });
      element.addEventListener("error", handleError, { once: true });
    }
    element.onended = handleEnded;
    element.onerror = handleError;

    try {
      const playResult = element.play?.();
      void Promise.resolve(playResult).then(
        () => {
          if (!settled) {
            markStarted();
          }
        },
        () => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(false);
          }
        },
      );
    } catch {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(false);
      }
    }
  });
}

async function tryServerTts(options: ServerTtsOptions, token: number): Promise<boolean> {
  const text = options.text.trim();
  if (!text) return false;
  if (options.signal?.aborted || token !== activeToken) return false;

  const fetcher = options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch : undefined);
  if (!fetcher) return false;

  const requestPayload = TtsRequestSchema.safeParse({
    consentId: options.consentId ?? DEFAULT_DEMO_CONSENT_ID,
    languageTag: options.languageTag,
    text,
    ...(options.caseId ? { caseId: options.caseId } : {}),
    ...(options.voice ? { voice: options.voice } : {}),
  });
  if (!requestPayload.success) return false;

  const timeoutMs = options.timeoutMs ?? DEFAULT_TTS_TIMEOUT_MS;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const onCallerAbort = () => controller?.abort();

  if (controller) {
    activeFetchAbort = controller;
    if (options.signal) {
      options.signal.addEventListener?.("abort", onCallerAbort, { once: true });
    }
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const response = await fetcher(apiPath("/v1/tts", {}), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestPayload.data),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok || token !== activeToken || options.signal?.aborted) {
      return false;
    }
    const raw: unknown = await response.json();
    const parsed = TtsResponseSchema.safeParse(raw);
    if (!parsed.success || token !== activeToken || options.signal?.aborted) {
      return false;
    }
    // Demo-fixture audio is a silent placeholder, never audible speech.
    if (parsed.data.provenance.provider === "demo-fixture") return false;
    pushTtsDebug(`server-tts provider=${parsed.data.provenance.provider}`);
    const source = createAudioSource(parsed.data.result.audioBase64);
    if (!source) return false;
    return await playTtsAudio(source, token, options.onStart, options.onEnd);
  } catch {
    return false;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (activeFetchAbort === controller) activeFetchAbort = null;
    options.signal?.removeEventListener?.("abort", onCallerAbort);
  }
}

/**
 * Attempts server-side speech synthesis via `POST /v1/tts` and plays the decoded audio.
 * Returns `false` cleanly if offline, unconfigured, rejected, or audio playback cannot start.
 */
export async function serverTtsFallback(options: ServerTtsOptions): Promise<boolean> {
  return tryServerTts(options, activeToken);
}

function tryWebSpeech(
  synth: SpeechSynthesis,
  text: string,
  locale: string,
  voice: SpeechSynthesisVoice | null,
  token: number,
  onStart: () => void,
): Promise<"ended" | "failed" | "stopped" | "blocked"> {
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = locale;
    if (voice !== null) utterance.voice = voice;
    utterance.rate = 0.94;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    let startTimer: ReturnType<typeof setTimeout> | null = null;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (startTimer !== null) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (safetyTimer !== null) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      if (activeSpeechAbort === abortHandler) {
        activeSpeechAbort = null;
      }
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
    };

    const finish = (outcome: "ended" | "failed" | "stopped" | "blocked") => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const abortHandler = () => finish("stopped");
    activeSpeechAbort = abortHandler;

    startTimer = setTimeout(() => {
      if (!started && !settled) {
        try {
          synth.cancel();
        } catch {
          // Ignore synthesis cancel errors in restricted environments
        }
        finish(token !== activeToken ? "stopped" : "failed");
      }
    }, 8000);

    safetyTimer = setTimeout(() => {
      finish(token !== activeToken ? "stopped" : started ? "ended" : "failed");
    }, Math.max(5000, estimateSpeechDurationMs(text) * 2));

    utterance.onstart = () => {
      if (settled) return;
      if (token !== activeToken) {
        finish("stopped");
        return;
      }
      started = true;
      if (startTimer !== null) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      onStart();
    };

    utterance.onend = () => {
      if (token !== activeToken) {
        finish("stopped");
        return;
      }
      if (!started) {
        started = true;
        onStart();
      }
      finish("ended");
    };

    utterance.onerror = (event) => {
      if (token !== activeToken) {
        finish("stopped");
        return;
      }
      if (event?.error === "not-allowed" && !started) {
        finish("blocked");
        return;
      }
      finish(started ? "ended" : "failed");
    };

    // Defer speaks a tick after any cancel(): cancelling and speaking in
    // the same task is swallowed by Android Chrome engines (silent fail).
    // Also resume a paused synthesiser: later speak() calls are dropped.
    setTimeout(() => {
      if (settled) return;
      try {
        if (synth.paused) synth.resume();
        synth.speak(utterance);
      } catch {
        finish("failed");
      }
    }, 30);
  });
}

/**
 * Bilingual Hindi + English TTS playback:
 * 1. Selects the native `hi-IN` / `en-IN` / `ta-IN` voice from Web Speech (handling async `voiceschanged`).
 * 2. Falls back to server-side `POST /v1/tts` synthesis when Web Speech is unavailable, lacks a matching voice, or errors.
 * 3. Falls back cleanly to a calm tone cue + readable duration timer if neither browser nor server TTS is available.
 */
export async function speakTextBilingual(options: SpeakOptions): Promise<void> {
  const text = options.text.trim();
  if (!text) return;

  stopSpeech();
  const token = activeToken;
  const locale = resolveSpeechLocale(options.languageTag);

  let started = false;
  let ended = false;
  const notifyStart = () => {
    if (token !== activeToken || started || ended) return;
    started = true;
    options.onStart?.();
  };
  let localCleanup: (() => void) | null = null;
  const finish = () => {
    if (token !== activeToken || ended) return;
    ended = true;
    if (activeCleanup === localCleanup) {
      activeCleanup = null;
    }
    options.onEnd?.();
  };
  localCleanup = () => {
    if (ended) return;
    ended = true;
    options.onEnd?.();
  };
  activeCleanup = localCleanup;

  // Server voice first when the caller supplied a consent id (the chat
  // voice loop): ElevenLabs/HeyGen mp3 via /v1/tts is audible even when
  // the phone's own speech engine silently drops utterances (Samsung
  // engines can fire start/end with no sound). Web Speech remains the
  // fallback when server playback is unavailable or blocked.
  const preferServer = Boolean(options.consentId);
  if (preferServer) {
    const playedFirst = await tryServerTts(
      {
        text,
        languageTag: options.languageTag,
        consentId: options.consentId,
        caseId: options.caseId,
        voice: options.voice,
        voice: options.voice,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        onStart: notifyStart,
        onEnd: finish,
      },
      token,
    );
    if (playedFirst || token !== activeToken || ended) return;
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined") {
    try {
      const synth = window.speechSynthesis;
      const voices = await waitForVoices(synth);
      if (token !== activeToken || ended) return;

      const matched = pickBestVoice(voices, locale);
      // No matched voice but voices still loading (empty list): a lang-only
      // utterance lets the browser's default voice try before server TTS.
      // Voices loaded with no locale match skip straight to server TTS.
      pushTtsDebug(`locale=${locale} voices=${voices.length} matched=${matched ? `${matched.lang}:${matched.name}` : "none"}`);
      if (matched !== null || voices.length === 0) {
        let outcome = await tryWebSpeech(synth, text, locale, matched, token, notifyStart);
        if (outcome === "failed" && matched !== null && token === activeToken && !ended) {
          // Explicit voice refused (common on Android engines): retry once
          // with the browser default voice for this language.
          outcome = await tryWebSpeech(synth, text, locale, null, token, notifyStart);
        }
        pushTtsDebug(`web-speech outcome=${outcome}`);
        if (outcome === "ended") {
          finish();
          return;
        }
        if (outcome === "blocked") {
          // No user activation for speech: never pretend to speak. The
          // Listen button (a tap) is the audible path in this state.
          finish();
          return;
        }
        if (outcome === "stopped" || token !== activeToken || ended) {
          return;
        }
      }
    } catch {
      // Fall through to server TTS fallback below
    }
  }

  if (token !== activeToken || ended) return;

  if (!preferServer) {
    const playedServerTts = await tryServerTts(
      {
        text,
        languageTag: options.languageTag,
        consentId: options.consentId,
        caseId: options.caseId,
        voice: options.voice,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        onStart: notifyStart,
        onEnd: finish,
      },
      token,
    );
    if (playedServerTts || token !== activeToken || ended) return;
  }

  // No audible path (no device voice, no real server TTS): finish WITHOUT
  // claiming speech — the text stays readable and Listen can be retried.
  pushTtsDebug("no-audible-path: silent finish (no speaking state)");
  finish();
}

export function speakText(options: SpeakOptions): Promise<void>;
export function speakText(
  text: string,
  languageTag: string,
  onEnd?: () => void,
  onStart?: () => void,
): Promise<void>;
export function speakText(
  textOrOptions: string | SpeakOptions,
  languageTag?: string,
  onEnd?: () => void,
  onStart?: () => void,
): Promise<void> {
  if (typeof textOrOptions === "string") {
    return speakTextBilingual({
      text: textOrOptions,
      languageTag: languageTag ?? "en",
      onEnd,
      onStart,
    });
  }
  return speakTextBilingual(textOrOptions);
}
