import { describe, expect, it, vi } from "vitest";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { makeConsent, currentConsent, canSendToCloud } from "@/consent/consent";
import { buildCaseRecord } from "./caseBuilder";
import { reduceIntake, type IntakeState } from "./machine";
import { commitTake } from "./commit";

function intakeState(): IntakeState {
  const language = lookupLanguage(bundledRegistry, "en");
  return { caseId: "10000000-0000-4000-8000-000000000001", language, questions: [{ id: "q_breathing", group: "red_flag", answer: "yes_no", order: 1, promptKey: "q.q_breathing" }], step: { kind: "question", index: 0, phase: "ready" }, answers: [], redFlag: { state: "not_screened", evidence: [] }, triggered: false, micAvailable: true, consent: { microphone: true, camera: true, cloud: true, consentId: "10000000-0000-4000-8000-000000000002" }, queueState: "sent", ocrCandidates: [] };
}
describe("WP05 connected intake paths", () => {
  it("persists separate consent records and exposes cloud permission", () => {
    const records = [makeConsent("microphone", true, "en"), makeConsent("cloud_processing", true, "en", "DEMO_MODE")];
    const current = currentConsent(records);
    expect(current.granted.microphone).toBe(true);
    expect(canSendToCloud(current)).toBe(true);
  });
  it("keeps OCR candidates unconfirmed in the case", () => {
    const state = { ...intakeState(), ocrCandidates: [{ id: "10000000-0000-4000-8000-000000000003", sourcePhotoBlobId: "10000000-0000-4000-8000-000000000004", text: "Synthetic tablet", originalLanguage: "en", confirmed: false as const }] };
    expect(buildCaseRecord(state, null).ocrCandidates[0]?.confirmed).toBe(false);
  });
  it("moves to the photo step only when camera consent is present", () => {
    const next = reduceIntake(intakeState(), { type: "choice", value: "no" });
    expect(next.step.kind).toBe("photo");
    const noCamera = { ...intakeState(), consent: { ...intakeState().consent, camera: false } };
    expect(reduceIntake(noCamera, { type: "choice", value: "no" }).step.kind).toBe("summary");
  });
  it("deletes the replaced audio row after the new take is saved", async () => {
    const saveMedia = vi.fn().mockResolvedValue("10000000-0000-4000-8000-000000000005");
    const deleteMedia = vi.fn().mockResolvedValue(undefined);
    const result = await commitTake({ saveMedia, deleteMedia, pending: { add: vi.fn() } }, { caseId: intakeState().caseId, questionId: "q_breathing", kind: "audio", bytes: new Uint8Array([1, 2]), mime: "audio/mp4", record: buildCaseRecord(intakeState(), null), queueState: "sent", previousMediaId: "10000000-0000-4000-8000-000000000006" });
    expect(result.persisted).toBe(true);
    expect(deleteMedia).toHaveBeenCalledWith("10000000-0000-4000-8000-000000000006");
  });
});
