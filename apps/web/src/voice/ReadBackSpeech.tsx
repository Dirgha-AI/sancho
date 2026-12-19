import { useRef, useState } from "react";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { Button } from "@/ui/button";
import type { TtsAdapter } from "./ttsAdapter";
import type { VoiceRepairReason, VoiceTelemetrySink } from "./voiceTelemetry";
import {
  createReadBackSpeechController,
  type ReadBackSpeechController,
  type SpeechStatus,
} from "./voiceUx";

export interface ReadBackSpeechLabels {
  readonly play: string;
  readonly playing: string;
  readonly stop: string;
  readonly unavailable: string;
  readonly stopped: string;
}

export interface ReadBackSpeechProps {
  readonly text: string;
  readonly languageTag: string;
  readonly labels: ReadBackSpeechLabels;
  readonly adapter: TtsAdapter;
  readonly reducedMotion?: boolean;
  /** Test seam for SSR markup; normal flow starts idle (or unavailable). */
  readonly initialStatus?: SpeechStatus;
  readonly now?: () => number;
  readonly telemetry?: VoiceTelemetrySink;
}

function statusText(status: SpeechStatus, labels: ReadBackSpeechLabels): string {
  switch (status) {
    case "speaking":
      return labels.playing;
    case "stopped":
      return labels.stopped;
    case "unavailable":
    case "failed":
    case "blocked":
      return labels.unavailable;
    case "idle":
      return "";
  }
}

function dirFor(tag: string): { lang: string; dir: "ltr" | "rtl" } {
  const entry = lookupLanguage(bundledRegistry, tag);
  return { lang: entry.bcp47, dir: entry.dir };
}

/**
 * Spoken read-back of the patient's answer through a pluggable TTS adapter.
 * When the device has no usable TTS (or offline mode has no on-device voice),
 * the panel says so honestly and never pretends to speak. The stop button is
 * the barge-in control: it cancels the in-flight utterance immediately.
 */
export function ReadBackSpeech({
  text,
  languageTag,
  labels,
  adapter,
  reducedMotion = false,
  initialStatus,
  now,
  telemetry,
}: ReadBackSpeechProps): React.JSX.Element {
  const { lang, dir } = dirFor(languageTag);
  const availability = adapter.availability();
  const [status, setStatus] = useState<SpeechStatus>(
    initialStatus ?? (availability.available ? "idle" : "unavailable"),
  );
  const controllerRef = useRef<ReadBackSpeechController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createReadBackSpeechController(adapter, {
      ...(now === undefined ? {} : { now }),
      ...(telemetry === undefined ? {} : { telemetry }),
      onStatus: setStatus,
    });
  }

  if (!availability.available) {
    return (
      <div
        data-readback-speech
        data-tts-unavailable="true"
        data-speech-status="unavailable"
        data-reduced-motion={reducedMotion}
        lang={lang}
        dir={dir}
        className="mt-3 rounded-lg border border-border/40 bg-surface p-3"
      >
        <p role="status" aria-live="polite" aria-atomic="true" className="text-base leading-relaxed text-muted-foreground">
          {labels.unavailable}
        </p>
      </div>
    );
  }

  const speaking = status === "speaking";
  const statusLabel = statusText(status, labels);
  const toggle = (): void => {
    const controller = controllerRef.current;
    if (controller === null) return;
    if (speaking) {
      controller.stop();
      setStatus("stopped");
      return;
    }
    void controller.speak(text, languageTag);
  };

  return (
    <div
      data-readback-speech
      data-speech-status={status}
      data-reduced-motion={reducedMotion}
      lang={lang}
      dir={dir}
      className="mt-3 grid gap-2 rounded-lg border border-border/40 bg-surface p-3"
    >
      <Button
        type="button"
        variant={speaking ? "outline" : "default"}
        data-readback-play={speaking ? undefined : "true"}
        data-readback-stop={speaking ? "true" : undefined}
        className="min-h-14 w-full justify-center whitespace-normal text-center text-base"
        onClick={toggle}
      >
        {speaking ? labels.stop : labels.play}
      </Button>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-readback-speech-status
        className="min-h-5 text-sm leading-relaxed text-muted-foreground"
      >
        {statusLabel}
      </p>
    </div>
  );
}

export interface TeachBackPromptProps {
  readonly prompt: string;
  readonly hint?: string;
  readonly languageTag: string;
  readonly reducedMotion?: boolean;
}

/**
 * Teach-back prompt: asks the patient to say back what they understood so the
 * app can check comprehension before moving on.
 */
export function TeachBackPrompt({ prompt, hint, languageTag, reducedMotion = false }: TeachBackPromptProps): React.JSX.Element {
  const { lang, dir } = dirFor(languageTag);
  return (
    <section
      data-teach-back-prompt
      data-reduced-motion={reducedMotion}
      lang={lang}
      dir={dir}
      aria-live="polite"
      className="mt-4 rounded-xl border border-primary/40 bg-primary/5 p-4"
    >
      <h3 className="text-base font-semibold">{prompt}</h3>
      {hint !== undefined ? <p className="mt-1 text-base leading-relaxed text-muted-foreground">{hint}</p> : null}
    </section>
  );
}

export interface VoiceRepairNoticeProps {
  readonly reason: VoiceRepairReason;
  readonly message: string;
  readonly languageTag?: string;
  readonly reducedMotion?: boolean;
}

/**
 * System-initiated repair: shown when a voice result is empty, has no speech,
 * or has low confidence. It interrupts politely (alert) and asks the person to
 * say it again rather than silently advancing or showing a misleading mirror.
 */
export function VoiceRepairNotice({
  reason,
  message,
  languageTag,
  reducedMotion = false,
}: VoiceRepairNoticeProps): React.JSX.Element {
  const locale = languageTag === undefined ? {} : dirFor(languageTag);
  return (
    <div
      data-voice-repair={reason}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      data-reduced-motion={reducedMotion}
      {...locale}
      className="mt-4 rounded-xl border border-warning/50 bg-warning/10 p-4 text-base leading-relaxed text-warning"
    >
      {message}
    </div>
  );
}
