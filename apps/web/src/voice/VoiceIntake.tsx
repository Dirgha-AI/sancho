import { Room, RoomEvent, Track, type RemoteTrack, type RemoteTrackPublication } from "livekit-client";
import { createCaseId, bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { makeConsent, type ConsentKind } from "@/consent/consent";
import { openLocalStore, type LocalStore } from "@/store/local";
import { buildCaseRecord } from "@/intake/caseBuilder";
import { setAppLanguage } from "@/i18n/useStrings";
import type { IntakeAnswer, IntakeState } from "@/intake/machine";
import { routePath } from "@/ui/routes";
import { VoiceOrb, type VoiceOrbState } from "./VoiceOrb";
import { AcousticWave } from "./AcousticWave";
import {
  aggregateSpanConfidence,
  decideVoiceCommand,
  voiceEmergencyGuard,
  voiceGuardConsent,
  voiceGuardRecord,
} from "./guardVoice";

type Phase = "idle" | "connecting" | "live" | "escalated" | "done" | "unavailable";

interface SessionHandle {
  readonly url: string;
  readonly token: string;
  readonly room: string;
  readonly model: "gemini-live" | "local-scripted";
}

interface SpanEvent {
  readonly questionId: string;
  readonly text: string;
  readonly answer: string;
  readonly startMs: number;
  readonly endMs: number;
  /** ASR confidence in [0,1] when the agent provides it; absent today, so the guard abstains (null). */
  readonly confidence?: number | null;
}

interface TranscriptEvent {
  readonly type: "question" | "partial" | "transcript" | "escalation" | "complete";
  readonly questionId?: string;
  readonly text?: string;
  readonly answer?: string;
  readonly escalated?: boolean;
  readonly recordingId?: string | null;
  readonly recordingStartedAt?: string | null;
  readonly spans?: readonly SpanEvent[];
  readonly dialTarget?: string;
  readonly confidence?: number | null;
}

export interface VoiceIntakeProps {
  readonly text: (key: string) => string;
  readonly languageTag: string;
  readonly onNavigate: (path: string) => void;
}

const LANGUAGE_TAGS: ReadonlySet<string> = new Set(["hi", "hi-Latn", "en"]);

function voiceLanguage(languageTag: string): string {
  return LANGUAGE_TAGS.has(languageTag) ? languageTag : "hi-Latn";
}

/**
 * The live voice path. It refuses to open a microphone or ask for a room token until the device consent records
 * already say both microphone and cloud processing are granted; it then hands the finished transcript to the existing
 * intake screen rather than showing a parallel one.
 */
export function VoiceIntake({ text, languageTag, onNavigate }: VoiceIntakeProps): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>("unavailable");
  const [question, setQuestion] = useState<string | null>(null);
  const [partial, setPartial] = useState<string>("");
  const [notice, setNotice] = useState<string | null>(null);
  const [model, setModel] = useState<"gemini-live" | "local-scripted" | null>(null);
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const spansRef = useRef<SpanEvent[]>([]);
  const recordingRef = useRef<{ id: string | null; startedAt: string | null }>({ id: null, startedAt: null });
  const languageRef = useRef<LanguageEntry>(lookupLanguage(bundledRegistry, voiceLanguage(languageTag)));
  const storeRef = useRef<LocalStore | null>(null);
  const caseIdRef = useRef<string>(createCaseId());

  useEffect(() => {
    languageRef.current = lookupLanguage(bundledRegistry, voiceLanguage(languageTag));
    void setAppLanguage(languageRef.current.bcp47);
  }, [languageTag]);

  const finish = useCallback(
    async (escalated: boolean) => {
      const store = storeRef.current;
      const language = languageRef.current;
      const spans = spansRef.current;
      if (store === null) {
        onNavigate(escalated ? routePath("emergency") : routePath("intake"));
        return;
      }
      // Consent is re-read from stored records at finish (never the values captured at start, never
      // hardcoded): a revocation during the visit must refuse the submit below.
      const records = await store.listConsents();
      const latestGranted = (kind: ConsentKind) => records.filter((record) => record.kind === kind).at(-1)?.granted === true;
      const consent = voiceGuardConsent({
        microphone: latestGranted("microphone"),
        camera: latestGranted("camera"),
        cloud: latestGranted("cloud_processing"),
      });
      const asrConfidence = aggregateSpanConfidence(spans.map((span) => span.confidence));
      const answers: IntakeAnswer[] = spans.map((span) => ({
        questionId: span.questionId,
        value: span.answer === "yes" || span.answer === "no" || span.answer === "unsure" ? span.answer : "missing",
        inputMode: "voice",
        transcriptStatus: "done",
        transcriptOriginal: span.text,
      }));
      const savedConsent = { microphone: consent.mic, camera: consent.camera, cloud: consent.cloud };
      // Red-flag arbitration first: an agent escalation has already routed here. The guard only records
      // the emergency-route allow; answers are kept as evidence under a triggered state, never as screened.
      if (escalated) {
        const guard = voiceEmergencyGuard({ consent, languageTag: language.bcp47, asrConfidence });
        const state: IntakeState = {
          caseId: caseIdRef.current,
          language,
          questions: [],
          step: { kind: "emergency" },
          answers,
          redFlag: { state: "triggered", evidence: [] },
          triggered: true,
          micAvailable: true,
          consent: savedConsent,
          queueState: "queued",
          guard: { command: "submit", decision: guard.decision, reasons: guard.reasons, draft: false },
        };
        await store.saveActiveIntake(state);
        onNavigate(routePath("emergency"));
        return;
      }
      const outcome = decideVoiceCommand({
        command: "submit",
        consent,
        redFlagState: "unclear",
        languageTag: language.bcp47,
        asrConfidence,
      });
      if (outcome.kind === "blocked") {
        // Refused: never saved as screened, never navigated onward. Stay put with a plain-language reason.
        setNotice(text(outcome.reasonKey));
        setPhase("idle");
        return;
      }
      // clinician_review downgrades the submit to the intake review screen (answers held queued on this
      // device, not sent as final); allow proceeds as today; clamp keeps the case local-only as a draft.
      const state: IntakeState = {
        caseId: caseIdRef.current,
        language,
        questions: [],
        step: { kind: "summary" },
        answers,
        redFlag: { state: "unclear", evidence: [] },
        triggered: false,
        micAvailable: true,
        consent: savedConsent,
        queueState: outcome.kind === "execute_draft" ? "local_only" : "queued",
        guard: voiceGuardRecord(outcome),
      };
      await store.saveActiveIntake(state);
      onNavigate(routePath("intake"));
    },
    [onNavigate, text],
  );

  const handleData = useCallback(
    (payload: Uint8Array) => {
      let event: TranscriptEvent;
      try {
        event = JSON.parse(new TextDecoder().decode(payload)) as TranscriptEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "question":
          setQuestion(event.questionId ?? null);
          setPartial("");
          break;
        case "partial":
          setPartial(event.text ?? "");
          break;
        case "transcript":
          spansRef.current = [
            ...spansRef.current,
            {
              questionId: event.questionId ?? "unknown",
              text: event.text ?? "",
              answer: event.answer ?? "missing",
              startMs: 0,
              endMs: 0,
              confidence: event.confidence ?? null,
            },
          ];
          setPartial(event.text ?? "");
          break;
        case "escalation":
          setPhase("escalated");
          roomRef.current?.disconnect();
          void finish(true);
          break;
        case "complete":
          recordingRef.current = {
            id: event.recordingId ?? null,
            startedAt: event.recordingStartedAt ?? null,
          };
          if (event.spans) spansRef.current = [...event.spans];
          setPhase("done");
          void finish(event.escalated === true);
          break;
        default:
          break;
      }
    },
    [finish],
  );

  useEffect(
    () => () => {
      roomRef.current?.disconnect();
      roomRef.current = null;
    },
    [],
  );

  const start = async () => {
    setNotice(null);
    setPhase("connecting");
    const store = await openLocalStore();
    storeRef.current = store;
    const consents = await store.listConsents();
    const latest = (kind: ConsentKind) => consents.filter((record) => record.kind === kind).at(-1);
    const microphone = latest("microphone");
    const cloud = latest("cloud_processing");
    if (microphone?.granted !== true || cloud?.granted !== true) {
      setPhase("idle");
      setNotice(text("voice.consentRequired"));
      return;
    }

    const language = languageRef.current;
    const caseId = caseIdRef.current;
    await store.saveCase(
      buildCaseRecord(
        {
          caseId,
          language,
          questions: [],
          step: { kind: "language" },
          answers: [],
          redFlag: { state: "not_screened", evidence: [] },
          triggered: false,
          micAvailable: true,
          consent: { microphone: true, camera: false, cloud: true, consentId: cloud.id },
          queueState: "local_only",
        },
        consents,
      ),
      "local_only",
    );

    let session: SessionHandle;
    try {
      const response = await fetch("/v1/voice/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          caseId,
          languageTag: language.bcp47,
          consentId: cloud.id,
          microphoneConsentId: microphone.id,
        }),
      });
      if (response.status === 503) {
        setPhase("unavailable");
        return;
      }
      if (!response.ok) {
        setPhase("idle");
        setNotice(text("voice.refused"));
        return;
      }
      session = (await response.json()) as SessionHandle;
    } catch {
      setPhase("unavailable");
      return;
    }

    setModel(session.model);
    const room = new Room();
    roomRef.current = room;
    room.on(RoomEvent.DataReceived, (payload: Uint8Array) => handleData(payload));
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio && audioRef.current !== null) {
        track.attach(audioRef.current);
      }
    });
    room.on(RoomEvent.ParticipantDisconnected, () => {
      setPhase((current) => (current === "live" ? "done" : current));
    });
    try {
      await room.connect(session.url, session.token);
      await room.localParticipant.setMicrophoneEnabled(true);
      setPhase("live");
    } catch {
      setPhase("unavailable");
      await room.disconnect();
    }
  };

  const stop = async () => {
    await roomRef.current?.disconnect();
    roomRef.current = null;
    setPhase("done");
    void finish(false);
  };

  if (phase === "unavailable") {
    return (
      <section className="safe-bottom mx-auto grid w-full max-w-xl gap-4 px-4 pt-10 pb-8">
        <h1 className="text-xl font-semibold">{text("voice.unavailableTitle")}</h1>
        <p className="text-base leading-relaxed text-muted-foreground">{text("voice.unavailableBody")}</p>
        <Button className="min-h-14 w-full text-base" onClick={() => onNavigate(routePath("intake"))}>
          {text("voice.useTapMode")}
        </Button>
      </section>
    );
  }

  const orbState: VoiceOrbState = phase === "connecting" ? "processing" : phase === "live" ? "listening" : "idle";
  const orbText = phase === "connecting" ? text("voice.connecting") : phase === "live" ? text("intake.recording") : text("voice.waiting");

  return (
    <section className="safe-bottom mx-auto grid w-full max-w-xl gap-4 px-4 pt-10 pb-8">
      <h1 className="text-xl font-semibold">{text("voice.title")}</h1>
      <p className="text-base leading-relaxed text-muted-foreground">{text("voice.subtitle")}</p>
      {notice !== null && (
        <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-base leading-relaxed">
          {notice}
        </p>
      )}
      <div className="flex justify-center">
        <VoiceOrb state={orbState} stateLabel={orbText} visibleLabel={orbText} />
      </div>
      {/* State-paced wave under the centred orb. The LiveKit lane exposes no level
          signal here, so AcousticWave runs its honest CSS-paced mode (no level prop). */}
      {(phase === "connecting" || phase === "live") && (
        <div className="flex justify-center">
          <AcousticWave state={phase === "live" ? "listening" : "processing"} />
        </div>
      )}
      <p aria-live="polite" className="min-h-20 rounded-md border p-4 text-lg leading-relaxed">
        {partial !== "" ? partial : question !== null ? text(`voice.question.${question}`) : text("voice.waiting")}
      </p>
      {model !== null && (
        <p className="mt-2 text-xs text-muted-foreground">
          {text(model === "gemini-live" ? "voice.laneCloud" : "voice.laneLocal")}
        </p>
      )}
      <audio ref={audioRef} autoPlay className="hidden" />
      <div className="mt-2 flex flex-col gap-3 sm:flex-row">
        {(phase === "idle" || phase === "connecting") && (
          <Button className="min-h-16 w-full flex-1 text-lg sm:w-auto" onClick={() => void start()} disabled={phase === "connecting"}>
            {phase === "connecting" ? text("voice.connecting") : text("voice.start")}
          </Button>
        )}
        {phase === "live" && (
          <Button variant="outline" className="min-h-14 w-full flex-1 text-base sm:w-auto" onClick={() => void stop()}>
            {text("voice.stop")}
          </Button>
        )}
        <Button variant="ghost" className="min-h-14 w-full flex-1 text-base sm:w-auto" onClick={() => onNavigate(routePath("intake"))}>
          {text("voice.useTapMode")}
        </Button>
      </div>
    </section>
  );
}

export function makeVoiceConsents(language: string): { microphone: ReturnType<typeof makeConsent>; cloud: ReturnType<typeof makeConsent> } {
  return { microphone: makeConsent("microphone", true, language), cloud: makeConsent("cloud_processing", true, language, "LIVEKIT") };
}

export type { RemoteTrackPublication };
