import { createUuidV4 } from "@sancho/core";
import { SNOOZE_MINUTES, type AdherenceAction, type AdherenceEvent } from "./types";
export function createAdherenceEvent(input: { readonly instructionId: string; readonly dueAtISO: string; readonly action: AdherenceAction; readonly nowMs: number }, newId: () => string = createUuidV4): AdherenceEvent {
  return { id: newId(), instructionId: input.instructionId, dueAtISO: input.dueAtISO, action: input.action, recordedAtISO: new Date(input.nowMs).toISOString(), snoozedUntilISO: input.action === "snoozed" ? new Date(input.nowMs + SNOOZE_MINUTES * 60_000).toISOString() : null };
}
