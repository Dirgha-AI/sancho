import type { ButtonHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledRegistry, lookupLanguage, type QuestionSpec } from "@sancho/core";
import {
  QuestionRecording,
  QuestionView,
  recorderErrorCopy,
  takeStatusLabel,
  type RecordingStartDeps,
} from "./QuestionView";
import type { IntakeState } from "./machine";
import type { Take } from "./recorder";

// @base-ui/react/button blocks module collection on this machine (the existing
// src/ui/components.test.tsx hangs on the same import). The assertions here are
// about copy and control presence, not Button internals.
vi.mock("@/ui/button", async () => {
  const { createElement } = await import("react");
  return {
    Button: (props: Record<string, unknown>) => {
      const { children, variant, size, ...rest } = props;
      void variant;
      void size;
      return createElement("button", rest as ButtonHTMLAttributes<HTMLButtonElement>, children as ReactNode);
    },
  };
});

// The icon barrel is a second heavy collection cost; these tests never inspect it.
vi.mock("@phosphor-icons/react", async () => {
  const { createElement } = await import("react");
  const Icon = () => createElement("svg", { "aria-hidden": "true" });
  return { ArrowLeft: Icon, Check: Icon, Microphone: Icon, SpeakerHigh: Icon };
});

afterEach(() => {
  vi.restoreAllMocks();
});

function take(): Take {
  return { bytes: new Uint8Array([1, 2, 3]), mime: "audio/webm;codecs=opus", durationMs: 1200, segments: [] };
}

function fakeStream(): { readonly stream: MediaStream; readonly stop: ReturnType<typeof vi.fn> } {
  const stop = vi.fn();
  return { stream: { getTracks: () => [{ stop }] } as unknown as MediaStream, stop };
}

function webDeps(overrides: Partial<RecordingStartDeps> = {}): RecordingStartDeps {
  return {
    isNative: () => false,
    startNative: async () => undefined,
    stopNative: async () => take(),
    deleteNative: async () => undefined,
    requestMic: async () => fakeStream().stream,
    startTake: () => ({ stop: async () => take() }),
    onLevel: () => undefined,
    onRemaining: () => undefined,
    ...overrides,
  };
}

describe("question-scoped recording ownership", () => {
  it("stops and releases the take when the question leaves the screen", async () => {
    const stop = vi.fn(async () => take());
    const setActive = vi.fn();
    const recorder = new QuestionRecording("q_note", setActive);

    expect(await recorder.start(webDeps({ startTake: () => ({ stop }) }))).toBe("started");
    expect(setActive).toHaveBeenCalledWith(true);
    expect(recorder.active).toBe(true);

    await recorder.discard();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(setActive).toHaveBeenLastCalledWith(false);
    expect(recorder.active).toBe(false);
  });

  it("refuses to return a take that belongs to a different question", async () => {
    const stop = vi.fn(async () => take());
    const recorder = new QuestionRecording("q_note", vi.fn());
    await recorder.start(webDeps({ startTake: () => ({ stop }) }));

    const outcome = await recorder.finish("q_breathing");

    expect(outcome).toEqual({ ok: false, reason: "stale" });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("returns the take only to the question that produced it", async () => {
    const stop = vi.fn(async () => take());
    const recorder = new QuestionRecording("q_note", vi.fn());
    await recorder.start(webDeps({ startTake: () => ({ stop }) }));

    const outcome = await recorder.finish("q_note");

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.questionId).toBe("q_note");
      expect(outcome.take.mime).toBe("audio/webm;codecs=opus");
    }
  });

  it("discarding after a question change never yields a take to save", async () => {
    const stop = vi.fn(async () => take());
    const recorder = new QuestionRecording("q_note", vi.fn());
    await recorder.start(webDeps({ startTake: () => ({ stop }) }));

    await recorder.discard();

    expect(await recorder.finish("q_breathing")).toEqual({ ok: false, reason: "none" });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("recording start and stop failures", () => {
  it("reports a recorder construction failure and closes the microphone", async () => {
    const { stream, stop } = fakeStream();
    const setActive = vi.fn();
    const recorder = new QuestionRecording("q_note", setActive);

    const outcome = await recorder.start(
      webDeps({
        requestMic: async () => stream,
        startTake: () => {
          throw new DOMException("Unsupported format", "NotSupportedError");
        },
      }),
    );

    expect(outcome).toBe("failed");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(setActive).not.toHaveBeenCalled();
  });

  it("treats a missing stream as a microphone denial and a rejected request as a failure", async () => {
    const denied = new QuestionRecording("q_note", vi.fn());
    expect(await denied.start(webDeps({ requestMic: async () => null }))).toBe("mic_denied");

    const rejected = new QuestionRecording("q_note", vi.fn());
    expect(
      await rejected.start(
        webDeps({
          requestMic: async () => {
            throw new DOMException("Not allowed", "NotAllowedError");
          },
        }),
      ),
    ).toBe("failed");
  });

  it("keeps a native start failure a reported failure, not an unhandled rejection", async () => {
    const deleteNative = vi.fn(async () => undefined);
    const recorder = new QuestionRecording("q_note", vi.fn());

    const outcome = await recorder.start(
      webDeps({
        isNative: () => true,
        startNative: async () => {
          throw new Error("microphone_permission_denied");
        },
        deleteNative,
        createSessionId: () => "session-1",
      }),
    );

    expect(outcome).toBe("failed");
    expect(deleteNative).not.toHaveBeenCalled();
  });

  it("reports a failed stop instead of rejecting and still releases the microphone flag", async () => {
    const setActive = vi.fn();
    const recorder = new QuestionRecording("q_note", setActive);
    await recorder.start(
      webDeps({
        startTake: () => ({
          stop: async () => {
            throw new Error("native_recording_empty");
          },
        }),
      }),
    );

    expect(await recorder.finish("q_note")).toEqual({ ok: false, reason: "stop_failed" });
    expect(setActive).toHaveBeenLastCalledWith(false);
  });
});

describe("maximum take duration", () => {
  it("marks the cap reached but still returns the take for Save and review", async () => {
    let remaining: ((ms: number) => void) | undefined;
    const onRemaining = vi.fn();
    const recorder = new QuestionRecording("q_note", vi.fn());
    await recorder.start(
      webDeps({
        onRemaining,
        startTake: (_stream, opts) => {
          remaining = opts.onRemaining;
          return { stop: async () => take() };
        },
      }),
    );

    remaining?.(0);

    expect(onRemaining).toHaveBeenCalledWith(0);
    expect(recorder.capReached).toBe(true);
    const outcome = await recorder.finish("q_note");
    expect(outcome.ok).toBe(true);
  });

  it("says the limit was reached and stops claiming Recording", () => {
    const capped = takeStatusLabel({ recording: false, capReached: true, remainingMs: 0, isHindi: false });
    expect(capped).toContain("Time limit reached");
    expect(capped).toContain("Save answer");
    expect(capped).not.toContain("Recording");

    expect(takeStatusLabel({ recording: true, capReached: false, remainingMs: 45_000, isHindi: false })).toContain("Recording");
    expect(takeStatusLabel({ recording: false, capReached: false, remainingMs: 60_000, isHindi: false })).toBeNull();
  });

  it("uses fixed recovery copy for start and save failures", () => {
    expect(recorderErrorCopy("start", false)).toBe("Recording could not start. Answer with the buttons below.");
    expect(recorderErrorCopy("stop", false)).toBe("The answer could not be saved. Tap Speak to record it again.");
    expect(recorderErrorCopy("start", true)).not.toBe(recorderErrorCopy("start", false));
  });
});

const OPEN_QUESTION: QuestionSpec = { id: "q_note", group: "complaint", answer: "open", order: 1, promptKey: "q.q_note" };
const YES_NO_QUESTION: QuestionSpec = { id: "q_breathing", group: "red_flag", answer: "yes_no", order: 0, promptKey: "q.q_breathing" };

function intakeState(overrides: Partial<IntakeState> = {}): IntakeState {
  return {
    caseId: "10000000-0000-4000-8000-000000000001",
    language: lookupLanguage(bundledRegistry, "en"),
    questions: [OPEN_QUESTION],
    step: { kind: "question", index: 0, phase: "ready" },
    answers: [],
    redFlag: { state: "not_screened", evidence: [] },
    triggered: false,
    micAvailable: true,
    consent: { microphone: true, camera: false, cloud: false },
    queueState: "local_only",
    ...overrides,
  };
}

function markup(state: IntakeState, question: QuestionSpec): string {
  return renderToStaticMarkup(
    <QuestionView state={state} question={question} onEvent={() => undefined} onTake={async () => undefined} />,
  );
}

describe("microphone-denied recovery controls", () => {
  it("offers a real way forward on an open question when speech is unavailable", () => {
    const view = markup(intakeState({ micAvailable: false }), OPEN_QUESTION);

    expect(view).toContain("Next question");
    expect(view).toContain("Tap “Next question” below to continue.");
    expect(view).not.toContain("Speak your answer");
    expect(view).not.toMatch(/<span>Speak<\/span>/);
  });

  it("keeps the voice action when the microphone is available", () => {
    const view = markup(intakeState(), OPEN_QUESTION);

    expect(view).toContain("Speak your answer");
    expect(view).toContain("Next question");
  });

  it("keeps yes/no choices working when speech is unavailable", () => {
    const view = markup(
      intakeState({
        micAvailable: false,
        questions: [YES_NO_QUESTION],
        step: { kind: "question", index: 0, phase: "ready" },
      }),
      YES_NO_QUESTION,
    );

    expect(view).toContain('data-value="yes"');
    expect(view).toContain('data-value="no"');
    expect(view).toContain("Answer with the choices below.");
    expect(view).not.toContain("Next question");
    expect(view).not.toContain("Speak your answer");
  });
});
