import type { ExplainerVoiceSegment } from "./segments";
import { SpeechAbortedError, type SpeechProvider } from "./speechProvider";

/**
 * Sequential segment driver (R12 PR3).
 *
 * Plays voice segments in order through a `SpeechProvider`, reporting
 * `onSegmentStart` / `onSegmentEnd` per segment. Semantics are deliberately
 * strict for medical content:
 *
 * - **Error stops the queue.** A failed segment puts the queue in `error`
 *   state and calls `onError` once — it never silently skips to the next
 *   segment.
 * - **Stop/barge-in** (`stop()`) cancels the live utterance; the resulting
 *   abort rejection is swallowed by generation token, `onError` is not
 *   called, and state becomes `stopped`.
 * - **Pause** uses `provider.pause()` when the provider offers it;
 *   otherwise it stops the utterance and *resumes by restarting the
 *   current segment from its beginning* (documented fallback — the
 *   interrupted segment's `onSegmentEnd` is not called for the cutoff play).
 * - **Seek** restarts playback from the named segment (while playing),
 *   or just moves the playhead (while paused/idle/done/error).
 *
 * `play()`/`resume()` resolve at a terminal state (done/error/stopped) and
 * never reject — failures surface via `onError` + `state`.
 */

export type SegmentQueueState = "idle" | "playing" | "paused" | "done" | "error" | "stopped";

export interface SegmentQueueCallbacks {
  readonly onSegmentStart?: (segment: ExplainerVoiceSegment) => void;
  readonly onSegmentEnd?: (segment: ExplainerVoiceSegment) => void;
  readonly onStateChange?: (state: SegmentQueueState) => void;
  readonly onError?: (error: unknown, segment: ExplainerVoiceSegment) => void;
}

export interface SegmentQueueOptions {
  readonly lang?: string;
  readonly rate?: number;
}

export class SegmentQueue {
  private readonly provider: SpeechProvider;
  private readonly segments: readonly ExplainerVoiceSegment[];
  private readonly callbacks: SegmentQueueCallbacks;
  private readonly options: SegmentQueueOptions;

  private currentState: SegmentQueueState = "idle";
  private currentIndex = 0;
  private runToken = 0;
  private playPromise: Promise<void> | null = null;
  private pauseUsesProviderPause = false;

  constructor(
    provider: SpeechProvider,
    segments: readonly ExplainerVoiceSegment[],
    callbacks: SegmentQueueCallbacks = {},
    options: SegmentQueueOptions = {},
  ) {
    this.provider = provider;
    this.segments = segments;
    this.callbacks = callbacks;
    this.options = options;
  }

  get state(): SegmentQueueState {
    return this.currentState;
  }

  get currentSegmentId(): string | null {
    return this.segments[this.currentIndex]?.segmentId ?? null;
  }

  private setState(state: SegmentQueueState): void {
    this.currentState = state;
    this.callbacks.onStateChange?.(state);
  }

  private async runFrom(startIndex: number): Promise<void> {
    const token = ++this.runToken;
    this.playPromise = null;
    this.setState("playing");
    for (let index = startIndex; index < this.segments.length; index += 1) {
      if (token !== this.runToken) return;
      const segment = this.segments[index]!;
      this.currentIndex = index;
      this.callbacks.onSegmentStart?.(segment);
      try {
        await this.provider.speak(segment.text, this.options);
      } catch (error) {
        if (token !== this.runToken) return; // stop/seek/pause superseded this play
        this.setState("error");
        this.callbacks.onError?.(error, segment);
        return;
      }
      if (token !== this.runToken) return;
      this.callbacks.onSegmentEnd?.(segment);
      this.currentIndex = index + 1;
    }
    if (token === this.runToken) {
      this.setState("done");
    }
  }

  /** Starts (or restarts) playback from the current segment. Resolves at a terminal state. */
  play(): Promise<void> {
    if (this.currentState === "playing" && this.playPromise !== null) {
      return this.playPromise;
    }
    if (this.currentState === "paused" && this.pauseUsesProviderPause) {
      return this.resume();
    }
    this.playPromise = this.runFrom(this.currentIndex);
    return this.playPromise;
  }

  /** Resumes from pause; restarts the current segment when the provider cannot freeze speech. */
  resume(): Promise<void> {
    if (this.currentState !== "paused") return this.play();
    if (this.pauseUsesProviderPause) {
      this.pauseUsesProviderPause = false;
      this.provider.resume?.();
      this.setState("playing");
      return this.playPromise ?? Promise.resolve();
    }
    return this.play();
  }

  pause(): void {
    if (this.currentState !== "playing") return;
    if (typeof this.provider.pause === "function") {
      this.pauseUsesProviderPause = true;
      this.provider.pause();
      this.setState("paused");
      return;
    }
    // No provider freeze: stop the utterance and restart this segment on resume.
    this.runToken += 1;
    this.playPromise = null;
    this.provider.stop();
    this.setState("paused");
  }

  /** Barge-in: cancel everything now. Aborted utterances are not errors. */
  stop(): void {
    this.runToken += 1;
    this.playPromise = null;
    this.pauseUsesProviderPause = false;
    this.provider.stop();
    this.setState("stopped");
  }

  /**
   * Moves the playhead to `segmentId`. While playing, playback restarts
   * from that segment; while paused/idle it only repositions. Unknown ids
   * leave the queue unchanged. Returns the playback promise when playing.
   */
  seek(segmentId: string): Promise<void> {
    const index = this.segments.findIndex((segment) => segment.segmentId === segmentId);
    if (index < 0) return Promise.resolve();
    const wasPlaying = this.currentState === "playing";
    this.currentIndex = index;
    if (!wasPlaying) {
      if (this.currentState === "done" || this.currentState === "error" || this.currentState === "stopped") {
        this.setState("idle");
      }
      return Promise.resolve();
    }
    this.runToken += 1;
    this.provider.stop();
    this.playPromise = this.runFrom(index);
    return this.playPromise;
  }
}

export { SpeechAbortedError };
