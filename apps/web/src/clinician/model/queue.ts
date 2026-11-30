import { compileBrief, type CaseRecord, type RedFlagState } from "@sancho/core";

export interface QueueItem {
  readonly id: string;
  readonly languageTag: string;
  readonly redFlagState: RedFlagState;
  readonly createdAtISO: string;
  readonly unknownCount: number;
}

function requiredKeys(record: CaseRecord): readonly string[] {
  const value = (record as unknown as { requiredKeys?: unknown }).requiredKeys;
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
}

export function toQueueItems(cases: readonly CaseRecord[]): QueueItem[] {
  return cases
    .filter((record) => record.clinicianStatus === "needs_review")
    .map((record) => ({
      id: record.id,
      languageTag: record.languageDetected ?? record.languagesSpoken[0] ?? "und",
      redFlagState: record.redFlagState,
      createdAtISO: record.createdAtISO,
      unknownCount: compileBrief(record, requiredKeys(record)).unknowns.length,
    }));
}

function priority(state: RedFlagState): number {
  return state === "triggered" ? 0 : state === "unclear" ? 1 : 2;
}

export function sortQueue(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => priority(a.redFlagState) - priority(b.redFlagState) || a.createdAtISO.localeCompare(b.createdAtISO));
}

export function ageHours(createdAtISO: string, now: Date): number {
  return Math.max(0, Math.round((now.getTime() - Date.parse(createdAtISO)) / 3_600_000));
}
