import { requestMicrophone, startTake, type Take } from "@/intake/recorder";
import { asrConfidenceOf, transcribeAnswer } from "@/intake/transcribe";

/**
 * Tiered voice transport for the chat dock.
 *
 * Tier 2 is the browser SpeechRecognition API when the platform offers it.
 * Any Tier-2 failure — constructor missing in a WebView, `start()` throwing,
 * an `onerror` (permission denied, no-speech, audio-capture, network) —
 * automatically falls back to Tier 3: a MediaRecorder take flushed through
 * the consent-gated `/v1/asr` transcription (`transcribeAnswer`). Tier 3
 * needs a consent id; without one it is unavailable and the failure is
 * reported through `onError` instead of a dead end. Raw SR errors never
 * reach the patient as terminal states.
 */

export type VoiceTransportState = "idle" | "listening" | "processing";
export type VoiceTransportTier = "sr" | "recorder";
export type VoiceTransportErrorKind = "denied" | "unavailable" | "consent" | "failed";

export interface VoiceTransportCallbacks {
  /**
   * Final transcript text (Tier 2 result or Tier 3 ASR), never interim. `tier` says which path produced it.
   * `asrConfidence` (X10) is the worst-segment ASR score for Tier 3, the minimum SR alternative confidence
   * for Tier 2 when the platform reports one, and `null` when the path reports none (unknown hearing).
   */
  onTranscript: (transcript: string, tier: VoiceTransportTier | null, autoSend: boolean, asrConfidence: number | null) => void;
  /** Live interim display text (SR tier): finals so far + current interim words. */
  onInterim?: (text: string) => void;
  onState?: (state: VoiceTransportState) => void;
  /** Recorder-tier RMS level 0..1. Speech recognition reports no level. */
  onLevel?: (level: number) => void;
  /** Terminal failure for this capture. The composer stays usable. */
  onError?: (kind: VoiceTransportErrorKind) => void;
}

export interface VoiceTransportOptions {
  readonly languageTag: string;
  /** Cloud-ASR consent id for Tier 3. `null` makes Tier 3 unavailable. */
  readonly consentId: string | null;
  readonly caseId?: string;
  readonly fetchFn?: typeof fetch;
}

export interface VoiceTransport {
  start: () => Promise<void>;
  /** Ends the capture: SR stops (final result may still land); a recorder take flushes to ASR. */
  stop: () => Promise<void>;
  /** Stops everything without transcribing; safe to call on unmount. */
  dispose: () => void;
  tier: () => VoiceTransportTier | null;
  active: () => boolean;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous?: boolean;
  onresult: ((e: {
    resultIndex?: number;
    results: ArrayLike<ArrayLike<{ transcript: string; confidence?: number }> & { isFinal?: boolean }>;
  }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function recorderAvailable(consentId: string | null): boolean {
  return (
    consentId !== null &&
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/** Silence after speech before a voice turn auto-finishes (audience-paced: slow speakers and mid-sentence pauses must not be cut off). */
const SR_SILENCE_MS = 3000;
const RECORDER_SILENCE_MS = 3000;

export function createVoiceTransport(options: VoiceTransportOptions, callbacks: VoiceTransportCallbacks): VoiceTransport {
  let phase: VoiceTransportState = "idle";
  let tier: VoiceTransportTier | null = null;
  let session = 0;
  let disposed = false;
  let recognition: SpeechRecognitionLike | null = null;
  let take: { stop: () => Promise<Take> } | null = null;
  let cancelRequested = false;
  let srSilenceTimer: ReturnType<typeof setInterval> | null = null;
  let srFinalTexts: string[] = [];
  let srConfidences: number[] = [];
  let srInterimText = "";
  let srHeardSpeech = false;
  let srLastActivityMs = 0;

  const joinedSrFinals = (): string =>
    srFinalTexts.map((t) => t.trim()).filter(Boolean).join(" ").trim();

  const clearSrSilenceTimer = (): void => {
    if (srSilenceTimer !== null) {
      clearInterval(srSilenceTimer);
      srSilenceTimer = null;
    }
  };

  const setPhase = (next: VoiceTransportState): void => {
    if (disposed) return;
    phase = next;
    callbacks.onState?.(next);
  };

  const fail = (kind: VoiceTransportErrorKind): void => {
    clearSrSilenceTimer();
    tier = null;
    recognition = null;
    take = null;
    setPhase("idle");
    callbacks.onError?.(kind);
  };

  const takeSrConfidence = (): number | null => {
    const confidences = srConfidences;
    srConfidences = [];
    return confidences.length > 0 ? Math.min(...confidences) : null;
  };

  const deliver = (transcript: string, autoSend?: boolean, asrConfidence?: number | null): void => {
    clearSrSilenceTimer();
    const deliveredTier = tier;
    tier = null;
    recognition = null;
    take = null;
    setPhase("idle");
    callbacks.onTranscript(
      transcript,
      deliveredTier,
      autoSend ?? deliveredTier === "sr",
      asrConfidence ?? takeSrConfidence(),
    );
  };

  const startRecorder = async (token: number): Promise<void> => {
    if (!recorderAvailable(options.consentId)) {
      fail("unavailable");
      return;
    }
    const stream = await requestMicrophone((constraints) => navigator.mediaDevices.getUserMedia(constraints));
    if (disposed || cancelRequested || token !== session) {
      stream?.getTracks().forEach((track) => track.stop());
      return;
    }
    if (stream === null) {
      fail("denied");
      return;
    }
    try {
      let heardSpeech = false;
      let silenceSinceMs: number | null = null;
      const recorderStartedMs = Date.now();
      take = startTake(stream, {
        onLevel: (level) => {
          callbacks.onLevel?.(level);
          if (disposed || token !== session || tier !== "recorder") return;
          // No speech within 12s: flush anyway so the user gets a graceful
          // ASR result/error instead of a mic that hangs silently forever.
          if (!heardSpeech && Date.now() - recorderStartedMs > 12000) {
            void stop();
            return;
          }
          // Hands-free turn end: once speech has been heard, ~3s of silence
          // finishes the take automatically (no second tap needed, and slow
          // speakers are not cut off mid-request). Threshold is RMS on a
          // 0..1 byte-domain scale; quiet phone speech can be ~0.02, so
          // keep the trigger low and rely on the silence window after it.
          if (level > 0.02) {
            heardSpeech = true;
            silenceSinceMs = null;
          } else if (heardSpeech) {
            silenceSinceMs ??= Date.now();
            if (Date.now() - silenceSinceMs >= RECORDER_SILENCE_MS) {
              heardSpeech = false;
              silenceSinceMs = null;
              void stop();
            }
          }
        },
        onRemaining: () => undefined,
      });
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      fail("unavailable");
      return;
    }
    tier = "recorder";
    setPhase("listening");
  };

  const fallbackToRecorder = (token: number): void => {
    if (disposed || token !== session || tier !== "sr") return;
    clearSrSilenceTimer();
    try {
      recognition?.stop();
    } catch {
      // Best effort: the Tier-3 capture below is what matters.
    }
    recognition = null;
    void startRecorder(token);
  };

  const start = async (): Promise<void> => {
    if (disposed || phase !== "idle") return;
    cancelRequested = false;
    const token = ++session;
    const Ctor = speechRecognitionCtor();
    if (Ctor === null) {
      await startRecorder(token);
      return;
    }
    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      await startRecorder(token);
      return;
    }
    recognition = rec;
    rec.lang = options.languageTag;
    rec.interimResults = true;
    rec.continuous = true;
    srFinalTexts = [];
    srConfidences = [];
    srInterimText = "";
    srHeardSpeech = false;
    srLastActivityMs = Date.now();
    rec.onresult = (event) => {
      if (disposed || token !== session) return;
      const from = event.resultIndex ?? 0;
      const interimParts: string[] = [];
      for (let i = from; i < event.results.length; i++) {
        const entry = event.results[i];
        const transcript = (entry?.[0]?.transcript ?? "").trim();
        if (!transcript) continue;
        srHeardSpeech = true;
        srLastActivityMs = Date.now();
        if (entry?.isFinal !== false) {
          srFinalTexts.push(transcript);
          const confidence = entry?.[0]?.confidence;
          if (typeof confidence === "number" && Number.isFinite(confidence)) srConfidences.push(confidence);
          srInterimText = "";
        } else {
          interimParts.push(transcript);
        }
      }
      if (interimParts.length > 0) srInterimText = interimParts.join(" ").trim();
      const display = [...srFinalTexts, srInterimText].filter(Boolean).join(" ").trim();
      if (display) callbacks.onInterim?.(display);
    };
    rec.onerror = (event) => {
      if (disposed || token !== session || tier !== "sr") return;
      if (event.error === "aborted") return; // stop() path; onend settles the turn
      // Speech already recognised must never be thrown away by a late error.
      const heard = joinedSrFinals();
      if (heard) {
        srFinalTexts = [];
        srInterimText = "";
        deliver(heard);
        return;
      }
      const heardInterim = srInterimText.trim();
      if (heardInterim) {
        srInterimText = "";
        deliver(heardInterim);
        return;
      }
      // Permission-denied breaks Tier 2 only; Tier 3 asks for the mic itself
      // and reports its own denial if that also fails. Never dead-end here.
      fallbackToRecorder(token);
    };
    rec.onend = () => {
      if (disposed || token !== session || tier !== "sr") return;
      clearSrSilenceTimer();
      const transcript = joinedSrFinals();
      srFinalTexts = [];
      if (transcript) {
        srInterimText = "";
        deliver(transcript);
        return;
      }
      // No final segment but words were heard: they are the user's turn
      // (Chrome ended the session on its own — never discard them).
      if (srHeardSpeech && srInterimText.trim()) {
        const interim = srInterimText;
        srInterimText = "";
        deliver(interim);
        return;
      }
      srInterimText = "";
      // Ended with no result and no error (e.g. immediate stop): quiet idle.
      tier = null;
      recognition = null;
      setPhase("idle");
    };
    tier = "sr";
    try {
      rec.start();
    } catch {
      await startRecorder(token);
      return;
    }
    if (token === session && !disposed) {
      setPhase("listening");
      // Controlled endpointing: browser auto-end cuts slow speakers off, so
      // we keep continuous capture and finish the turn ourselves after
      // SR_SILENCE_MS without interim/final activity. rec.stop() then lets
      // Chrome flush the final segment before onend delivers the turn.
      srSilenceTimer = setInterval(() => {
        if (disposed || token !== session || tier !== "sr" || phase !== "listening") return;
        if (srHeardSpeech && Date.now() - srLastActivityMs >= SR_SILENCE_MS) {
          clearSrSilenceTimer();
          try {
            rec.stop();
          } catch {
            // onend/deliver still settles the turn.
          }
        }
      }, 200);
    }
  };

  const stop = async (): Promise<void> => {
    if (phase !== "listening") return;
    if (tier === "sr") {
      cancelRequested = true;
      const rec = recognition;
      recognition = null;
      // Keep tier="sr" until the final result or onend lands: a transcript
      // arriving just after a manual stop is still an SR turn (auto-send),
      // and onend clears the tier when no result ever arrives.
      setPhase("idle");
      try {
        rec?.stop();
      } catch {
        // Already ended; idle is the honest state either way.
      }
      return;
    }
    if (tier === "recorder" && take !== null && options.consentId !== null) {
      const finished = take.stop();
      take = null;
      tier = null;
      setPhase("processing");
      const token = session;
      let captured: Take;
      try {
        captured = await finished;
      } catch {
        if (!disposed && token === session) fail("failed");
        return;
      }
      if (disposed || token !== session) return;
      if (captured.bytes.length === 0) {
        fail("failed");
        return;
      }
      const outcome = await transcribeAnswer({
        consentId: options.consentId,
        languageTag: options.languageTag,
        audio: captured.bytes,
        signal: new AbortController().signal,
        caseId: options.caseId,
        fetch: options.fetchFn,
      });
      if (disposed || token !== session) return;
      if (outcome.ok && outcome.value.transcript.trim()) {
        // Real ASR (Whisper etc.) auto-sends like SR; the demo fixture's
        // canned transcript must never be sent as the patient's words. The
        // ASR confidence rides along so the chat send can abstain on low hearing.
        deliver(outcome.value.transcript, outcome.provenance.provider !== "demo-fixture", asrConfidenceOf(outcome.value));
      } else if (outcome.ok) {
        fail("failed");
      } else {
        fail(outcome.reason === "consent" ? "consent" : outcome.reason === "unavailable" ? "unavailable" : "failed");
      }
    }
  };

  const dispose = (): void => {
    disposed = true;
    session += 1;
    try {
      recognition?.stop();
    } catch {
      // Nothing to clean up.
    }
    recognition = null;
    const pending = take;
    take = null;
    tier = null;
    phase = "idle";
    void pending?.stop().catch(() => undefined);
  };

  return {
    start,
    stop,
    dispose,
    tier: () => tier,
    active: () => phase === "listening",
  };
}
