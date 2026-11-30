import type { ScreenId } from "../routing";
import { dueState, nextDueTime } from "./model/schedule";
import { listRegisteredReminders } from "./model/create";
export interface DueCall { readonly instruction: import("@sancho/core").ApprovedInstruction; readonly dueAtISO: string; readonly text: string; readonly audio: null; }
export function createReminderRuntime(deps: { readonly now: () => number; readonly screen: () => ScreenId | string; readonly pageVisible: () => boolean; readonly show: (call: DueCall) => void; readonly notify: (dueAtISO: string) => void; readonly intervalMs?: number }): { start(): () => void; check(): void } {
 const shown = new Set<string>(); const check = () => { const now = deps.now(); for (const record of listRegisteredReminders()) { const due = nextDueTime(record.instruction, record.events, now); if (!due || shown.has(due.dueAtISO) || dueState(record.instruction, due.dueAtISO, record.events, now) === "resolved") continue; if (deps.screen() === "emergency") continue; if (deps.pageVisible()) { shown.add(due.dueAtISO); deps.show({ instruction: record.instruction, dueAtISO: due.dueAtISO, text: record.reminderText, audio: null }); } else deps.notify(due.dueAtISO); } };
 return { start() { const timer = window.setInterval(check, deps.intervalMs ?? 15_000); window.addEventListener("visibilitychange", check); return () => { window.clearInterval(timer); window.removeEventListener("visibilitychange", check); }; }, check };
}
