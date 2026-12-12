import { describe, expect, it } from "vitest";
import { lookupLanguage, bundledRegistry } from "@sancho/core";
import { reduceIntake, type IntakeState } from "./machine";
function state(): IntakeState { const language = lookupLanguage(bundledRegistry, "en"); return { caseId: "10000000-0000-4000-8000-000000000001", language, questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }], step: { kind: "question", index: 0, phase: "ready" }, answers: [], redFlag: { state: "not_screened", evidence: [] }, triggered: false, micAvailable: true, consent: { microphone: true, camera: false, cloud: false }, queueState: "local_only" }; }
describe("intake safety reducer", () => { it("enters emergency synchronously for yes", () => { const next = reduceIntake(state(), { type: "choice", value: "yes" }); expect(next.step).toEqual({ kind: "emergency" }); expect(next.triggered).toBe(true); }); it("does not enter emergency for no", () => { const next = reduceIntake(state(), { type: "choice", value: "no" }); expect(["question", "summary"]).toContain(next.step.kind); expect(next.triggered).toBe(false); }); it("opens microphone phase only on Speak or prompt end", () => { const initial = { ...state(), step: { kind: "question" as const, index: 0, phase: "prompting" as const } }; expect(reduceIntake(initial, { type: "promptEnded" }).step).toMatchObject({ phase: "ready" }); expect(reduceIntake(initial, { type: "speak" }).step).toMatchObject({ phase: "recording" }); }); });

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
