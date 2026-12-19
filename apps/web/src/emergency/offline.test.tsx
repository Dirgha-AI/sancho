import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { EmergencyScreen } from "./EmergencyScreen";
import { reduceIntake, type IntakeState } from "@/intake/machine";

function intakeState(): IntakeState {
  return {
    caseId: "10000000-0000-4000-8000-000000000001",
    language: lookupLanguage(bundledRegistry, "en"),
    questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }],
    step: { kind: "question", index: 0, phase: "ready" },
    answers: [],
    redFlag: { state: "not_screened", evidence: [] },
    triggered: false,
    micAvailable: true,
    consent: { microphone: true, camera: false, cloud: false },
    queueState: "local_only",
  };
}

describe("offline tap yes -> tel:112 emergency path", () => {
  it("tap yes routes synchronously to the emergency step without network or model calls", () => {
    const next = reduceIntake(intakeState(), { type: "choice", value: "yes" });
    expect(next.triggered).toBe(true);
    expect(next.step).toEqual({ kind: "emergency" });
    expect(next.redFlag.state).toBe("triggered");
  });

  it("emergency screen renders a plain tel:112 anchor, never an auto-dial script", () => {
    const markup = renderToStaticMarkup(<EmergencyScreen reason="q_breathing" onBack={() => undefined} />);
    expect(markup).toContain('href="tel:112"');
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain("<script");
    expect(markup).not.toContain("window.location");
  });

  it("spoken unclear stays in clinician review rather than advancing as safe", () => {
    const state: IntakeState = {
      ...intakeState(),
      step: { kind: "question", index: 0, phase: "review" },
      answers: [{ questionId: "q_breathing", value: "spoken", inputMode: "voice", transcriptStatus: "waiting" }],
    };
    const next = reduceIntake(state, {
      type: "transcript",
      questionId: "q_breathing",
      status: "done",
      transcriptOriginal: "synthetic unclear words",
      asrConfidence: null,
    });
    expect(next.step).toEqual({ kind: "question", index: 0, phase: "review" });
    expect(next.redFlag.state).toBe("unclear");
    expect(next.guard?.decision).toBe("clinician_review");
    expect(next.triggered).toBe(false);
  });
});
