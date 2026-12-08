import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROMPT_AUDIO_UNAVAILABLE_MESSAGE,
  PROMPT_AUDIO_UNAVAILABLE_NOTICE,
  browserSynthesisPort,
  mayAdvanceAfterPrompt,
  readPromptVoices,
  resolveBrowserPromptAudio,
  resolvePromptAudioDecision,
  startPromptAudio,
  type PromptAudioDecision,
  type PromptSynthesisPort,
  type PromptSynthesisRequest,
  type PromptVoice,
} from "./promptAudio";
import { PROMPT_AUDIO, hasPromptRecording, promptAudioKey, promptAudioUrl } from "./promptManifest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function synthesisDecision(overrides: Partial<Extract<PromptAudioDecision, { kind: "synthesis" }>> = {}) {
  const decision = resolvePromptAudioDecision({
    questionId: "q_note",
    languageTag: "en",
    text: "How are you feeling today?",
    voices: [{ name: "Google UK English", lang: "en-IN" }],
  });
  if (decision.kind !== "synthesis") throw new Error(`expected synthesis, got ${decision.kind}`);
  return { ...decision, ...overrides };
}

interface FakeSynthesis {
  readonly port: PromptSynthesisPort;
  readonly request: () => PromptSynthesisRequest;
  readonly cancel: ReturnType<typeof vi.fn>;
}

function fakeSynthesis(): FakeSynthesis {
  let captured: PromptSynthesisRequest | null = null;
  const cancel = vi.fn();
  const port: PromptSynthesisPort = {
    speak: vi.fn((request: PromptSynthesisRequest) => {
      captured = request;
    }),
    cancel,
  };
  return {
    port,
    request: () => {
      if (captured === null) throw new Error("speak was not called");
      return captured;
    },
    cancel,
  };
}

const hindiVoices: readonly PromptVoice[] = [
  { name: "Google UK English", lang: "en-GB" },
  { name: "Lekha", lang: "hi-IN", localService: true },
];

describe("prompt manifest", () => {
  it("ships no unreviewed recordings and never invents a URL", () => {
    expect(PROMPT_AUDIO.size).toBe(0);
    expect(hasPromptRecording("en", "q_note")).toBe(false);
    expect(promptAudioUrl("en", "q_note")).toBeNull();
    expect(promptAudioUrl("hi", "q_note")).toBeNull();
  });

  it("keys recordings as <tag>/<questionId>", () => {
    expect(promptAudioKey("hi-Latn", "q_note")).toBe("hi-Latn/q_note");
    const manifest = new Set([promptAudioKey("hi", "q_note")]);
    expect(hasPromptRecording("hi", "q_note", manifest)).toBe(true);
    expect(promptAudioUrl("hi", "q_note", manifest)).toBe("/prompts/hi/q_note.webm");
    expect(promptAudioUrl("en", "q_note", manifest)).toBeNull();
  });
});

describe("resolvePromptAudioDecision", () => {
  it("reports an honest unavailable notice when no recording and no voice exist", () => {
    const decision = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "hi",
      text: "आप कैसा महसूस कर रहे हैं?",
      voices: [],
    });

    expect(decision.kind).toBe("unavailable");
    if (decision.kind !== "unavailable") return;
    expect(decision.reason).toBe("no-voice");
    expect(decision.notice).toEqual(PROMPT_AUDIO_UNAVAILABLE_NOTICE);
    expect(decision.notice.message).toBe(PROMPT_AUDIO_UNAVAILABLE_MESSAGE);
    expect(decision.notice.message).toBe("Audio unavailable. Read the question or use the buttons.");
    expect(decision.notice.persistent).toBe(true);
    expect(decision.notice.dismissible).toBe(false);
    expect(decision.notice.spoken).toBe(false);
    expect(decision.notice.allowsButtonAnswers).toBe(true);
  });

  it("uses a reviewed recording when one is listed, even without voices", () => {
    const decision = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "en",
      text: "How are you?",
      voices: [],
      manifest: new Set([promptAudioKey("en", "q_note")]),
    });
    expect(decision.kind).toBe("recording");
    if (decision.kind === "recording") expect(decision.url).toBe("/prompts/en/q_note.webm");
  });

  it("falls back to synthesis, with the right locale, when a voice exists", () => {
    for (const languageTag of ["hi", "hi-Latn"]) {
      const decision = resolvePromptAudioDecision({
        questionId: "q_note",
        languageTag,
        text: "Aap ko bukhar hai?",
        voices: hindiVoices,
      });
      expect(decision.kind).toBe("synthesis");
      if (decision.kind !== "synthesis") continue;
      expect(decision.locale).toBe("hi-IN");
      expect(decision.text).toBe("Aap ko bukhar hai?");
      expect(decision.voice?.name).toBe("Lekha");
    }
  });

  it("treats empty prompt text as unavailable instead of speaking nothing", () => {
    const decision = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "en",
      text: "   ",
      voices: hindiVoices,
    });
    expect(decision.kind).toBe("unavailable");
    if (decision.kind === "unavailable") expect(decision.reason).toBe("empty-text");
  });

  it("reports unavailable in a Node/SSR environment without touching the network", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    expect(readPromptVoices()).toEqual([]);
    expect(browserSynthesisPort()).toBeNull();
    const decision = resolveBrowserPromptAudio({
      questionId: "q_note",
      languageTag: "hi-Latn",
      text: "Aap kaise hain?",
    });
    expect(decision.kind).toBe("unavailable");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("startPromptAudio", () => {
  it("does not advance and never calls onEnd when audio is unavailable", async () => {
    const decision = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "en",
      text: "How are you?",
      voices: [],
    });
    const onUnavailable = vi.fn();
    const onEnd = vi.fn();
    const synthesize = vi.fn();
    const session = startPromptAudio(
      decision,
      { synthesis: { speak: synthesize, cancel: vi.fn() } },
      { onUnavailable, onEnd },
    );

    const outcome = await session.outcome;
    expect(outcome.kind).toBe("unavailable");
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledWith(PROMPT_AUDIO_UNAVAILABLE_NOTICE);
    expect(onEnd).not.toHaveBeenCalled();
    expect(synthesize).not.toHaveBeenCalled();
    expect(mayAdvanceAfterPrompt(outcome)).toBe(false);
  });

  it("ends only on a real onend event", async () => {
    const { port, request } = fakeSynthesis();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, { onStart, onEnd });

    expect(onStart).not.toHaveBeenCalled();
    request().onStart();
    expect(onStart).toHaveBeenCalledWith("synthesis");
    expect(onEnd).not.toHaveBeenCalled();

    request().onEnd();
    const outcome = await session.outcome;
    expect(outcome).toEqual({ kind: "ended", via: "synthesis" });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(mayAdvanceAfterPrompt(outcome)).toBe(true);
  });

  it("treats a synthesis error as a visible failure, not a reading", async () => {
    const { port, request } = fakeSynthesis();
    const onEnd = vi.fn();
    const onFailed = vi.fn();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, { onEnd, onFailed });

    request().onError("synthesis-failed");
    const outcome = await session.outcome;
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.via).toBe("synthesis");
      expect(outcome.notice.message).toBe(PROMPT_AUDIO_UNAVAILABLE_MESSAGE);
      expect(outcome.detail).toBe("synthesis-failed");
    }
    expect(onEnd).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(mayAdvanceAfterPrompt(outcome)).toBe(false);
  });

  it("does not settle on a start that never ends, and schedules no timer", async () => {
    vi.useFakeTimers();
    const { port, request } = fakeSynthesis();
    const onEnd = vi.fn();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, { onEnd });

    request().onStart();
    let settled = false;
    void session.outcome.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(onEnd).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(120_000);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("ignores duplicate browser events after the first settles", async () => {
    const { port, request } = fakeSynthesis();
    const onEnd = vi.fn();
    const onFailed = vi.fn();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, { onEnd, onFailed });

    request().onEnd();
    request().onEnd();
    request().onError("late-error");
    const outcome = await session.outcome;
    expect(outcome).toEqual({ kind: "ended", via: "synthesis" });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("reports a real recording end and a missing recording player honestly", async () => {
    const decision = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "en",
      text: "How are you?",
      manifest: new Set([promptAudioKey("en", "q_note")]),
    });

    const onEnd = vi.fn();
    const played = startPromptAudio(decision, { playRecording: async () => "ended" }, { onEnd });
    expect(await played.outcome).toEqual({ kind: "ended", via: "recording" });
    expect(onEnd).toHaveBeenCalledWith("recording");

    const failed = await startPromptAudio(decision, {}, {}).outcome;
    expect(failed.kind).toBe("failed");
    expect(mayAdvanceAfterPrompt(failed)).toBe(false);

    const errored = await startPromptAudio(decision, { playRecording: async () => "error" }, {}).outcome;
    expect(errored.kind).toBe("failed");
    expect(mayAdvanceAfterPrompt(errored)).toBe(false);
  });

  it("resolves stopped, not ended, when playback is cancelled", async () => {
    const { port, request, cancel } = fakeSynthesis();
    const onEnd = vi.fn();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, { onEnd });

    request().onStart();
    session.stop();
    expect(cancel).toHaveBeenCalledTimes(1);
    const outcome = await session.outcome;
    expect(outcome).toEqual({ kind: "stopped", via: "synthesis" });
    expect(onEnd).not.toHaveBeenCalled();

    request().onEnd();
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("never emits the intake promptEnded event without a real end", async () => {
    const events: string[] = [];
    const handlers = {
      onEnd: () => events.push("promptEnded"),
      onUnavailable: () => events.push("unavailable"),
      onFailed: () => events.push("failed"),
    };

    const noVoice = resolvePromptAudioDecision({
      questionId: "q_note",
      languageTag: "en",
      text: "How are you?",
      voices: [],
    });
    await startPromptAudio(noVoice, {}, handlers).outcome;

    const { port, request } = fakeSynthesis();
    const session = startPromptAudio(synthesisDecision(), { synthesis: port }, handlers);
    request().onError("not-allowed");
    await session.outcome;

    expect(events).toEqual(["unavailable", "failed"]);
    expect(events).not.toContain("promptEnded");
  });

  it("fails visibly when the browser refuses to speak", async () => {
    const throwing: PromptSynthesisPort = {
      speak: () => {
        throw new Error("not-allowed");
      },
      cancel: vi.fn(),
    };
    const outcome = await startPromptAudio(synthesisDecision(), { synthesis: throwing }, {}).outcome;
    expect(outcome.kind).toBe("failed");
    expect(mayAdvanceAfterPrompt(outcome)).toBe(false);
  });
});
