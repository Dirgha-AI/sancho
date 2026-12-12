/**
 * Brief-def playback over an injected speech provider (inbox PR4).
 *
 * Local minimal contract, shape-compatible with the explainer PR3
 * `SpeechProvider`: `speak(text, {lang, rate})` resolves at utterance
 * end, `stop()` barges in. The controller plays brief segments
 * sequentially, reports counts-only progress (`part n of m`), and on
 * error stops in an `error` state — it never skips silently to the
 * next segment. A second play tap while playing is the barge-in stop.
 */

export interface BriefSpeechProvider {
  speak(text: string, options?: { readonly lang?: string; readonly rate?: number }): Promise<void>;
  stop(): void;
}

export type BriefPlaybackState = "idle" | "playing" | "done" | "error";

export interface BriefPlaybackCallbacks {
  readonly onProgress?: (part: number, total: number) => void;
  readonly onStateChange?: (state: BriefPlaybackState) => void;
  readonly onError?: (error: unknown) => void;
}

export const DEFAULT_BRIEF_RATE = 0.95;

export class BriefPlaybackController {
  private currentState: BriefPlaybackState = "idle";
  private runToken = 0;

  constructor(
    private readonly provider: BriefSpeechProvider,
    private readonly callbacks: BriefPlaybackCallbacks = {},
  ) {}

  get state(): BriefPlaybackState {
    return this.currentState;
  }

  get isPlaying(): boolean {
    return this.currentState === "playing";
  }

  private setState(state: BriefPlaybackState): void {
    this.currentState = state;
    this.callbacks.onStateChange?.(state);
  }

  async playSegments(
    texts: readonly string[],
    options: { readonly lang?: string; readonly rate?: number } = {},
  ): Promise<void> {
    const token = ++this.runToken;
    this.setState("playing");
    for (let index = 0; index < texts.length; index += 1) {
      if (token !== this.runToken) return;
      this.callbacks.onProgress?.(index + 1, texts.length);
      try {
        await this.provider.speak(texts[index]!, {
          lang: options.lang,
          rate: options.rate ?? DEFAULT_BRIEF_RATE,
        });
      } catch (error) {
        if (token !== this.runToken) return; // barge-in stop superseded this play
        this.setState("error");
        this.callbacks.onError?.(error);
        return;
      }
    }
    if (token === this.runToken) {
      this.setState("done");
    }
  }

  /** Barge-in: cancel the live utterance now; aborted rejection is swallowed. */
  stop(): void {
    this.runToken += 1;
    this.provider.stop();
    this.setState("idle");
  }
}

/**
 * Minimal device-speech adapter over `window.speechSynthesis`.
 * Guarded: unavailable environments reject with a plain Error whose
 * message the clinician surface renders as its plain playback-error
 * state (no engine claim is made in tests — fakes drive those paths).
 */
export class WebBriefSpeechProvider implements BriefSpeechProvider {
  speak(text: string, options: { readonly lang?: string; readonly rate?: number } = {}): Promise<void> {
    const win = (globalThis as { window?: { speechSynthesis?: SpeechSynthesis; SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance } }).window;
    if (win?.speechSynthesis === undefined || win.SpeechSynthesisUtterance === undefined) {
      return Promise.reject(new Error("speech_unavailable"));
    }
    const synth = win.speechSynthesis;
    const utterance = new win.SpeechSynthesisUtterance(text);
    utterance.lang = options.lang ?? "en";
    utterance.rate = options.rate ?? DEFAULT_BRIEF_RATE;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      utterance.onend = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      utterance.onerror = (event) => {
        if (!settled) {
          settled = true;
          reject(new Error(event.error ?? "speech_error"));
        }
      };
      synth.speak(utterance);
    });
  }

  stop(): void {
    try {
      const win = (globalThis as { window?: { speechSynthesis?: SpeechSynthesis } }).window;
      win?.speechSynthesis?.cancel();
    } catch {
      // Nothing to cancel in guarded environments.
    }
  }
}
