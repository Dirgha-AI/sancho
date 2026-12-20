import { buildReminder, createApprovedInstruction, type ApprovedInstruction, type LanguageEntry, type OcrCandidate, type Reminder } from "@sancho/core";

export type DraftFieldName = "medicineName" | "strength" | "dose" | "frequency" | "duration" | "instructionText";
export interface DraftField { readonly value: string; readonly source: "typed" | "ocr_candidate" | "dictated"; readonly confirmed: boolean }
export interface PrescriptionDraft {
  readonly caseId: string; readonly languageTag: string;
  readonly fields: Readonly<Record<DraftFieldName, DraftField>>;
  readonly schedule: { readonly timesOfDay: readonly string[]; readonly startDate: string; readonly durationDays?: number; readonly untilReview?: true };
  readonly instructionReview: "reviewed" | "machine_draft" | "missing";
  readonly acknowledgedUnreviewed: boolean;
}
const FIELD_NAMES: readonly DraftFieldName[] = ["medicineName", "strength", "dose", "frequency", "duration", "instructionText"];

export function copyOcrCandidate(draft: PrescriptionDraft, field: DraftFieldName, candidate: OcrCandidate): PrescriptionDraft {
  return { ...draft, fields: { ...draft.fields, [field]: { value: candidate.text, source: "ocr_candidate", confirmed: false } } };
}
export function confirmField(draft: PrescriptionDraft, field: DraftFieldName): PrescriptionDraft {
  return { ...draft, fields: { ...draft.fields, [field]: { ...draft.fields[field], confirmed: true } } };
}
export function approvalState(draft: PrescriptionDraft, _registry: readonly LanguageEntry[]) {
  const missing = FIELD_NAMES.filter((name) => draft.fields[name].value.trim() === "");
  const unconfirmed = FIELD_NAMES.filter((name) => draft.fields[name].source !== "typed" && !draft.fields[name].confirmed);
  const needsAcknowledgement = draft.instructionReview !== "reviewed";
  return { enabled: missing.length === 0 && unconfirmed.length === 0 && (!needsAcknowledgement || draft.acknowledgedUnreviewed), missing, unconfirmed, needsAcknowledgement } as const;
}

export function previewReminder(input: { draft: PrescriptionDraft; clinicianId: string; now: string; registry: readonly LanguageEntry[] }): { readonly ok: true; readonly instruction: ApprovedInstruction; readonly reminder: Reminder } | { readonly ok: false; readonly missing: readonly string[] } {
  const state = approvalState(input.draft, input.registry);
  if (!state.enabled) return { ok: false, missing: [...state.missing, ...state.unconfirmed, ...(state.needsAcknowledgement && !input.draft.acknowledgedUnreviewed ? ["acknowledgedUnreviewed"] : [])] };
  const f = input.draft.fields;
  const result = createApprovedInstruction({
    id: input.draft.caseId, clinicianId: input.clinicianId, approvedAtISO: input.now,
    medicineName: f.medicineName.value, strength: f.strength.value, dose: f.dose.value, frequency: f.frequency.value,
    duration: f.duration.value, schedule: input.draft.schedule, patientLanguage: input.draft.languageTag,
    instructionText: f.instructionText.value, instructionReview: input.draft.instructionReview,
    acknowledgedUnreviewed: input.draft.acknowledgedUnreviewed,
  });
  return result.ok ? { ok: true, instruction: result.value, reminder: buildReminder(result.value) } : result;
}
