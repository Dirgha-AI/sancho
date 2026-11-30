import { dueTimes, type ApprovedInstruction } from "@sancho/core";
import { type AdherenceEvent, type DueState, type DueTime } from "./types";
function generated(instruction: ApprovedInstruction, fromMs: number, toMs: number): DueTime[] {
  const start = Math.max(fromMs, Date.parse(instruction.approvedAtISO));
  return dueTimes(instruction.schedule, new Date(start).toISOString(), new Date(toMs).toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone).map((dueAtISO) => ({ instructionId: instruction.prescriptionId, dueAtISO }));
}
function latest(events: readonly AdherenceEvent[], dueAtISO: string): AdherenceEvent | undefined { return events.filter((event) => event.dueAtISO === dueAtISO).sort((a, b) => Date.parse(b.recordedAtISO) - Date.parse(a.recordedAtISO)).at(0); }
export function dueTimesBetween(instruction: ApprovedInstruction, fromMs: number, toMs: number): DueTime[] { return generated(instruction, fromMs, toMs); }
export function dueState(instruction: ApprovedInstruction, dueAtISO: string, events: readonly AdherenceEvent[], nowMs: number): DueState { const event = latest(events, dueAtISO); if (event?.action === "taken" || event?.action === "skipped") return "resolved"; if (event?.action === "snoozed" && event.snoozedUntilISO && Date.parse(event.snoozedUntilISO) > nowMs) return "snoozed"; return Date.parse(dueAtISO) > nowMs ? "upcoming" : Date.parse(dueAtISO) < nowMs ? "missed" : "due"; }
export function missedDueTimes(instruction: ApprovedInstruction, events: readonly AdherenceEvent[], nowMs: number): DueTime[] { return dueTimesBetween(instruction, Date.parse(instruction.approvedAtISO), nowMs).filter((due) => dueState(instruction, due.dueAtISO, events, nowMs) === "missed"); }
export function nextDueTime(instruction: ApprovedInstruction, events: readonly AdherenceEvent[], nowMs: number): DueTime | null { const end = nowMs + 366 * 24 * 60 * 60_000; return dueTimesBetween(instruction, nowMs - 24 * 60 * 60_000, end).find((due) => { const state = dueState(instruction, due.dueAtISO, events, nowMs); return state === "upcoming" || state === "due"; }) ?? null; }
