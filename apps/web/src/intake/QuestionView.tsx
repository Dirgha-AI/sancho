import { useEffect, useRef, useState } from "react";
import { bundledRegistry, type QuestionSpec } from "@sancho/core";
import { ArrowLeft, Check, Microphone, SpeakerHigh } from "@phosphor-icons/react";
import { BigChoice } from "@/ui/BigChoice";
import type { ChoiceValue } from "@/ui/BigChoice";
import { Button } from "@/ui/button";
import { stopPrompt } from "@/audio/player";
import { stopSpeech } from "@/audio/tts";
import {
  resolveBrowserPromptAudio,
  startBrowserPromptAudio,
  type PromptAudioSession,
} from "./promptAudio";
import { setRecordingActive } from "@/shell/recording";
import { VoiceOrb } from "@/voice/VoiceOrb";
import { SanchoAudio } from "@/native/SanchoAudio";
import { CATALOGS } from "@/i18n/catalogs";
import { resolveString } from "@/i18n/resolve";
import { MAX_TAKE_MS, requestMicrophone, startTake, type Take } from "./recorder";
import type { IntakeEvent, IntakeState } from "./machine";
import { findPathwayQuestion, pickLangText, type IllnessPathway } from "./pathways";

interface QuestionViewProps {
  state: IntakeState;
  question: QuestionSpec;
  pathway?: IllnessPathway;
  onEvent: (event: IntakeEvent) => void;
  onTake: (take: Take) => Promise<void>;
}

export type RecordingStartOutcome = "started" | "mic_denied" | "failed" | "cancelled";

export type RecordingFinishOutcome =
  | { readonly ok: true; readonly questionId: string; readonly take: Take }
  | { readonly ok: false; readonly reason: "none" | "stale" | "stop_failed" };

export interface RecordingStartDeps {
  readonly isNative: () => boolean;
  readonly startNative: (sessionId: string) => Promise<unknown>;
  readonly stopNative: (sessionId: string) => Promise<Take>;
  readonly deleteNative: (sessionId: string) => Promise<void>;
  readonly requestMic: () => Promise<MediaStream | null>;
  readonly startTake: (
    stream: MediaStream,
    opts: { onLevel: (rms: number) => void; onRemaining: (ms: number) => void },
  ) => { stop(): Promise<Take> };
  readonly onLevel: (rms: number) => void;
  readonly onRemaining: (ms: number) => void;
  readonly createSessionId?: () => string;
}

/**
 * A live take belongs to exactly one question. It is released when that question
 * leaves the screen, and it can only be saved back to the question that produced
 * it. A stop that fails is reported, never thrown at an unawaited caller.
 */
export class QuestionRecording {
  private handle: { readonly questionId: string; readonly stop: () => Promise<Take> } | null = null;
  private cancelled = false;
  private capped = false;

  constructor(
    private readonly questionId: string,
    private readonly setActive: (active: boolean) => void,
  ) {}

  get active(): boolean {
    return this.handle !== null;
  }

  get capReached(): boolean {
    return this.capped;
  }

  async start(deps: RecordingStartDeps): Promise<RecordingStartOutcome> {
    if (this.handle) return "started";
    this.cancelled = false;
    if (deps.isNative()) {
      const sessionId = (deps.createSessionId ?? (() => crypto.randomUUID()))();
      try {
        await deps.startNative(sessionId);
      } catch {
        return "failed";
      }
      if (this.cancelled) {
        try {
          await deps.deleteNative(sessionId);
        } catch {
          // The session could not be confirmed; nothing further to release here.
        }
        return "cancelled";
      }
      this.handle = {
        questionId: this.questionId,
        stop: async () => {
          try {
            return await deps.stopNative(sessionId);
          } finally {
            try {
              await deps.deleteNative(sessionId);
            } catch {
              // Deleting the native session is best-effort after the take is read.
            }
          }
        },
      };
      this.setActive(true);
      return "started";
    }

    let stream: MediaStream | null;
    try {
      stream = await deps.requestMic();
    } catch {
      return "failed";
    }
    if (this.cancelled) {
      stream?.getTracks().forEach((track) => track.stop());
      return "cancelled";
    }
    if (!stream) return "mic_denied";
    try {
      const take = deps.startTake(stream, {
        onLevel: deps.onLevel,
        onRemaining: (ms) => {
          if (ms <= 0) this.capped = true;
          deps.onRemaining(ms);
        },
      });
      this.handle = { questionId: this.questionId, stop: take.stop };
    } catch {
      // MediaRecorder/AudioContext creation failed: close the microphone before reporting.
      stream.getTracks().forEach((track) => track.stop());
      return "failed";
    }
    this.setActive(true);
    return "started";
  }

  /** Stop the take, then return it only if it still belongs to the question on screen. */
  async finish(currentQuestionId: string): Promise<RecordingFinishOutcome> {
    const handle = this.handle;
    if (!handle) return { ok: false, reason: "none" };
    this.handle = null;
    this.capped = false;
    this.setActive(false);
    let take: Take;
    try {
      take = await handle.stop();
    } catch {
      return { ok: false, reason: "stop_failed" };
    }
    if (handle.questionId !== currentQuestionId || currentQuestionId !== this.questionId) {
      return { ok: false, reason: "stale" };
    }
    return { ok: true, questionId: handle.questionId, take };
  }

  /** Stop and drop the take without attributing it to any answer. */
  async discard(): Promise<void> {
    this.cancelled = true;
    const handle = this.handle;
    this.handle = null;
    this.capped = false;
    this.setActive(false);
    if (!handle) return;
    try {
      await handle.stop();
    } catch {
      // Discarding is already the failure path; there is no answer to report.
    }
  }
}

export function takeStatusLabel(args: {
  readonly recording: boolean;
  readonly capReached: boolean;
  readonly remainingMs: number;
  readonly isHindi: boolean;
}): string | null {
  if (args.recording) {
    const seconds = Math.ceil(Math.max(0, args.remainingMs) / 1000);
    return args.isHindi ? `रिकॉर्ड हो रहा है · ${seconds}s` : `Recording · ${seconds}s`;
  }
  if (args.capReached) {
    return args.isHindi ? "समय सीमा पूरी · “जवाब सहेजें” दबाएँ" : "Time limit reached · tap “Save answer”";
  }
  return null;
}

export type RecorderErrorKind = "start" | "stop";

export function recorderErrorCopy(kind: RecorderErrorKind, isHindi: boolean): string {
  if (kind === "start") {
    return isHindi
      ? "रिकॉर्डिंग शुरू नहीं हो सकी। नीचे दिए बटन से जवाब दें।"
      : "Recording could not start. Answer with the buttons below.";
  }
  return isHindi
    ? "जवाब सहेजा नहीं जा सका। फिर से रिकॉर्ड करने के लिए “बोलें” दबाएँ।"
    : "The answer could not be saved. Tap Speak to record it again.";
}

function labelText(key: string, language: IntakeState["language"], fallback: string): string {
  const resolved = resolveString(key, language, bundledRegistry, CATALOGS, () => undefined);
  return resolved.text !== "" ? resolved.text : fallback;
}

export function QuestionView({ state, question, pathway, onEvent, onTake }: QuestionViewProps): React.JSX.Element {
  const isQuestion = state.step.kind === "question";
  const phase = state.step.kind === "question" ? state.step.phase : "ready";
  const isHindi = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn";
  const index = state.step.kind === "question" ? state.step.index : 0;
  const questionId = question.id;
  const questionIdRef = useRef(questionId);
  questionIdRef.current = questionId;
  const recordingRef = useRef<QuestionRecording | null>(null);
  const capTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [recording, setRecording] = useState(false);
  const [capReached, setCapReached] = useState(false);
  const [remaining, setRemaining] = useState(MAX_TAKE_MS);
  const [level, setLevel] = useState(0);
  const [recorderError, setRecorderError] = useState<RecorderErrorKind | null>(null);
  const [promptNotice, setPromptNotice] = useState<string | null>(null);

  const pathwayQuestion = pathway ? findPathwayQuestion(pathway, question.id) : undefined;
  const promptResolved = resolveString(question.promptKey, state.language, bundledRegistry, CATALOGS, () => undefined);
  const promptText = pathwayQuestion
    ? pickLangText(pathwayQuestion.prompt, state.language.bcp47)
    : promptResolved.text !== ""
      ? promptResolved.text
      : question.promptKey.replace(/^q[._]/, "").replace(/^q_/, "").replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
  const hintText = pathwayQuestion?.hint ? pickLangText(pathwayQuestion.hint, state.language.bcp47) : "";

  useEffect(() => {
    if (!isQuestion || phase !== "prompting") return;
    let alive = true;
    let session: PromptAudioSession | null = null;
    const decision = resolveBrowserPromptAudio({
      questionId: question.id,
      languageTag: state.language.bcp47,
      text: promptText,
    });
    if (decision.kind === "unavailable") {
      setPromptNotice(decision.notice.message);
      onEvent({ type: "promptUnavailable" });
    } else {
      setPromptNotice(null);
      session = startBrowserPromptAudio(decision, {
        onEnd: () => {
          if (alive) onEvent({ type: "promptEnded" });
        },
        onUnavailable: (notice) => {
          if (!alive) return;
          setPromptNotice(notice.message);
          onEvent({ type: "promptUnavailable" });
        },
        onFailed: (notice) => {
          if (!alive) return;
          setPromptNotice(notice.message);
          onEvent({ type: "promptUnavailable" });
        },
      });
    }
    return () => {
      alive = false;
      session?.stop();
      stopPrompt();
      stopSpeech();
    };
  }, [question.id, state.language.bcp47, promptText, isQuestion, phase, onEvent]);

  useEffect(() => {
    if (!isQuestion || phase !== "recording") return;
    if (!state.consent.microphone || !state.micAvailable) {
      onEvent({ type: "micUnavailable" });
      return;
    }
    const recorder = new QuestionRecording(questionId, setRecordingActive);
    recordingRef.current = recorder;
    let disposed = false;
    const clearCapTimer = () => {
      if (capTimerRef.current) clearTimeout(capTimerRef.current);
      capTimerRef.current = null;
    };
    const markCapReached = () => {
      if (recordingRef.current !== recorder) return;
      setRecording(false);
      setCapReached(true);
      setRecordingActive(false);
    };
    void recorder
      .start({
        isNative: () => SanchoAudio.isNative(),
        startNative: (sessionId) => SanchoAudio.startRecording(sessionId),
        stopNative: async (sessionId) => SanchoAudio.collectRecording(await SanchoAudio.stopRecording(sessionId)),
        deleteNative: (sessionId) => SanchoAudio.deleteSession(sessionId),
        requestMic: () => requestMicrophone((constraints) => navigator.mediaDevices.getUserMedia(constraints)),
        startTake: (stream, opts) => startTake(stream, opts),
        onLevel: setLevel,
        onRemaining: (ms) => {
          setRemaining(ms);
          // The recorder closed the microphone at the limit. Say so, and keep the
          // take available for Save instead of leaving the pill claiming Recording.
          if (recorder.capReached) markCapReached();
        },
      })
      .then((outcome) => {
        if (disposed) {
          void recorder.discard();
          return;
        }
        if (outcome === "started") {
          setRecorderError(null);
          setRecording(true);
          // The recorder's own timer and its last 100 ms remaining tick can land in
          // either order; this guarantees the UI stops saying Recording at the cap.
          clearCapTimer();
          capTimerRef.current = setTimeout(markCapReached, MAX_TAKE_MS + 250);
          return;
        }
        if (outcome === "mic_denied") {
          onEvent({ type: "micUnavailable" });
          return;
        }
        if (outcome === "failed") {
          setRecorderError("start");
          onEvent({ type: "recordingFailed" });
        }
      })
      .catch(() => {
        if (disposed) return;
        setRecorderError("start");
        onEvent({ type: "recordingFailed" });
      });
    return () => {
      disposed = true;
      clearCapTimer();
      if (recordingRef.current === recorder) recordingRef.current = null;
      setRecording(false);
      setCapReached(false);
      void recorder.discard();
    };
  }, [isQuestion, phase, questionId, state.consent.microphone, state.micAvailable, onEvent]);

  const clearCapTimer = () => {
    if (capTimerRef.current) clearTimeout(capTimerRef.current);
    capTimerRef.current = null;
  };

  // Every question starts with a clean recording surface, even though the component
  // instance is reused across questions.
  useEffect(() => {
    clearCapTimer();
    setRecording(false);
    setCapReached(false);
    setRemaining(MAX_TAKE_MS);
    setLevel(0);
    setRecorderError(null);
    setPromptNotice(null);
  }, [questionId, index]);

  const finishRecording = async (): Promise<void> => {
    const recorder = recordingRef.current;
    if (!recorder) return;
    recordingRef.current = null;
    clearCapTimer();
    try {
      const outcome = await recorder.finish(questionIdRef.current);
      setRecording(false);
      setCapReached(false);
      setRemaining(MAX_TAKE_MS);
      if (!outcome.ok) {
        if (outcome.reason === "stop_failed") {
          setRecorderError("stop");
          onEvent({ type: "recordingFailed" });
        }
        return;
      }
      // Second guard in the submit path: never hand a stale take to the parent.
      if (questionIdRef.current !== outcome.questionId) {
        onEvent({ type: "recordingFailed" });
        return;
      }
      setRecorderError(null);
      await onTake(outcome.take);
    } catch {
      setRecorderError("stop");
      onEvent({ type: "recordingFailed" });
    }
  };
  const choose = (value: ChoiceValue) => onEvent({ type: "choice", value });
  const total = state.questions.length;
  const progress = Math.round(((index + 1) / Math.max(total, 1)) * 100);
  const inReview = state.step.kind === "question" && state.step.phase === "review";
  const canSave = recording || capReached;
  const statusLabel = takeStatusLabel({ recording, capReached, remainingMs: remaining, isHindi });
  const micNotice =
    question.answer === "yes_no"
      ? isHindi
        ? "माइक्रोफ़ोन उपलब्ध नहीं है। नीचे दिए विकल्पों से जवाब दें।"
        : "Microphone is unavailable. Answer with the choices below."
      : isHindi
        ? "माइक्रोफ़ोन उपलब्ध नहीं है। नीचे “अगला सवाल” दबाकर आगे बढ़ें।"
        : "Microphone is unavailable. Tap “Next question” below to continue.";
  const showSpeak = state.micAvailable && !recording && !capReached;

  return (
    <section className="mx-auto grid w-full max-w-2xl gap-5 px-4 py-8" aria-labelledby="question-title">
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-primary">
            {isHindi ? `सवाल ${index + 1} / ${total}` : `Question ${index + 1} of ${total}`}
            {pathway ? ` · ${pickLangText(pathway.title, state.language.bcp47)}` : ""}
          </p>
          {statusLabel ? (
            <span className="flex items-center gap-2 rounded-full border border-danger/40 bg-danger/10 px-3 py-1 text-xs font-medium text-danger">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-2 animate-ping rounded-full bg-danger/70 motion-reduce:animate-none"></span>
                <span className="relative inline-flex size-2 rounded-full bg-danger"></span>
              </span>
              {statusLabel}
            </span>
          ) : null}
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
          <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-6 shadow-soft sm:p-8">
        <h1
          id="question-title"
          lang={state.language.bcp47}
          dir={state.language.dir}
          className="text-balance font-display text-2xl font-semibold leading-snug sm:text-3xl"
        >
          {promptText}
        </h1>
        {hintText ? <p className="mt-2 text-sm text-muted-foreground">{hintText}</p> : null}
        {promptNotice ? (
          <p role="status" aria-live="polite" className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
            {promptNotice}
          </p>
        ) : null}
        {promptResolved.notReviewed && !pathwayQuestion ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {labelText("notice.notReviewed", state.language, "Shown in reviewed fallback language")}
          </p>
        ) : null}
        {recording ? (
          <div className="mt-4">
            <VoiceOrb
              state="listening"
              level={level}
              size="sm"
              label={
                isHindi
                  ? `आवाज़ स्तर ${Math.round(level * 100)}% · पूरा होने पर “जवाब सहेजें” दबाएँ।`
                  : `Level ${Math.round(level * 100)}% · tap “Save answer” when done.`
              }
            />
          </div>
        ) : null}
        {!state.micAvailable ? (
          <p role="alert" className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
            {micNotice}
          </p>
        ) : null}
        {recorderError ? (
          <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
            {recorderErrorCopy(recorderError, isHindi)}
          </p>
        ) : null}

        <div className="mt-5 flex flex-wrap gap-2">
          {showSpeak ? (
            <Button
              type="button"
              variant="outline"
              className="press min-h-11 gap-1.5"
              onClick={() => {
                stopPrompt();
                onEvent({ type: "speak" });
              }}
            >
              <Microphone size={16} weight="duotone" aria-hidden="true" />
              <span>{labelText("intake.speak", state.language, "Speak")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="press min-h-11 gap-1.5"
            onClick={() => {
              stopPrompt();
              stopSpeech();
              const decision = resolveBrowserPromptAudio({
                questionId: question.id,
                languageTag: state.language.bcp47,
                text: promptText,
              });
              if (decision.kind === "unavailable") {
                setPromptNotice(decision.notice.message);
                return;
              }
              setPromptNotice(null);
              startBrowserPromptAudio(decision, {
                onFailed: (notice) => setPromptNotice(notice.message),
                onUnavailable: (notice) => setPromptNotice(notice.message),
              });
            }}
          >
            <SpeakerHigh size={16} weight="duotone" aria-hidden="true" />
            <span>{labelText("intake.replay", state.language, "Replay")}</span>
          </Button>
          <Button type="button" variant="outline" className="press min-h-11 gap-1.5" onClick={() => onEvent({ type: "back" })}>
            <ArrowLeft size={16} weight="duotone" aria-hidden="true" />
            <span>{labelText("intake.back", state.language, "Back")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            className="press min-h-11 gap-1.5"
            onClick={() => {
              if (canSave) void finishRecording();
              else if (inReview) onEvent({ type: "continue" });
              else onEvent({ type: "stop" });
            }}
          >
            <Check size={16} weight="duotone" aria-hidden="true" />
            <span>
              {canSave
                ? labelText("intake.saveAnswer", state.language, "Save answer")
                : inReview
                  ? labelText("intake.continue", state.language, "Continue")
                  : labelText("choice.stop", state.language, "Stop")}
            </span>
          </Button>
        </div>
      </div>

      {question.answer === "yes_no" ? (
        <BigChoice
          labels={{
            yes: labelText("choice.yes", state.language, "Yes"),
            no: labelText("choice.no", state.language, "No"),
            unsure: labelText("choice.unsure", state.language, "Not sure"),
            repeat: labelText("choice.repeat", state.language, "Repeat"),
            stop: labelText("choice.stop", state.language, "Stop"),
          }}
          onChoose={choose}
        />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {showSpeak ? (
            <Button type="button" className="press min-h-14 w-full gap-2 text-base" onClick={() => onEvent({ type: "speak" })}>
              <Microphone size={18} weight="duotone" aria-hidden="true" />
              <span>{labelText("intake.speakAnswer", state.language, "Speak your answer")}</span>
            </Button>
          ) : null}
          {!recording && !capReached ? (
            <Button type="button" variant="outline" className="press min-h-14 w-full gap-2 text-base" onClick={() => onEvent({ type: "continue" })}>
              <Check size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "अगला सवाल" : "Next question"}</span>
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}
