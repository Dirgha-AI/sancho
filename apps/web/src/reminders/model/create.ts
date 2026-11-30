import { ApprovedInstructionSchema, buildReminder, type ApprovedInstruction, type Reminder } from "@sancho/core";

export type CreateReminderResult = { readonly ok: true; readonly instruction: ApprovedInstruction; readonly reminder: Reminder } | { readonly ok: false; readonly reason: "not_approved" };
export function createReminderFromApproval(input: unknown): CreateReminderResult {
  const parsed = ApprovedInstructionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "not_approved" };
  return { ok: true, instruction: parsed.data, reminder: buildReminder(parsed.data) };
}

const records = new Map<string, StoredReminderRecord>();
interface StoredReminderRecord { readonly instruction: ApprovedInstruction; readonly reminderText: string; readonly events: AdherenceEvent[] }
import type { AdherenceEvent } from "./types";
export function registerApprovedInstruction(input: unknown): CreateReminderResult {
  const result = createReminderFromApproval(input);
  if (result.ok) records.set(result.instruction.prescriptionId, { instruction: result.instruction, reminderText: result.reminder.text, events: [] });
  return result;
}
export function listRegisteredReminders(): readonly StoredReminderRecord[] { return [...records.values()]; }
export function addRegisteredEvent(instructionId: string, event: AdherenceEvent): void { const record = records.get(instructionId); if (record) record.events.push(event); }
