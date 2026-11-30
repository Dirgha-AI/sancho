import type { ApprovedInstruction } from "@sancho/core";

export type AdherenceAction = "taken" | "snoozed" | "skipped";
export interface AdherenceEvent { readonly id: string; readonly instructionId: string; readonly dueAtISO: string; readonly action: AdherenceAction; readonly recordedAtISO: string; readonly snoozedUntilISO: string | null; }
export interface DueTime { readonly instructionId: string; readonly dueAtISO: string; }
export type DueState = "upcoming" | "due" | "snoozed" | "resolved" | "missed";
export const SNOOZE_MINUTES = 10;
export interface ReminderRecord { readonly instruction: ApprovedInstruction; readonly reminderText: string; readonly events: readonly AdherenceEvent[]; }
