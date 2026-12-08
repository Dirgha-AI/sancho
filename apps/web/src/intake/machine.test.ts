import { describe, expect, it } from "vitest";
import { lookupLanguage, bundledRegistry } from "@sancho/core";
import { reduceIntake, type IntakeState } from "./machine";
function state(): IntakeState { const language = lookupLanguage(bundledRegistry, "en"); return { caseId: "10000000-0000-4000-8000-000000000001", language, questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }], step: { kind: "question", index: 0, phase: "ready" }, answers: [], redFlag: { state: "not_screened", evidence: [] }, triggered: false, micAvailable: true, consent: { microphone: true, camera: false, cloud: false }, queueState: "local_only" }; }
function twoQuestions(): IntakeState {
  return {
    ...state(),
    questions: [
      { id: "q_breathing", group: "red_flag", answer: "yes_no", order: 0, promptKey: "q.q_breathing" },
      { id: "q_note", group: "complaint", answer: "open", order: 1, promptKey: "q.q_note" },
    ],
  };
}

describe("intake safety reducer", () => { it("enters emergency synchronously for yes", () => { const next = reduceIntake(state(), { type: "choice", value: "yes" }); expect(next.step).toEqual({ kind: "emergency" }); expect(next.triggered).toBe(true); }); it("does not enter emergency for no", () => { const next = reduceIntake(state(), { type: "choice", value: "no" }); expect(["question", "summary"]).toContain(next.step.kind); expect(next.triggered).toBe(false); }); it("opens microphone phase only on Speak or prompt end", () => { const initial = { ...state(), step: { kind: "question" as const, index: 0, phase: "prompting" as const } }; expect(reduceIntake(initial, { type: "promptEnded" }).step).toMatchObject({ phase: "ready" }); expect(reduceIntake(initial, { type: "speak" }).step).toMatchObject({ phase: "recording" }); }); });

describe("prompt audio readiness", () => {
  it("moves an unavailable prompt to ready without claiming it was read", () => {
    const initial = { ...state(), step: { kind: "question" as const, index: 0, phase: "prompting" as const } };
    const next = reduceIntake(initial, { type: "promptUnavailable" });
    expect(next.step).toMatchObject({ kind: "question", index: 0, phase: "ready" });
  });
});

describe("recording recovery", () => {
  it("does not enter recording when the microphone is unavailable", () => {
    const initial = { ...state(), micAvailable: false, step: { kind: "question" as const, index: 0, phase: "ready" as const } };
    expect(reduceIntake(initial, { type: "speak" }).step).toMatchObject({ phase: "ready" });
  });

  it("leaves recording honestly when the microphone is denied", () => {
    const initial = { ...twoQuestions(), step: { kind: "question" as const, index: 1, phase: "recording" as const } };
    const next = reduceIntake(initial, { type: "micUnavailable" });
    expect(next.micAvailable).toBe(false);
    expect(next.step).toMatchObject({ kind: "question", index: 1, phase: "ready" });
  });

  it("resets a failed recording to ready without claiming the microphone was denied", () => {
    const initial = { ...twoQuestions(), step: { kind: "question" as const, index: 1, phase: "recording" as const } };
    const next = reduceIntake(initial, { type: "recordingFailed" });
    expect(next.micAvailable).toBe(true);
    expect(next.step).toMatchObject({ kind: "question", index: 1, phase: "ready" });
  });

  it("lets an open question be skipped from ready, recording, or review", () => {
    const onOpen = { ...twoQuestions(), step: { kind: "question" as const, index: 1, phase: "ready" as const } };
    expect(reduceIntake(onOpen, { type: "continue" }).step).toEqual({ kind: "summary" });
    expect(reduceIntake({ ...onOpen, step: { kind: "question" as const, index: 1, phase: "recording" as const } }, { type: "continue" }).step).toEqual({ kind: "summary" });
    expect(reduceIntake({ ...onOpen, step: { kind: "question" as const, index: 1, phase: "review" as const } }, { type: "continue" }).step).toEqual({ kind: "summary" });
  });

  it("keeps yes/no choices authoritative when voice is unavailable", () => {
    const onYesNo = { ...twoQuestions(), micAvailable: false, step: { kind: "question" as const, index: 0, phase: "ready" as const } };
    expect(reduceIntake(onYesNo, { type: "continue" }).step).toEqual(onYesNo.step);
  });
});
