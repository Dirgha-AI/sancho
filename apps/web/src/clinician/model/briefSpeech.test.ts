import { describe, expect, it } from "vitest";
import { BriefPlaybackController, type BriefSpeechProvider } from "./briefSpeech";

type FakeOutcome = "resolve" | "manual" | { readonly error: unknown };

class FakeBriefProvider implements BriefSpeechProvider {
  readonly calls: { text: string; lang?: string; rate?: number }[] = [];
  stopCalls = 0;
  private pending: { resolve: () => void; reject: (e: unknown) => void } | null = null;

  constructor(private readonly outcomes: readonly FakeOutcome[] = []) {}

  speak(text: string, options: { lang?: string; rate?: number } = {}): Promise<void> {
    this.calls.push({ text, lang: options.lang, rate: options.rate });
    const outcome = this.outcomes[this.calls.length - 1] ?? "resolve";
    if (outcome === "manual") {
      return new Promise<void>((resolve, reject) => {
        this.pending = { resolve, reject };
      });
    }
    if (outcome === "resolve") return Promise.resolve();
    return Promise.reject(outcome.error);
  }

  stop(): void {
    this.stopCalls += 1;
    if (this.pending !== null) {
      const pending = this.pending;
      this.pending = null;
      pending.reject(new Error("aborted"));
    }
  }
}

describe("BriefPlaybackController", () => {
  it("plays segments in order with counts-only progress callbacks", async () => {
    const provider = new FakeBriefProvider();
    const progress: [number, number][] = [];
    const controller = new BriefPlaybackController(provider, {
      onProgress: (part, total) => progress.push([part, total]),
    });
    await controller.playSegments(["one", "two", "three"], { lang: "hi" });
    expect(provider.calls.map((c) => c.text)).toEqual(["one", "two", "three"]);
    expect(provider.calls[0]).toMatchObject({ lang: "hi", rate: 0.95 });
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(controller.state).toBe("done");
    expect(controller.isPlaying).toBe(false);
  });

  it("barge-in stop (second-tap path) cancels the live segment without error state", async () => {
    const provider = new FakeBriefProvider(["manual"]);
    const errors: unknown[] = [];
    const controller = new BriefPlaybackController(provider, { onError: (e) => errors.push(e) });
    const playing = controller.playSegments(["one", "two"]);
    expect(controller.isPlaying).toBe(true);
    controller.stop();
    await playing;
    expect(controller.state).toBe("idle");
    expect(provider.stopCalls).toBe(1);
    expect(provider.calls.map((c) => c.text)).toEqual(["one"]);
    expect(errors).toEqual([]);
  });

  it("playback error stops in error state and never speaks the next segment", async () => {
    const provider = new FakeBriefProvider(["resolve", { error: new Error("voice gone") }, "resolve"]);
    const errors: unknown[] = [];
    const controller = new BriefPlaybackController(provider, { onError: (e) => errors.push(e) });
    await controller.playSegments(["one", "two", "three"]);
    expect(controller.state).toBe("error");
    expect(provider.calls.map((c) => c.text)).toEqual(["one", "two"]);
    expect(errors).toHaveLength(1);
  });
});
