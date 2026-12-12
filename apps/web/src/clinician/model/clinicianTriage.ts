/**
 * Pure inbox triage for the clinician voice inbox (PR1).
 *
 * Groups review-pending cases into emergency, unclear, and routine sets,
 * oldest first within each set, and derives the glance counts pill.
 * Counts are plain numbers only; this module contains no rate formatting.
 */

export interface TriageCaseLike {
  readonly id: string;
  readonly createdAtISO?: string;
  readonly redFlagState?: string;
  /** When present, only "needs_review" cases belong in the inbox. */
  readonly clinicianStatus?: string;
  /** Explicit emergency-path flag set upstream, independent of redFlagState. */
  readonly emergency?: boolean;
  readonly emergencyRouted?: boolean;
}

export interface TriageGroups<T> {
  readonly emergency: readonly T[];
  readonly unclear: readonly T[];
  readonly routine: readonly T[];
}

export interface CountsPill {
  readonly emergency: number;
  readonly unclear: number;
  readonly routine: number;
  readonly total: number;
}

/** True when the case belongs on the emergency path. */
export function isEmergencyCase(caseLike: TriageCaseLike): boolean {
  return (
    caseLike.emergency === true ||
    caseLike.emergencyRouted === true ||
    caseLike.redFlagState === "triggered"
  );
}

function isInboxCase(caseLike: TriageCaseLike): boolean {
  return caseLike.clinicianStatus === undefined || caseLike.clinicianStatus === "needs_review";
}

function oldestFirst<T extends TriageCaseLike>(a: T, b: T): number {
  const byDate = (a.createdAtISO ?? "").localeCompare(b.createdAtISO ?? "");
  return byDate !== 0 ? byDate : a.id.localeCompare(b.id);
}

/**
 * Groups cases into emergency, unclear, and routine sets.
 * Emergency wins over unclear when both apply. Within each set the
 * order is oldest first, with the case id as a deterministic tie-break.
 */
export function groupCases<T extends TriageCaseLike>(
  cases: readonly T[],
): TriageGroups<T> {
  const emergency: T[] = [];
  const unclear: T[] = [];
  const routine: T[] = [];
  for (const caseLike of cases) {
    if (!isInboxCase(caseLike)) continue;
    if (isEmergencyCase(caseLike)) emergency.push(caseLike);
    else if (caseLike.redFlagState === "unclear") unclear.push(caseLike);
    else routine.push(caseLike);
  }
  emergency.sort(oldestFirst);
  unclear.sort(oldestFirst);
  routine.sort(oldestFirst);
  return { emergency, unclear, routine };
}

/** Glance counts for the inbox pill, derived from the groups themselves. */
export function countsPill(groups: TriageGroups<unknown>): CountsPill {
  const emergency = groups.emergency.length;
  const unclear = groups.unclear.length;
  const routine = groups.routine.length;
  return { emergency, unclear, routine, total: emergency + unclear + routine };
}
