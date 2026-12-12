import { useEffect, useRef, useState } from "react";
import { bundledRegistry, type QuestionSpec } from "@sancho/core";
import { ArrowLeft, Check, Microphone, SpeakerHigh } from "@phosphor-icons/react";
import { BigChoice } from "@/ui/BigChoice";
import type { ChoiceValue } from "@/ui/BigChoice";
import { Button } from "@/ui/button";
import { playPrompt, stopPrompt } from "@/audio/player";
import { speakTextBilingual, stopSpeech } from "@/audio/tts";
import { setRecordingActive } from "@/shell/recording";
import { VoiceOrb, type VoiceOrbState } from "@/voice/VoiceOrb";
import { ReadBackClinicianReview, ReadBackMirror } from "@/voice/ReadBackMirror";
import { needsReadBackClinicianReview, shouldShowReadBackMirror } from "./readback";
import { SanchoAudio } from "@/native/SanchoAudio";
import { CATALOGS } from "@/i18n/catalogs";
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
  const phase = state.step.kind === "question" ? state.step.phase : "ready";
  const isHindi = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn";
  const takeRef = useRef<{ stop: () => Promise<Take> } | null>(null);
  const [recording, setRecording] = useState(false);
  const [remaining, setRemaining] = useState(60000);
  const [level, setLevel] = useState(0);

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
  const orbState: VoiceOrbState = recording
    ? "listening"
    : !state.micAvailable
      ? "error"
      : isQuestion && phase === "prompting"
        ? "speaking"
        : "idle";
  const choose = (value: ChoiceValue) => onEvent({ type: "choice", value });
  const currentAnswer = state.answers.find((a) => a.questionId === question.id);
  const mirrorPending = phase === "review" && shouldShowReadBackMirror(currentAnswer);
  const clinicianReviewPending = phase === "review" && needsReadBackClinicianReview(currentAnswer);
  const readBackBlocked = mirrorPending || clinicianReviewPending;
  const index = state.step.kind === "question" ? state.step.index : 0;
  const total = state.questions.length;
  const progress = Math.round(((index + 1) / Math.max(total, 1)) * 100);

  return (
    <section className="mx-auto grid w-full max-w-2xl gap-5 px-4 py-8" aria-labelledby="question-title">
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-primary">
            {isHindi ? `सवाल ${index + 1} / ${total}` : `Question ${index + 1} of ${total}`}
            {pathway ? ` · ${pickLangText(pathway.title, state.language.bcp47)}` : ""}
          </p>
          {recording ? (
            <span className="flex items-center gap-2 rounded-full border border-danger/40 bg-danger/10 px-3 py-1 text-xs font-medium text-danger">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-2 animate-ping rounded-full bg-danger/70"></span>
                <span className="relative inline-flex size-2 rounded-full bg-danger"></span>
              </span>
              {isHindi ? `रिकॉर्ड हो रहा है · ${Math.ceil(remaining / 1000)}s` : `Recording · ${Math.ceil(remaining / 1000)}s`}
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
        {promptResolved.notReviewed && !pathwayQuestion ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {labelText("notice.notReviewed", state.language, "This question is shown in another language for now.")}
          </p>
        ) : null}
        {recording ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {isHindi
              ? "आपकी आवाज़ आ रही है — पूरा होने पर “जवाब सहेजें” दबाएँ।"
              : "I can hear you — tap “Save answer” when you finish."}
          </p>
        ) : null}
        <VoiceOrb
          state={orbState}
          level={recording ? level : null}
          stillLevelHint={labelText("voice.stillLevelHint", state.language, "Mic seems quiet - tap the mic button or move closer")}
          stateLabel={isHindi ? "आवाज़" : "Voice"}
        />
        {mirrorPending && currentAnswer?.transcriptOriginal ? (
          <ReadBackMirror
            transcript={currentAnswer.transcriptOriginal}
            labels={{
              title: labelText("readback.title", state.language, "You said:"),
              confirm: labelText("readback.confirm", state.language, "Yes, that's what I said"),
              retry: labelText("readback.retry", state.language, "Didn't catch - say again"),
              unsure: labelText("choice.unsure", state.language, "Not sure"),
              checkMedicines: labelText("readback.checkMedicines", state.language, "Check medicine names"),
              mayStillMishear: labelText("readback.mayStillMishear", state.language, "I may still have misheard something, so please check carefully."),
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
          <p role="alert" className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
            {isHindi
              ? "माइक्रोफ़ोन अभी बंद है। आप नीचे दिए बटन से आगे बढ़ सकते हैं।"
              : "Microphone is not enabled. Use the buttons below to answer or continue."}
          </p>
        ) : null}

        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="press min-h-11 gap-1.5"
            disabled={readBackBlocked}
            onClick={() => {
              stopPrompt();
              onEvent({ type: "speak" });
            }}
          >
            <Microphone size={16} weight="duotone" aria-hidden="true" />
            <span>
              {recording ? labelText("intake.recording", state.language, "Recording") : labelText("intake.speak", state.language, "Speak")}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            className="press min-h-11 gap-1.5"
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
            disabled={readBackBlocked}
            onClick={() =>
              recording
                ? void finishRecording()
                : state.step.kind === "question" && state.step.phase === "review"
                  ? onEvent({ type: "continue" })
                  : onEvent({ type: "stop" })
            }
          >
            <Check size={16} weight="duotone" aria-hidden="true" />
            <span>
              {recording
                ? labelText("intake.saveAnswer", state.language, "Save answer")
                : state.step.kind === "question" && state.step.phase === "review"
                  ? labelText("intake.continue", state.language, "Continue")
                  : labelText("choice.stop", state.language, "Stop")}
            </span>
          </Button>
        </div>
      </div>

      {readBackBlocked ? null : question.answer === "yes_no" ? (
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
          <Button type="button" className="press min-h-14 w-full gap-2 text-base" onClick={() => onEvent({ type: "speak" })}>
            <Microphone size={18} weight="duotone" aria-hidden="true" />
            <span>{labelText("intake.speakAnswer", state.language, "Speak your answer")}</span>
          </Button>
          <Button type="button" variant="outline" className="press min-h-14 w-full gap-2 text-base" disabled={recording || readBackBlocked} onClick={() => onEvent({ type: "continue" })}>
            <Check size={18} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "अगला सवाल" : "Next question"}</span>
          </Button>
        </div>
      )}
    </section>
  );
}