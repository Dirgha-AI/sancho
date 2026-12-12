import { describe, expect, it } from "vitest";
import { lookupLanguage, bundledRegistry } from "@sancho/core";
import { reduceIntake, type IntakeState } from "./machine";
function state(): IntakeState { const language = lookupLanguage(bundledRegistry, "en"); return { caseId: "10000000-0000-4000-8000-000000000001", language, questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }], step: { kind: "question", index: 0, phase: "ready" }, answers: [], redFlag: { state: "not_screened", evidence: [] }, triggered: false, micAvailable: true, consent: { microphone: true, camera: false, cloud: false }, queueState: "local_only" }; }
describe("intake safety reducer", () => { it("enters emergency synchronously for yes", () => { const next = reduceIntake(state(), { type: "choice", value: "yes" }); expect(next.step).toEqual({ kind: "emergency" }); expect(next.triggered).toBe(true); }); it("does not enter emergency for no", () => { const next = reduceIntake(state(), { type: "choice", value: "no" }); expect(["question", "summary"]).toContain(next.step.kind); expect(next.triggered).toBe(false); }); it("opens microphone phase only on Speak or prompt end", () => { const initial = { ...state(), step: { kind: "question" as const, index: 0, phase: "prompting" as const } }; expect(reduceIntake(initial, { type: "promptEnded" }).step).toMatchObject({ phase: "ready" }); expect(reduceIntake(initial, { type: "speak" }).step).toMatchObject({ phase: "recording" }); }); });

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
