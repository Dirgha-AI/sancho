import { useCallback, useEffect, useRef, useState } from "react";
import {
  estimateSpeechDurationMs,
  speakTextBilingual,
  stopSpeech,
  type SpeakOptions,
} from "@/audio/tts";
import { clampProgress } from "./progress";

/** Synthetic demo case/consent ids, used only so a TTS receipt names what it read for. */
export const DEMO_CONSENT_ID = "10000000-0000-4000-8000-000000000001";
export const DEMO_CASE_ID = "10000000-0000-4000-8000-000000000001";

export type DemoSpeaker = "kamala" | "agent";

export interface DemoSpeechLine {
  readonly role: DemoSpeaker;
  readonly text: string;
  readonly languageTag: string;
}

/**
 * The concurrent voice-role worker is adding `voice` to SpeakOptions. Until it
 * merges, this local extension carries the role through the same options
 * object (a superset is assignable to SpeakOptions, so no cast is needed).
 * Integrator: delete this type once `voice` exists on SpeakOptions.
 */
type DemoSpeakOptions = SpeakOptions & { readonly voice: DemoSpeaker };

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

export interface DemoSpeech {
  playLine: (line: DemoSpeechLine) => Promise<void>;
  stop: () => void;
  speakingRole: DemoSpeaker | null;
  progress: number;
}

/**
 * Plays one scripted line through the app's bilingual speech path and exposes
 * karaoke progress (0..1) over the estimated duration of the line. Progress
 * jumps straight to 1 when the user asks for reduced motion.
 */
export function useDemoSpeech(): DemoSpeech {
  const [speakingRole, setSpeakingRole] = useState<DemoSpeaker | null>(null);
  const [progress, setProgress] = useState(0);
  const tokenRef = useRef(0);
  const intervalRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    tokenRef.current += 1;
    clearTimer();
    stopSpeech();
    setSpeakingRole(null);
    setProgress(0);
  }, [clearTimer]);

  const playLine = useCallback(
    async (line: DemoSpeechLine): Promise<void> => {
      // A new line supersedes whatever was speaking.
      tokenRef.current += 1;
      const token = tokenRef.current;
      clearTimer();
      stopSpeech();
      setSpeakingRole(line.role);
      setProgress(0);

      const durationMs = estimateSpeechDurationMs(line.text);
      if (prefersReducedMotion()) {
        // Reduced motion: no karaoke animation; the line is shown complete.
        setProgress(1);
      } else {
        const startedAt = Date.now();
        intervalRef.current = window.setInterval(() => {
          if (token !== tokenRef.current) return;
          setProgress(clampProgress(Date.now() - startedAt, durationMs));
        }, 60);
      }

      const options: DemoSpeakOptions = {
        text: line.text,
        languageTag: line.languageTag,
        consentId: DEMO_CONSENT_ID,
        caseId: DEMO_CASE_ID,
        voice: line.role,
        onEnd: () => {
          if (token !== tokenRef.current) return;
          clearTimer();
          setProgress(1);
          setSpeakingRole(null);
        },
      };
      await speakTextBilingual(options);
      if (token === tokenRef.current) {
        clearTimer();
        setProgress(1);
        setSpeakingRole(null);
      }
    },
    [clearTimer],
  );

  useEffect(
    () => () => {
      tokenRef.current += 1;
      if (intervalRef.current !== null) window.clearInterval(intervalRef.current);
      stopSpeech();
    },
    [],
  );

  return { playLine, stop, speakingRole, progress };
}
