import { useEffect, useRef, useState } from "react";
import { bundledRegistry, type QuestionSpec } from "@sancho/core";
import { ArrowLeft, Check, Microphone, SpeakerHigh } from "@phosphor-icons/react";
import { PhoneCall } from "@/ui/glyph";
import { BigChoice } from "@/ui/BigChoice";
import type { ChoiceValue } from "@/ui/BigChoice";
import { Button } from "@/ui/button";
import { playPrompt, stopPrompt } from "@/audio/player";
import { speakTextBilingual, stopSpeech } from "@/audio/tts";
import { setRecordingActive } from "@/shell/recording";
import { VoiceOrb, type VoiceOrbState } from "@/voice/VoiceOrb";
import { HoldToTalk } from "@/voice/HoldToTalk";
import { ReadBackClinicianReview, ReadBackMirror } from "@/voice/ReadBackMirror";
import { VoiceRepairNotice } from "@/voice/ReadBackSpeech";
import { createWebSpeechTtsAdapter } from "@/voice/ttsAdapter";
import {
  IDLE_HOLD_TO_TALK,
  evaluateTranscriptResult,
  reduceHoldToTalk,
  repairPromptKey,
  type HoldToTalkEvent,
  type HoldToTalkState,
} from "@/voice/voiceUx";
import { needsReadBackClinicianReview, shouldShowReadBackMirror } from "./readback";
import { SanchoAudio } from "@/native/SanchoAudio";
import { CATALOGS } from "@/i18n/catalogs";
import { useCatalogReady } from "@/i18n/useCatalog";
import { resolveString } from "@/i18n/resolve";
import { requestMicrophone, startTake, type Take } from "./recorder";
import { promptAudioUrl } from "./promptManifest";
import type { IntakeEvent, IntakeState } from "./machine";
import { findPathwayQuestion, pickLangText, type IllnessPathway } from "./pathways";

interface QuestionViewProps {
  state: IntakeState;
  question: QuestionSpec;
  pathway?: IllnessPathway;
  onEvent: (event: IntakeEvent) => void;
  onTake: (take: Take) => Promise<void>;
}

function labelText(key: string, language: IntakeState["language"], fallback: string): string {
  const resolved = resolveString(key, language, bundledRegistry, CATALOGS, () => undefined);
  return resolved.text !== "" ? resolved.text : fallback;
}

export function QuestionView({ state, question, pathway, onEvent, onTake }: QuestionViewProps): React.JSX.Element {
  const isQuestion = state.step.kind === "question";
  // The question can arrive before its locale catalog chunk (the language was
  // just picked); re-render once it lands instead of leaving English fallback.
  useCatalogReady(state.language.bcp47);
  const phase = state.step.kind === "question" ? state.step.phase : "ready";
  const isHindi = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn";
  const takeRef = useRef<{ stop: () => Promise<Take> } | null>(null);
  const [recording, setRecording] = useState(false);
  const [remaining, setRemaining] = useState(60000);
  const [level, setLevel] = useState(0);
  const [holdState, setHoldState] = useState<HoldToTalkState>(IDLE_HOLD_TO_TALK);
  const [speechAdapter] = useState(() => createWebSpeechTtsAdapter());
  const reducedMotion =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  useEffect(() => () => speechAdapter.stop(), [speechAdapter]);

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
    const promptUrl = promptAudioUrl(state.language.bcp47, question.id);
    void (promptUrl === null ? Promise.resolve("error" as const) : playPrompt(promptUrl)).then((result) => {
      if (!alive) return;
      if (result === "ended") {
        onEvent({ type: "promptEnded" });
      } else if (result === "error") {
        void speakTextBilingual({
          text: promptText,
          languageTag: state.language.bcp47,
          onEnd: () => {
            if (alive) onEvent({ type: "promptEnded" });
          },
        });
      }
    });
    return () => {
      alive = false;
      stopPrompt();
      stopSpeech();
    };
  }, [question.id, state.language.bcp47, promptText, isQuestion, phase, onEvent]);

  useEffect(() => {
    if (!isQuestion || phase !== "recording" || recording) return;
    let cancelled = false;
    void (async () => {
      if (!state.consent.microphone || !state.micAvailable) {
        onEvent({ type: "micUnavailable" });
        return;
      }
      if (SanchoAudio.isNative()) {
        const sessionId = crypto.randomUUID();
        try {
          await SanchoAudio.startRecording(sessionId);
          if (cancelled) {
            await SanchoAudio.deleteSession(sessionId);
            return;
          }
          takeRef.current = {
            stop: async () => {
              try {
                return await SanchoAudio.collectRecording(await SanchoAudio.stopRecording(sessionId));
              } finally {
                await SanchoAudio.deleteSession(sessionId);
              }
            },
          };
          setRecordingActive(true);
          setRecording(true);
        } catch {
          if (!cancelled) onEvent({ type: "micUnavailable" });
        }
        return;
      }
      const stream = await requestMicrophone((constraints) => navigator.mediaDevices.getUserMedia(constraints));
      if (cancelled) {
        stream?.getTracks().forEach((track) => track.stop());
        return;
      }
      if (!stream) {
        onEvent({ type: "micUnavailable" });
        return;
      }
      takeRef.current = startTake(stream, { onLevel: setLevel, onRemaining: setRemaining });
      setRecordingActive(true);
      setRecording(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [isQuestion, phase, recording, state.consent.microphone, state.micAvailable, onEvent]);

  const finishRecording = async () => {
    const take = await takeRef.current?.stop();
    takeRef.current = null;
    setRecordingActive(false);
    setRecording(false);
    setLevel(0);
    if (take) await onTake(take);
  };
  const currentAnswerForOrb = state.answers.find((a) => a.questionId === question.id);
  const orbState: VoiceOrbState = recording
    ? "listening"
    : !state.micAvailable
      ? "error"
      : isQuestion && phase === "prompting"
        ? "speaking"
        : isQuestion &&
            (phase === "recording" || (phase === "review" && currentAnswerForOrb?.transcriptStatus === "waiting"))
          ? "processing"
          : "idle";
  const orbLabel =
    orbState === "listening"
      ? isHindi
        ? "सुन रहे हैं…"
        : "Listening…"
      : orbState === "speaking"
        ? isHindi
          ? "सवाल बोला जा रहा है"
          : "Speaking the question…"
        : orbState === "processing"
          ? isHindi
            ? "सोच रहे हैं…"
            : "Thinking…"
          : orbState === "error"
            ? isHindi
              ? "माइक बंद है"
              : "Microphone off"
            : isHindi
              ? "बोलने के लिए तैयार"
              : "Ready to speak";
  const choose = (value: ChoiceValue) => onEvent({ type: "choice", value });
  const currentAnswer = state.answers.find((a) => a.questionId === question.id);
  const transcriptEvaluation =
    phase === "review" && currentAnswer?.inputMode === "voice" && currentAnswer.transcriptStatus !== "waiting"
      ? evaluateTranscriptResult({ text: currentAnswer.transcriptOriginal ?? "", confidence: currentAnswer.asrConfidence ?? null })
      : null;
  const repairPending = transcriptEvaluation?.kind === "repair" ? transcriptEvaluation : null;
  const mirrorPending = phase === "review" && repairPending === null && shouldShowReadBackMirror(currentAnswer);
  const clinicianReviewPending = phase === "review" && needsReadBackClinicianReview(currentAnswer);
  const readBackBlocked = mirrorPending || clinicianReviewPending;
  const handleHoldEvent = (event: HoldToTalkEvent): void => {
    if (readBackBlocked) return;
    const result = reduceHoldToTalk(holdState, event);
    setHoldState(result.state);
    if (result.effect === "start") {
      stopPrompt();
      onEvent({ type: "speak" });
    } else if (result.effect === "stop") {
      if (recording) void finishRecording();
    }
  };
  const index = state.step.kind === "question" ? state.step.index : 0;
  const total = state.questions.length;
  const progress = Math.round(((index + 1) / Math.max(total, 1)) * 100);

  return (
    <section className="mx-auto flex min-h-[100dvh] w-full max-w-2xl flex-col gap-5 px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))]" aria-labelledby="question-title">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-mono text-sm font-semibold uppercase tracking-[0.16em] text-primary">
            {isHindi ? `सवाल ${index + 1} / ${total} · ${total - index - 1} बाकी` : `Question ${index + 1} of ${total} · ${total - index - 1} to go`}
            {pathway ? ` · ${pickLangText(pathway.title, state.language.bcp47)}` : ""}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {recording ? (
              <span className="flex min-h-11 items-center gap-2 rounded-full border border-danger/40 bg-danger/10 px-4 py-2 text-sm font-semibold text-danger">
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-2 animate-ping rounded-full bg-danger/70"></span>
                  <span className="relative inline-flex size-2 rounded-full bg-danger"></span>
                </span>
                {isHindi ? `रिकॉर्ड हो रहा है · ${Math.ceil(remaining / 1000)}s` : `Recording · ${Math.ceil(remaining / 1000)}s`}
              </span>
            ) : null}
            <a
              href="tel:112"
              className="inline-flex min-h-14 items-center gap-2 rounded-xl border-2 border-danger bg-danger/10 px-4 font-semibold text-danger focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-danger/50"
            >
              <PhoneCall size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "आपातकाल · 112" : "Emergency · 112"}</span>
            </a>
          </div>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={isHindi ? "प्रगति" : "Progress"}>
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
        {hintText ? <p className="mt-3 text-base leading-relaxed text-muted-foreground">{hintText}</p> : null}
        {promptResolved.notReviewed && !pathwayQuestion ? (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {labelText("notice.notReviewed", state.language, "This question is shown in another language for now.")}
          </p>
        ) : null}
        {recording ? (
          <p role="status" className="mt-3 text-base leading-relaxed text-muted-foreground">
            {isHindi
              ? "आपकी आवाज़ आ रही है — पूरा होने पर “जवाब सहेजें” दबाएँ।"
              : "I can hear you — tap “Save answer” when you finish."}
          </p>
        ) : null}
        <VoiceOrb
          state={orbState}
          level={recording ? level : null}
          stillLevelHint={labelText("voice.stillLevelHint", state.language, "Mic seems quiet - tap the mic button or move closer")}
          stateLabel={orbLabel}
          visibleLabel={orbLabel}
        />
        <HoldToTalk
          listening={recording || holdState.phase === "toggled"}
          phase={holdState.phase}
          label={labelText("voice.holdToTalk", state.language, "Hold to talk, or tap to start and stop")}
          hint={labelText("voice.holdHint", state.language, "Press and hold to talk. A quick tap starts or stops.")}
          disabled={readBackBlocked}
          reducedMotion={reducedMotion}
          onPointerDown={() => handleHoldEvent({ type: "pointerDown", atMs: Date.now() })}
          onPointerUp={() => handleHoldEvent({ type: "pointerUp", atMs: Date.now() })}
          onPointerCancel={() => handleHoldEvent({ type: "cancel" })}
          onKeyDown={(key) => handleHoldEvent({ type: "keyDown", atMs: Date.now(), key })}
          onKeyUp={(key) => handleHoldEvent({ type: "keyUp", atMs: Date.now(), key })}
        />
        {repairPending ? (
          <VoiceRepairNotice
            reason={repairPending.reason}
            message={labelText(repairPromptKey(repairPending.reason), state.language, "I didn't catch that. Please say it again.")}
            languageTag={state.language.bcp47}
            reducedMotion={reducedMotion}
          />
        ) : null}
        {mirrorPending && currentAnswer?.transcriptOriginal ? (
          <ReadBackMirror
            transcript={currentAnswer.transcriptOriginal}
            languageTag={state.language.bcp47}
            reducedMotion={reducedMotion}
            labels={{
              title: labelText("readback.title", state.language, "You said:"),
              confirm: labelText("readback.confirm", state.language, "Yes, that's what I said"),
              retry: labelText("readback.retry", state.language, "Didn't catch - say again"),
              unsure: labelText("choice.unsure", state.language, "Not sure"),
              checkMedicines: labelText("readback.checkMedicines", state.language, "Check medicine names"),
              mayStillMishear: labelText("readback.mayStillMishear", state.language, "I may still have misheard something, so please check carefully."),
            }}
            speech={{
              adapter: speechAdapter,
              languageTag: state.language.bcp47,
              reducedMotion,
              labels: {
                play: labelText("voice.readBackPlay", state.language, "Play my answer back"),
                playing: labelText("voice.readBackPlaying", state.language, "Playing your answer…"),
                stop: labelText("voice.stopSpeaking", state.language, "Stop speaking"),
                unavailable: labelText("voice.readBackUnavailable", state.language, "Read-back audio is not available on this device. Your words are shown above."),
                stopped: labelText("voice.readBackStopped", state.language, "Read-back stopped."),
              },
            }}
            teachBack={{
              prompt: labelText("voice.teachBackPrompt", state.language, "In your own words, what did you understand?"),
              hint: labelText("voice.teachBackHint", state.language, "Tell us back what you heard so we can check it."),
            }}
            onChoice={(choice) => onEvent({ type: "readBack", questionId: question.id, choice })}
          />
        ) : null}
        {clinicianReviewPending ? (
          <ReadBackClinicianReview
            reason={currentAnswer?.readBackReason ?? "didnt_catch_after_retries"}
            labels={{
              title: labelText("readback.clinicianReviewTitle", state.language, "Saved for your care team"),
              reasonNotSure: labelText("readback.reasonNotSure", state.language, "You said you were not sure about this, so your clinician will check it."),
              reasonDidntCatch: labelText("readback.reasonDidntCatch", state.language, "We could not confirm what you said after trying twice, so your clinician will check it."),
              continueLabel: labelText("intake.continue", state.language, "Continue"),
            }}
            onContinue={() => onEvent({ type: "continue" })}
          />
        ) : null}
        {!state.micAvailable ? (
          <div role="alert" className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-base leading-relaxed text-warning">
            <p>
              {isHindi
                ? "माइक्रोफ़ोन अभी बंद है। आप नीचे दिए बटन से आगे बढ़ सकते हैं।"
                : "Microphone is not enabled. Use the buttons below to answer or continue."}
            </p>
            <Button
              type="button"
              variant="outline"
              className="press mt-3 min-h-14 w-full gap-2 text-base"
              disabled={readBackBlocked}
              onClick={() => onEvent({ type: "continue" })}
            >
              <Check size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "बटन से जारी रखें" : "Continue with buttons"}</span>
            </Button>
          </div>
        ) : null}

      </div>

      {!readBackBlocked && question.answer === "yes_no" ? (
        <BigChoice
          labels={{
            yes: labelText("choice.yes", state.language, "Yes"),
            no: labelText("choice.no", state.language, "No"),
            unsure: labelText("choice.unsure", state.language, "Not sure"),
            repeat: labelText("choice.repeat", state.language, "Repeat"),
            stop: labelText("choice.stop", state.language, "Stop"),
          }}
          onChoose={choose}
          prominentYesNo={question.group === "red_flag"}
        />
      ) : null}

      <div className="sticky bottom-0 z-10 -mx-4 mt-auto border-t border-border/20 bg-canvas/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm">
        <div className="grid gap-3">
          <Button
            type="button"
            className="press min-h-16 w-full gap-2 text-lg"
            disabled={readBackBlocked}
            onClick={() => {
              if (recording) {
                void finishRecording();
                return;
              }
              if (state.step.kind === "question" && state.step.phase === "review") {
                onEvent({ type: "continue" });
                return;
              }
              stopPrompt();
              onEvent({ type: "speak" });
            }}
          >
            {recording ? <Check size={20} weight="duotone" aria-hidden="true" /> : <Microphone size={20} weight="duotone" aria-hidden="true" />}
            <span>
              {recording
                ? labelText("intake.saveAnswer", state.language, "Save answer")
                : state.step.kind === "question" && state.step.phase === "review"
                  ? question.answer === "open"
                    ? isHindi
                      ? "अगला सवाल"
                      : "Next question"
                    : labelText("intake.continue", state.language, "Continue")
                  : question.answer === "open"
                    ? labelText("intake.speakAnswer", state.language, "Speak your answer")
                    : labelText("intake.speak", state.language, "Speak")}
            </span>
          </Button>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="outline"
              className="press min-h-14 min-w-28 flex-1 gap-2 text-base"
              onClick={() => {
                stopPrompt();
                stopSpeech();
                const replayUrl = promptAudioUrl(state.language.bcp47, question.id);
                void (replayUrl === null ? Promise.resolve("error" as const) : playPrompt(replayUrl)).then((result) => {
                  if (result === "error") {
                    void speakTextBilingual({ text: promptText, languageTag: state.language.bcp47 });
                  }
                });
              }}
            >
              <SpeakerHigh size={18} weight="duotone" aria-hidden="true" />
              <span>{labelText("intake.replay", state.language, "Replay")}</span>
            </Button>
            {question.answer === "open" && !recording && !(state.step.kind === "question" && state.step.phase === "review") ? (
              <Button type="button" variant="outline" className="press min-h-14 min-w-28 flex-1 gap-2 text-base" disabled={readBackBlocked} onClick={() => onEvent({ type: "continue" })}>
                <Check size={18} weight="duotone" aria-hidden="true" />
                <span>{isHindi ? "अगला सवाल" : "Next question"}</span>
              </Button>
            ) : null}
            <Button type="button" variant="outline" className="press min-h-14 min-w-28 flex-1 gap-2 text-base" onClick={() => onEvent({ type: "back" })}>
              <ArrowLeft size={18} weight="duotone" aria-hidden="true" />
              <span>{labelText("intake.back", state.language, "Back")}</span>
            </Button>
            {!recording && !(state.step.kind === "question" && state.step.phase === "review") ? (
              <Button type="button" variant="outline" className="press min-h-14 min-w-28 flex-1 gap-2 text-base" disabled={readBackBlocked} onClick={() => onEvent({ type: "stop" })}>
                <Check size={18} weight="duotone" aria-hidden="true" />
                <span>{labelText("choice.stop", state.language, "Stop")}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}