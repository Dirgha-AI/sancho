import { useRef, useState } from "react";
import type * as React from "react";
import type { ExplainerVoiceSegment } from "./segments";
import { SegmentQueue, type SegmentQueueState } from "./segmentQueue";
import type { SpeechProvider } from "./speechProvider";
import "./strings";

/**
 * Voice-sync player shell (R12 PR2 contract + PR3 voice driver wiring).
 *
 * Manual mode (no `voice` prop) is unchanged from PR2: the parent drives
 * `playerState` + `activeSegmentId`, tapping a segment is a seek stub
 * (`onSegmentTap`), and tapping the *active* segment reports `onSegmentEnd`.
 * With the optional `voice` prop, the play/pause buttons drive an internal
 * `SegmentQueue` over the injected provider instead; segment start/end and
 * state changes still report upward through `onSegmentStart`/`onSegmentEnd`.
 * If the provider reports speech unavailable, the player falls back to
 * manual tap-to-advance and labels it plainly. Progress is counts only
 * ("2 of 6 parts", never a percent).
 *
 * Highlight is always a static ring (`aria-current` + ring class), never
 * animated movement; `reducedMotion` is accepted and surfaced as a data
 * attribute, and no transition/animation classes are used in any mode.
 */

export type ExplainerPlayerState = "idle" | "playing" | "paused" | "done";

export interface ExplainerPlayerProps {
  readonly segments: readonly ExplainerVoiceSegment[];
  readonly text: (key: string) => string;
  /** Segment currently being spoken (engine-driven). Drives highlight + progress. */
  readonly activeSegmentId?: string | null;
  /** Controlled playback state; derived from `activeSegmentId` when omitted. */
  readonly playerState?: ExplainerPlayerState;
  readonly onPlay?: () => void;
  readonly onPause?: () => void;
  /** Seek stub: parent/engine decides what tapping a segment does. */
  readonly onSegmentTap?: (segmentId: string) => void;
  /** Completion wiring point: called with the active segment id (tap on active segment in manual mode; per segment end in voice mode). */
  readonly onSegmentEnd?: (segmentId: string) => void;
  /** Voice mode: called when the driver starts speaking a segment. */
  readonly onSegmentStart?: (segmentId: string) => void;
  /**
   * PR3 voice driver: when present, play/pause drive a SegmentQueue over
   * this provider (injected TTS; no network calls in this layer). Absent
   * keeps PR2 manual mode exactly.
   */
  readonly voice?: { readonly provider: SpeechProvider; readonly lang?: string; readonly rate?: number };
  /** Teach-back hook stub, shown only in the done state. No ASR logic in this PR. */
  readonly onTeachBack?: () => void;
  readonly reducedMotion?: boolean;
}

function toPlayerState(queueState: SegmentQueueState): ExplainerPlayerState {
  switch (queueState) {
    case "playing":
      return "playing";
    case "paused":
    case "error":
    case "stopped":
      return "paused";
    case "done":
      return "done";
    default:
      return "idle";
  }
}

export function ExplainerPlayer(props: ExplainerPlayerProps): React.JSX.Element {
  const {
    segments,
    text,
    onPlay,
    onPause,
    onSegmentTap,
    onSegmentEnd,
    onSegmentStart,
    onTeachBack,
    reducedMotion = false,
    voice,
  } = props;
  const [internalState, setInternalState] = useState<ExplainerPlayerState>("idle");
  const [internalActiveId, setInternalActiveId] = useState<string | null>(null);
  const [voiceUnavailable, setVoiceUnavailable] = useState(false);
  const queueRef = useRef<SegmentQueue | null>(null);

  const activeSegmentId =
    props.activeSegmentId !== undefined ? props.activeSegmentId : internalActiveId;
  const state: ExplainerPlayerState =
    props.playerState ?? (voice !== undefined && props.activeSegmentId === undefined
      ? internalState
      : activeSegmentId !== null
        ? "playing"
        : "idle");

  const getQueue = (): SegmentQueue | null => {
    if (voice === undefined) return null;
    if (queueRef.current === null) {
      queueRef.current = new SegmentQueue(
        voice.provider,
        segments,
        {
          onSegmentStart: (segment) => {
            setInternalActiveId(segment.segmentId);
            onSegmentStart?.(segment.segmentId);
          },
          onSegmentEnd: (segment) => {
            onSegmentEnd?.(segment.segmentId);
          },
          onStateChange: (queueState) => {
            setInternalState(toPlayerState(queueState));
          },
          onError: (error) => {
            if ((error as { code?: string } | null)?.code === "speech_unavailable") {
              setVoiceUnavailable(true);
            }
          },
        },
        { lang: voice.lang, rate: voice.rate },
      );
    }
    return queueRef.current;
  };

  const handlePlay = (): void => {
    const queue = getQueue();
    if (queue !== null) {
      void (state === "paused" ? queue.resume() : queue.play());
      return;
    }
    onPlay?.();
  };

  const handlePause = (): void => {
    const queue = getQueue();
    if (queue !== null) {
      queue.pause();
      return;
    }
    onPause?.();
  };

  const activeIndex = segments.findIndex((segment) => segment.segmentId === activeSegmentId);
  const completedParts =
    state === "done" ? segments.length : activeIndex > 0 ? activeIndex : 0;

  const handleSegmentTap = (segmentId: string): void => {
    if (voiceUnavailable && props.activeSegmentId === undefined) {
      // Manual advance fallback: tapping a part moves the playhead there.
      setInternalActiveId(segmentId);
      setInternalState(segmentId === segments.at(-1)?.segmentId ? "done" : "paused");
      onSegmentTap?.(segmentId);
      return;
    }
    if (segmentId === activeSegmentId && onSegmentEnd !== undefined) {
      onSegmentEnd(segmentId);
      return;
    }
    onSegmentTap?.(segmentId);
  };

  return (
    <div
      data-explainer-player=""
      data-state={state}
      data-reduced-motion={reducedMotion ? "true" : undefined}
    >
      <p data-testid="explainer-progress">
        {completedParts} of {segments.length} {text("explainer.player.parts")}
      </p>
      {voiceUnavailable ? (
        <p data-testid="explainer-voice-unavailable">{text("explainer.player.voiceUnavailable")}</p>
      ) : null}
      {state === "playing" ? (
        <button
          type="button"
          className="min-h-14 min-w-14 rounded-xl border px-5 text-base font-semibold"
          onClick={handlePause}
        >
          {text("explainer.player.pause")}
        </button>
      ) : (
        <button
          type="button"
          className="min-h-14 min-w-14 rounded-xl border px-5 text-base font-semibold"
          onClick={handlePlay}
        >
          {text("explainer.player.play")}
        </button>
      )}
      {state === "done" ? <p>{text("explainer.player.done")}</p> : null}
      <ol>
        {segments.map((segment) => {
          const active = segment.segmentId === activeSegmentId;
          return (
            <li key={segment.segmentId}>
              <button
                type="button"
                data-voice-segment={segment.segmentId}
                data-segment-kind={segment.kind}
                data-active-segment={active ? "true" : undefined}
                aria-current={active ? "true" : undefined}
                className={
                  active
                    ? "min-h-14 w-full rounded-xl border px-4 text-start ring-2 ring-primary"
                    : "min-h-14 w-full rounded-xl border px-4 text-start"
                }
                onClick={() => handleSegmentTap(segment.segmentId)}
              >
                {segment.text}
              </button>
            </li>
          );
        })}
      </ol>
      {state === "done" && onTeachBack !== undefined ? (
        <button
          type="button"
          data-testid="explainer-teachback"
          className="min-h-14 min-w-14 rounded-xl border px-5 text-base font-semibold"
          onClick={onTeachBack}
        >
          {text("explainer.teachBack.action")}
        </button>
      ) : null}
    </div>
  );
}
