import { createApprovedInstruction, type ApprovedInstruction, type CaseRecord, type LanguageEntry } from "@sancho/core";
import { approvalState, type PrescriptionDraft } from "./prescription";
import type { CaseSource } from "./source";

export type ApprovalStep = "idle" | "confirming" | "approving" | "approved";
export type ApprovalEvent = "press_approve" | "dialog_confirm" | "dialog_cancel" | "saved" | "failed";
export function nextApprovalStep(step: ApprovalStep, event: ApprovalEvent): ApprovalStep {
  if (step === "idle" && event === "press_approve") return "confirming";
  if (step === "confirming" && event === "dialog_confirm") return "approving";
  if (step === "confirming" && event === "dialog_cancel") return "idle";
  if (step === "approving" && event === "saved") return "approved";
  if (step === "approving" && event === "failed") return "idle";
  return step;
}

export async function approveCase(input: { caseId: string; draft: PrescriptionDraft; clinicianId: string; now: string; confirmedInDialog: true; registry: readonly LanguageEntry[] }, deps: { source: CaseSource; approveOnGateway: ((caseId: string, body: unknown) => Promise<ApprovedInstruction>) | null; newAuditId: () => string }): Promise<{ record: CaseRecord; instruction: ApprovedInstruction }> {
  const state = approvalState(input.draft, input.registry);
  if (!state.enabled) throw new Error(`incomplete_approval:${[...state.missing, ...state.unconfirmed].join(",")}`);
  const current = await deps.source.get(input.caseId);
  if (current === undefined) throw new Error("case not found");
  const preview = createApprovedInstruction({
    id: input.caseId, clinicianId: input.clinicianId, approvedAtISO: input.now,
    medicineName: input.draft.fields.medicineName.value, strength: input.draft.fields.strength.value,
    dose: input.draft.fields.dose.value, frequency: input.draft.fields.frequency.value, duration: input.draft.fields.duration.value,
    schedule: input.draft.schedule, patientLanguage: input.draft.languageTag, instructionText: input.draft.fields.instructionText.value,
    instructionReview: input.draft.instructionReview, acknowledgedUnreviewed: input.draft.acknowledgedUnreviewed,
  });
  if (!preview.ok) throw new Error(`incomplete_approval:${preview.missing.join(",")}`);
  const instruction = deps.approveOnGateway === null ? preview.value : await deps.approveOnGateway(input.caseId, preview.value);
  const event = { id: deps.newAuditId(), atISO: input.now, actorType: "clinician" as const, actorId: input.clinicianId, action: "approve_instruction", caseId: current.id, metadata: { acknowledged_unreviewed: input.draft.acknowledgedUnreviewed } };
  const { prescriptionId, ...prescriptionFields } = instruction;
  const record: CaseRecord = { ...current, clinicianStatus: "approved", prescriptions: [...current.prescriptions, { id: prescriptionId, ...prescriptionFields }], auditEvents: [...current.auditEvents, event] };
  if (deps.approveOnGateway === null) await deps.source.save(record);
  return { record, instruction };
}
