import { describe, expect, it } from "vitest";
import { lookupLanguage, bundledRegistry } from "@sancho/core";
import { reduceIntake, type IntakeState } from "./machine";
function state(): IntakeState { const language = lookupLanguage(bundledRegistry, "en"); return { caseId: "10000000-0000-4000-8000-000000000001", language, questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }], step: { kind: "question", index: 0, phase: "ready" }, answers: [], redFlag: { state: "not_screened", evidence: [] }, triggered: false, micAvailable: true, consent: { microphone: true, camera: false, cloud: false }, queueState: "local_only" }; }
describe("intake safety reducer", () => { it("enters emergency synchronously for yes", () => { const next = reduceIntake(state(), { type: "choice", value: "yes" }); expect(next.step).toEqual({ kind: "emergency" }); expect(next.triggered).toBe(true); }); it("does not enter emergency for no", () => { const next = reduceIntake(state(), { type: "choice", value: "no" }); expect(["question", "summary"]).toContain(next.step.kind); expect(next.triggered).toBe(false); }); it("opens microphone phase only on Speak or prompt end", () => { const initial = { ...state(), step: { kind: "question" as const, index: 0, phase: "prompting" as const } }; expect(reduceIntake(initial, { type: "promptEnded" }).step).toMatchObject({ phase: "ready" }); expect(reduceIntake(initial, { type: "speak" }).step).toMatchObject({ phase: "recording" }); }); });
describe("intake reducer voice guard (E4-T1 PR-3)", () => {
  function voiceReviewState(consent = { microphone: true, camera: false, cloud: false }): IntakeState {
    return {
      ...state(),
      consent,
      step: { kind: "question", index: 0, phase: "review" },
      answers: [{ questionId: "q_breathing", value: "spoken", inputMode: "voice", transcriptStatus: "waiting" }],
    };
  }
  it("leaves the tap choice path unchanged (no guard record, same advancement)", () => {
    const no = reduceIntake(state(), { type: "choice", value: "no" });
    expect(no.guard).toBeUndefined();
    expect(no.step.kind).toBe("summary");
    expect(no.answers).toEqual([{ questionId: "q_breathing", value: "no", inputMode: "button", transcriptStatus: "none" }]);
    const yes = reduceIntake(state(), { type: "choice", value: "yes" });
    expect(yes.guard).toBeUndefined();
    expect(yes.step).toEqual({ kind: "emergency" });
  });
  it("holds a voice transcript at review under clinician_review (tap-confirmation, never auto-advances)", () => {
    for (const asrConfidence of [null, 0.95]) {
      const next = reduceIntake(voiceReviewState(), { type: "transcript", questionId: "q_breathing", status: "done", transcriptOriginal: "I feel a bit cold today", asrConfidence });
      expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" });
      expect(next.answers[0]).toMatchObject({ transcriptStatus: "done", transcriptOriginal: "I feel a bit cold today" });
      expect(next.triggered).toBe(false);
      expect(next.guard?.command).toBe("answer");
      expect(next.guard?.decision).toBe("clinician_review");
      expect(next.guard?.draft).toBe(false);
    }
  });
  it("routes a triggered screen to emergency before any guard mapping (red-flag wins)", () => {
    const twoQuestions: IntakeState = {
      ...voiceReviewState(),
      questions: [
        { id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" },
        { id: "q_other", group: "red_flag", answer: "yes_no", order: 2, promptKey: "q.q_other" },
      ],
      step: { kind: "question", index: 1, phase: "review" },
      answers: [
        { questionId: "q_breathing", value: "yes", inputMode: "button", transcriptStatus: "none" },
        { questionId: "q_other", value: "spoken", inputMode: "voice", transcriptStatus: "waiting" },
      ],
    };
    const next = reduceIntake(twoQuestions, { type: "transcript", questionId: "q_other", status: "done", transcriptOriginal: "cold", asrConfidence: 0.95 });
    expect(next.step).toEqual({ kind: "emergency" });
    expect(next.triggered).toBe(true);
    expect(next.guard).toBeUndefined();
  });
  it("blocks a voice transcript when microphone consent is off (never accepted as done)", () => {
    const next = reduceIntake(voiceReviewState({ microphone: false, camera: false, cloud: false }), { type: "transcript", questionId: "q_breathing", status: "done", transcriptOriginal: "cold", asrConfidence: 0.95 });
    expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" });
    expect(next.answers[0]?.transcriptStatus).toBe("failed");
    expect(next.guard?.decision).toBe("refuse");
    expect(next.guard?.reasons).toContain("mic_consent_missing_or_declined");
  });
  it("stop exits to summary with a cancel guard record, but a triggered state still routes to emergency", () => {
    const stopped = reduceIntake(state(), { type: "stop" });
    expect(stopped.step).toEqual({ kind: "summary" });
    expect(stopped.guard?.command).toBe("cancel");
    const triggered = reduceIntake({ ...state(), triggered: true, redFlag: { state: "triggered", evidence: [] } }, { type: "stop" });
    expect(triggered.step).toEqual({ kind: "emergency" });
    expect(triggered.triggered).toBe(true);
  });
  it("leaves takeSaved at the existing review hold with no guard record", () => {
    const next = reduceIntake({ ...state(), step: { kind: "question" as const, index: 0, phase: "recording" as const } }, { type: "takeSaved", questionId: "q_breathing", audioBlobId: "blob-1" });
    expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" });
    expect(next.guard).toBeUndefined();
    expect(next.answers[0]).toMatchObject({ inputMode: "voice", value: "spoken" });
  });
});

function reviewState(attempts = 0): IntakeState { return { ...state(), step: { kind: "question", index: 0, phase: "review" }, answers: [{ questionId: "q_breathing", value: "spoken", inputMode: "voice", audioBlobId: "audio-1", transcriptStatus: "done", transcriptOriginal: "mujhe khansi hai", readBackStatus: "pending", readBackAttempts: attempts }] }; }
describe("read-back reducer", () => {
  it("confirming posts the spoken answer and advances", () => { const next = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "confirm" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "confirmed", readBackAttempts: 0 }); expect(next.step.kind).toBe("summary"); });
  it("didn't-catch re-prompts twice, then lands in clinician review with a plain reason", () => {
    const first = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(first.step).toEqual({ kind: "question", index: 0, phase: "recording" });
    expect(first.answers[0]).toMatchObject({ readBackStatus: "pending", readBackAttempts: 1 });
    const retake = reduceIntake(first, { type: "takeSaved", questionId: "q_breathing", audioBlobId: "audio-2" });
    expect(retake.answers[0]).toMatchObject({ readBackAttempts: 1, readBackStatus: "pending", transcriptStatus: "waiting" });
    expect(retake.answers[0]?.transcriptOriginal).toBeUndefined();
    const second = reduceIntake(retake, { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(second.answers[0]).toMatchObject({ readBackAttempts: 2 });
    expect(second.step).toEqual({ kind: "question", index: 0, phase: "recording" });
    const exhausted = reduceIntake({ ...second, step: { kind: "question", index: 0, phase: "review" } }, { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(exhausted.answers[0]).toMatchObject({ readBackStatus: "clinician_review", readBackReason: "didnt_catch_after_retries", readBackAttempts: 2 });
    expect(exhausted.step).toEqual({ kind: "question", index: 0, phase: "review" });
    expect(reduceIntake(exhausted, { type: "continue" }).step.kind).toBe("summary");
  });
  it("not-sure lands in clinician review immediately, keeping the heard words for the clinician", () => { const next = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "unsure" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "clinician_review", readBackReason: "not_sure", transcriptOriginal: "mujhe khansi hai" }); expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" }); });
  it("ignores read-back events for tap answers and outside review", () => { const tap: IntakeState = { ...reviewState(), answers: [{ questionId: "q_breathing", value: "yes", inputMode: "button", transcriptStatus: "none" }] }; expect(reduceIntake(tap, { type: "readBack", questionId: "q_breathing", choice: "confirm" })).toBe(tap); const ready = reviewState(); expect(reduceIntake({ ...ready, step: { kind: "question", index: 0, phase: "ready" } }, { type: "readBack", questionId: "q_breathing", choice: "confirm" })).toMatchObject({ step: { phase: "ready" } }); });
  it("starts every spoken answer pending with zero attempts", () => { const next = reduceIntake(state(), { type: "takeSaved", questionId: "q_breathing", audioBlobId: "audio-1" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "pending", readBackAttempts: 0 }); });
});
function twoQuestionState(overrides: Partial<IntakeState> = {}): IntakeState {
  const base = state();
  return {
    ...base,
    questions: [
      { id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" },
      { id: "q_complaint", group: "complaint", answer: "open", order: 2, promptKey: "q.q_complaint" },
    ],
    step: { kind: "question", index: 1, phase: "ready" },
    consent: { microphone: true, camera: false, cloud: false },
    micAvailable: true,
    ...overrides,
  };
}

describe("tap-only advance (F1) and language persistence (F2)", () => {
  it("continue on an open question records missing and advances (explicit tap, never fabricated spoken)", () => {
    const next = reduceIntake(twoQuestionState(), { type: "continue" });
    expect(next.step).toEqual({ kind: "summary" });
    expect(next.answers).toEqual([expect.objectContaining({ questionId: "q_complaint", value: "missing", inputMode: "button" })]);
    expect(next.triggered).toBe(false);
  });

  it("continue on an open question advances when the mic was explicitly declined (buttons-only)", () => {
    const declined = twoQuestionState({ consent: { microphone: false, camera: true, cloud: true }, micAvailable: false });
    const next = reduceIntake(declined, { type: "continue" });
    // Camera consent granted, so completion continues to the photo step.
    expect(next.step).toEqual({ kind: "photo" });
    expect(next.answers[0]).toMatchObject({ questionId: "q_complaint", value: "missing", inputMode: "button" });
  });

  it("continue on a yes/no question without a tap answer stays put and records missing (didn't-catch, never advances answer-less)", () => {
    const atSafety = twoQuestionState({ step: { kind: "question", index: 0, phase: "ready" } });
    const next = reduceIntake(atSafety, { type: "continue" });
    expect(next.step).toMatchObject({ kind: "question", index: 0 });
    expect(next.answers).toEqual([expect.objectContaining({ questionId: "q_breathing", value: "missing", inputMode: "button" })]);
    expect(next.redFlag.state).not.toBe("negative_by_explicit_answer");
  });

  it("continue during recording does not advance (readback gate: Save answer first)", () => {
    const recording = twoQuestionState({ step: { kind: "question", index: 1, phase: "recording" } });
    expect(reduceIntake(recording, { type: "continue" })).toBe(recording);
  });

  it("continue from review still advances and preserves the spoken answer", () => {
    const reviewed = reduceIntake(twoQuestionState(), { type: "takeSaved", questionId: "q_complaint", audioBlobId: "blob-1" });
    expect(reviewed.step).toMatchObject({ phase: "review" });
    const next = reduceIntake(reviewed, { type: "continue" });
    expect(next.step).toEqual({ kind: "summary" });
    expect(next.answers[0]).toMatchObject({ questionId: "q_complaint", value: "spoken", audioBlobId: "blob-1" });
  });

  it("speak with a declined/unavailable mic stays in the answering phase instead of entering recording", () => {
    const declined = twoQuestionState({ consent: { microphone: false, camera: false, cloud: false }, micAvailable: false });
    const next = reduceIntake(declined, { type: "speak" });
    expect(next.step).toMatchObject({ kind: "question", index: 1, phase: "ready" });
    expect(next.micAvailable).toBe(false);
  });

  it("languageChanged preserves case, answers and progress while switching language", () => {
    const answered = twoQuestionState({ answers: [{ questionId: "q_breathing", value: "no", inputMode: "button", transcriptStatus: "none" }] });
    const hindi = lookupLanguage(bundledRegistry, "hi");
    const next = reduceIntake(answered, { type: "languageChanged", language: hindi });
    expect(next.language.bcp47).toBe("hi");
    expect(next.caseId).toBe(answered.caseId);
    expect(next.answers).toEqual(answered.answers);
    expect(next.step).toEqual(answered.step);
    expect(next.triggered).toBe(false);
  });
});

function reviewState(attempts = 0): IntakeState { return { ...state(), step: { kind: "question", index: 0, phase: "review" }, answers: [{ questionId: "q_breathing", value: "spoken", inputMode: "voice", audioBlobId: "audio-1", transcriptStatus: "done", transcriptOriginal: "mujhe khansi hai", readBackStatus: "pending", readBackAttempts: attempts }] }; }
describe("read-back reducer", () => {
  it("confirming posts the spoken answer and advances", () => { const next = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "confirm" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "confirmed", readBackAttempts: 0 }); expect(next.step.kind).toBe("summary"); });
  it("didn't-catch re-prompts twice, then lands in clinician review with a plain reason", () => {
    const first = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(first.step).toEqual({ kind: "question", index: 0, phase: "recording" });
    expect(first.answers[0]).toMatchObject({ readBackStatus: "pending", readBackAttempts: 1 });
    const retake = reduceIntake(first, { type: "takeSaved", questionId: "q_breathing", audioBlobId: "audio-2" });
    expect(retake.answers[0]).toMatchObject({ readBackAttempts: 1, readBackStatus: "pending", transcriptStatus: "waiting" });
    expect(retake.answers[0]?.transcriptOriginal).toBeUndefined();
    const second = reduceIntake(retake, { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(second.answers[0]).toMatchObject({ readBackAttempts: 2 });
    expect(second.step).toEqual({ kind: "question", index: 0, phase: "recording" });
    const exhausted = reduceIntake({ ...second, step: { kind: "question", index: 0, phase: "review" } }, { type: "readBack", questionId: "q_breathing", choice: "retry" });
    expect(exhausted.answers[0]).toMatchObject({ readBackStatus: "clinician_review", readBackReason: "didnt_catch_after_retries", readBackAttempts: 2 });
    expect(exhausted.step).toEqual({ kind: "question", index: 0, phase: "review" });
    expect(reduceIntake(exhausted, { type: "continue" }).step.kind).toBe("summary");
  });
  it("not-sure lands in clinician review immediately, keeping the heard words for the clinician", () => { const next = reduceIntake(reviewState(), { type: "readBack", questionId: "q_breathing", choice: "unsure" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "clinician_review", readBackReason: "not_sure", transcriptOriginal: "mujhe khansi hai" }); expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" }); });
  it("ignores read-back events for tap answers and outside review", () => { const tap: IntakeState = { ...reviewState(), answers: [{ questionId: "q_breathing", value: "yes", inputMode: "button", transcriptStatus: "none" }] }; expect(reduceIntake(tap, { type: "readBack", questionId: "q_breathing", choice: "confirm" })).toBe(tap); const ready = reviewState(); expect(reduceIntake({ ...ready, step: { kind: "question", index: 0, phase: "ready" } }, { type: "readBack", questionId: "q_breathing", choice: "confirm" })).toMatchObject({ step: { phase: "ready" } }); });
  it("starts every spoken answer pending with zero attempts", () => { const next = reduceIntake(state(), { type: "takeSaved", questionId: "q_breathing", audioBlobId: "audio-1" }); expect(next.answers[0]).toMatchObject({ readBackStatus: "pending", readBackAttempts: 0 }); });
});
