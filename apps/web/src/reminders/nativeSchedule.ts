import type { ApprovedInstruction } from "@sancho/core";
import { SanchoAlarms, type ReminderScheduleResult } from "../native/SanchoAlarms";
import { dueTimesBetween } from "./model/schedule";

const SCHEDULE_HORIZON_MS = 366 * 24 * 60 * 60 * 1000;

export interface ReminderScheduleSummary {
  readonly requested: number;
  readonly scheduled: number;
  readonly exact: boolean;
  readonly reason?: string;
}

export async function scheduleApprovedInstruction(
  instruction: ApprovedInstruction,
  deps: {
    readonly now?: () => number;
    readonly schedule?: (id: string, dueAtMs: number) => Promise<ReminderScheduleResult>;
    readonly newId?: () => string;
  } = {},
): Promise<ReminderScheduleSummary> {
  const now = deps.now?.() ?? Date.now();
  const schedule = deps.schedule ?? ((id, dueAtMs) => SanchoAlarms.scheduleReminder(id, dueAtMs));
  const newId = deps.newId ?? (() => `reminder-${crypto.randomUUID()}`);
  const dueTimes = dueTimesBetween(instruction, now, now + SCHEDULE_HORIZON_MS)
    .filter((due) => Date.parse(due.dueAtISO) > now);
  let scheduled = 0;
  let lastReason: string | undefined;
  for (const due of dueTimes) {
    const result = await schedule(newId(), Date.parse(due.dueAtISO));
    if (result.scheduled) scheduled += 1;
    else lastReason = result.reason ?? "reminder_not_scheduled";
    if (!result.scheduled && result.reason === "exact_alarm_permission_required") break;
  }
  return { requested: dueTimes.length, scheduled, exact: scheduled > 0 && scheduled === dueTimes.length, ...(lastReason === undefined ? {} : { reason: lastReason }) };
}
