import {
  APPOINTMENT_ACTIVE_STATUSES,
  type AppointmentReminderChannel,
  type AppointmentReminderConfirmation,
  type AppointmentReminderKind,
  type AppointmentReminderPreferences,
  type AppointmentStatus,
} from "./schemas.js";

/**
 * Pure appointment-reminder scheduling (E2-T19 PR-1, core only — no sending).
 *
 * Triggers, all in the patient's local time zone: T-24h, day-of morning
 * (08:00 local on the appointment day), and T-2h. Quiet hours (21:00-07:00
 * local) defer a trigger to the next 07:00, unless that would move it to or
 * past the appointment start — then the original instant is kept (a reminder
 * deferred past the visit is useless; firing in quiet hours beats dropping).
 * The day-of trigger is omitted when 08:00 local is at/after the start, and
 * when it would duplicate T-2h at the same instant.
 *
 * Channels resolve by priority in-app > local notification > external
 * (external only when `externalOptedIn`). PR-1 only *models* the channel;
 * nothing is sent anywhere.
 *
 * Every function is pure: the current instant is always the injected
 * `nowISO` argument (no clock reads in this module). Delivery/confirmation
 * states are plain records owned and persisted by the caller (PR-2); a state
 * matches a schedule entry only when both `kind` and `fireAtISO` agree, so a
 * reschedule (new `fireAtISO`) stale-matches nothing until PR-2 reconciles.
 *
 * Confirmation is ternary (`confirmed` / `didnt_catch` / `unsure`), mirroring
 * the existing response patterns: `confirmed` is terminal, an `unsure`
 * response flags clinic escalation immediately, and *no* response escalates
 * once the day-of trigger is 2h past. A trigger evaluated after its instant
 * (device was off / offline) is due with `missedLate: true` — never dropped.
 */

/** Quiet hours start (local hour, inclusive). */
export const REMINDER_QUIET_START_HOUR = 21;
/** Quiet hours end (local hour, exclusive): deferred triggers fire at this hour. */
export const REMINDER_QUIET_END_HOUR = 7;
/** Day-of morning trigger (local hour). */
export const REMINDER_DAY_OF_MORNING_HOUR = 8;
/** Grace after the day-of trigger before no-confirmation escalates. */
export const REMINDER_NO_CONFIRM_GRACE_MS = 2 * 60 * 60_000;

const MINUTE_MS = 60_000;
const KIND_ORDER: Readonly<Record<AppointmentReminderKind, number>> = {
  t_minus_24h: 0,
  day_of_morning: 1,
  t_minus_2h: 2,
};

/** One scheduled reminder trigger (output of {@link computeReminderSchedule}). */
export interface ScheduledAppointmentReminder {
  readonly kind: AppointmentReminderKind;
  /** Quiet-hours-adjusted fire instant (ISO-8601 UTC). */
  readonly fireAtISO: string;
  readonly channel: AppointmentReminderChannel;
  readonly quietDeferred: boolean;
}

/** Minimal appointment shape the scheduler needs (a full record satisfies it). */
export interface AppointmentReminderInput {
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: AppointmentStatus;
  readonly reminderPreferences?: AppointmentReminderPreferences;
}

/**
 * Caller-persisted delivery/confirmation state for one scheduled trigger
 * (PR-2 owns storage). All transitions are pure functions returning a new
 * record; inputs are never mutated.
 */
export interface AppointmentReminderTriggerState {
  readonly kind: AppointmentReminderKind;
  readonly fireAtISO: string;
  readonly channel: AppointmentReminderChannel;
  /** Set when the reminder actually reached the patient (first delivery wins). */
  readonly deliveredAtISO?: string;
  /** True when delivered after its scheduled instant (missed while offline/off). */
  readonly missedLate?: boolean;
  readonly confirmation?: AppointmentReminderConfirmation;
  /** Instant the current confirmation was recorded. */
  readonly confirmationAtISO?: string;
  /** Set by an `unsure` confirmation (immediate clinic-queue flag). */
  readonly escalationFlaggedAtISO?: string;
}

/** A trigger that is due right now (output of {@link nextReminderDue}). */
export interface DueAppointmentReminder extends ScheduledAppointmentReminder {
  /** True when evaluated strictly after `fireAtISO` — fires late, never dropped. */
  readonly missedLate: boolean;
}

/** Clinic-queue escalation verdict (output of {@link evaluateReminderEscalation}). */
export interface AppointmentReminderEscalation {
  readonly due: boolean;
  readonly reason: "unsure" | "no_confirmation" | null;
  readonly kind: AppointmentReminderKind | null;
  readonly fireAtISO: string | null;
  readonly escalateAtISO: string | null;
}

const NO_ESCALATION: AppointmentReminderEscalation = {
  due: false,
  reason: null,
  kind: null,
  fireAtISO: null,
  escalateAtISO: null,
};

function parseInstant(value: string, label: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`appointment reminders: invalid ${label} instant: ${value}`);
  return ms;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Resolves the delivery channel by priority: in-app unless explicitly
 * disabled, then local notification when enabled, then external only when
 * opted in. The in-app surface always exists, so it is also the fallback
 * when every higher-priority flag is off.
 */
export function resolveReminderChannel(
  preferences: AppointmentReminderPreferences | undefined,
): AppointmentReminderChannel {
  if (preferences?.inApp !== false) return "in_app";
  if (preferences.localNotification === true) return "local_notification";
  if (preferences.externalOptedIn === true) return "external";
  return "in_app";
}

// ---------------------------------------------------------------------------
// Time-zone wall-clock helpers (Intl only; no tz database dependency)
// ---------------------------------------------------------------------------

interface WallTime {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
  readonly hour: number; // 0-23
  readonly minute: number;
  readonly second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    throw new Error(`appointment reminders: invalid patient time zone: ${timeZone}`);
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

function wallPartsAt(timeZone: string, utcMs: number): WallTime {
  const parts = zoneFormatter(timeZone).formatToParts(new Date(utcMs));
  const part = (type: string): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    return value === undefined ? 0 : Number(value);
  };
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour") % 24,
    minute: part("minute"),
    second: part("second"),
  };
}

/** Offset of `timeZone` from UTC at `utcMs`, in minutes (two-probe safe). */
function zoneOffsetMinutes(timeZone: string, utcMs: number): number {
  const wall = wallPartsAt(timeZone, utcMs);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return Math.round((asUtc - utcMs) / MINUTE_MS);
}

/** UTC instant for a wall-clock time in `timeZone` (offset probes converge). */
function wallToInstantMs(timeZone: string, wall: WallTime): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  const firstGuess = naive - zoneOffsetMinutes(timeZone, naive) * MINUTE_MS;
  return naive - zoneOffsetMinutes(timeZone, firstGuess) * MINUTE_MS;
}

function nextWallDay(wall: WallTime): WallTime {
  const next = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + 1));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
    hour: wall.hour,
    minute: wall.minute,
    second: wall.second,
  };
}

/** Moves a quiet-hours instant to the next 07:00 local, unless that is not before the visit. */
function applyQuietHours(
  fireMs: number,
  timeZone: string,
  startsMs: number,
): { readonly fireMs: number; readonly quietDeferred: boolean } {
  const wall = wallPartsAt(timeZone, fireMs);
  if (wall.hour < REMINDER_QUIET_START_HOUR && wall.hour >= REMINDER_QUIET_END_HOUR) {
    return { fireMs, quietDeferred: false };
  }
  const deferredWall: WallTime =
    wall.hour >= REMINDER_QUIET_START_HOUR
      ? { ...nextWallDay(wall), hour: REMINDER_QUIET_END_HOUR, minute: 0, second: 0 }
      : { ...wall, hour: REMINDER_QUIET_END_HOUR, minute: 0, second: 0 };
  const deferredMs = wallToInstantMs(timeZone, deferredWall);
  if (deferredMs >= startsMs) return { fireMs, quietDeferred: false };
  return { fireMs: deferredMs, quietDeferred: true };
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

export interface ComputeReminderScheduleOptions {
  /** Overrides the appointment's own `reminderPreferences` for this computation. */
  readonly channels?: AppointmentReminderPreferences;
}

/**
 * Computes the full reminder schedule for an active appointment in the
 * patient's local time zone. Pure and idempotent: the same
 * `(appointment, timeZone, channels)` always yields the same schedule,
 * whatever `nowISO` is — except that a terminal appointment, or one already
 * ended at `nowISO`, yields no triggers. Past triggers are **kept** (they
 * surface via {@link nextReminderDue} as `missedLate`, never dropped).
 */
export function computeReminderSchedule(
  appointment: AppointmentReminderInput,
  timeZone: string,
  nowISO: string,
  options: ComputeReminderScheduleOptions = {},
): readonly ScheduledAppointmentReminder[] {
  if (!APPOINTMENT_ACTIVE_STATUSES.includes(appointment.status)) return [];
  const startsMs = parseInstant(appointment.startsAt, "startsAt");
  const endsMs = parseInstant(appointment.endsAt, "endsAt");
  const nowMs = parseInstant(nowISO, "now");
  if (nowMs >= endsMs) return [];

  const channel = resolveReminderChannel(options.channels ?? appointment.reminderPreferences);
  const startWall = wallPartsAt(timeZone, startsMs);
  const morningWall: WallTime = {
    year: startWall.year,
    month: startWall.month,
    day: startWall.day,
    hour: REMINDER_DAY_OF_MORNING_HOUR,
    minute: 0,
    second: 0,
  };
  const morningMs = wallToInstantMs(timeZone, morningWall);
  const tMinus2hMs = startsMs - 2 * 60 * MINUTE_MS;

  const raw: readonly { readonly kind: AppointmentReminderKind; readonly fireMs: number }[] = [
    { kind: "t_minus_24h", fireMs: startsMs - 24 * 60 * MINUTE_MS },
    // Day-of morning only when it is strictly before the visit and does not
    // duplicate T-2h at the same instant (T-2h then covers that moment).
    ...(morningMs < startsMs && morningMs !== tMinus2hMs
      ? [{ kind: "day_of_morning" as const, fireMs: morningMs }]
      : []),
    { kind: "t_minus_2h", fireMs: tMinus2hMs },
  ];

  return raw
    .map((entry) => {
      const adjusted = applyQuietHours(entry.fireMs, timeZone, startsMs);
      return {
        kind: entry.kind,
        fireAtISO: toIso(adjusted.fireMs),
        channel,
        quietDeferred: adjusted.quietDeferred,
      };
    })
    .sort((a, b) => a.fireAtISO.localeCompare(b.fireAtISO) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** Fresh pending states for a schedule (PR-2 persists these per trigger). */
export function createReminderTriggerStates(
  schedule: readonly ScheduledAppointmentReminder[],
): readonly AppointmentReminderTriggerState[] {
  return schedule.map((entry) => ({
    kind: entry.kind,
    fireAtISO: entry.fireAtISO,
    channel: entry.channel,
  }));
}

function matchingState(
  states: readonly AppointmentReminderTriggerState[],
  entry: ScheduledAppointmentReminder,
): AppointmentReminderTriggerState | undefined {
  return states.find((state) => state.kind === entry.kind && state.fireAtISO === entry.fireAtISO);
}

/**
 * The earliest trigger due at `nowISO`: scheduled at or before now and not
 * yet delivered/confirmed. Evaluated strictly after its instant it reports
 * `missedLate: true` (device off / offline — fires late, never dropped).
 * Returns `null` when nothing is due.
 */
export function nextReminderDue(
  schedule: readonly ScheduledAppointmentReminder[],
  nowISO: string,
  states: readonly AppointmentReminderTriggerState[],
): DueAppointmentReminder | null {
  const nowMs = parseInstant(nowISO, "now");
  let due: DueAppointmentReminder | null = null;
  for (const entry of schedule) {
    const state = matchingState(states, entry);
    if (state?.deliveredAtISO !== undefined || state?.confirmation !== undefined) continue;
    const fireMs = Date.parse(entry.fireAtISO);
    if (fireMs > nowMs) continue;
    if (due === null || fireMs < Date.parse(due.fireAtISO)) {
      due = { ...entry, missedLate: nowMs > fireMs };
    }
  }
  return due;
}

// ---------------------------------------------------------------------------
// Delivery + confirmation transitions (pure, immutable)
// ---------------------------------------------------------------------------

/**
 * Marks a trigger delivered at `nowISO`. First delivery wins (idempotent
 * re-marking returns the state unchanged). `missedLate` is derived: marking
 * strictly after the scheduled instant (or a state already flagged late,
 * e.g. by a late-fire evaluation in PR-2) stamps `missedLate: true`.
 */
export function markReminderDelivered(
  state: AppointmentReminderTriggerState,
  nowISO: string,
): AppointmentReminderTriggerState {
  const nowMs = parseInstant(nowISO, "now");
  if (state.deliveredAtISO !== undefined) return state;
  const missedLate = state.missedLate === true || nowMs > Date.parse(state.fireAtISO);
  return {
    ...state,
    deliveredAtISO: toIso(nowMs),
    ...(missedLate ? { missedLate: true } : {}),
  };
}

const CONFIRMATIONS: readonly AppointmentReminderConfirmation[] = ["confirmed", "didnt_catch", "unsure"];

/**
 * Records a ternary confirmation at `nowISO` (immutable). `confirmed` is
 * terminal — later responses return the state unchanged. `didnt_catch` and
 * `unsure` may be revised by a later tap (latest wins); an `unsure` response
 * stamps `escalationFlaggedAtISO` on first use (immediate clinic flag).
 * Throws on an unrecognised confirmation value (untrusted persisted input).
 */
export function applyReminderConfirmation(
  state: AppointmentReminderTriggerState,
  confirmation: AppointmentReminderConfirmation,
  nowISO: string,
): AppointmentReminderTriggerState {
  if (!CONFIRMATIONS.includes(confirmation)) {
    throw new Error(`appointment reminders: unknown confirmation: ${String(confirmation)}`);
  }
  const nowMs = parseInstant(nowISO, "now");
  if (state.confirmation === "confirmed") return state;
  return {
    ...state,
    confirmation,
    confirmationAtISO: toIso(nowMs),
    ...(confirmation === "unsure" && state.escalationFlaggedAtISO === undefined
      ? { escalationFlaggedAtISO: toIso(nowMs) }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Escalation evaluation
// ---------------------------------------------------------------------------

/**
 * Decides whether the clinic queue should be flagged at `nowISO`:
 * - any trigger confirmed `unsure` escalates immediately (reason `unsure`);
 * - otherwise, no confirmation on the day-of trigger by its fire time + 2h
 *   escalates (reason `no_confirmation`).
 * A `confirmed` day-of response never escalates on the no-confirm path;
 * `didnt_catch` is a response, so it does not trip the no-confirm timer.
 */
export function evaluateReminderEscalation(
  schedule: readonly ScheduledAppointmentReminder[],
  states: readonly AppointmentReminderTriggerState[],
  nowISO: string,
): AppointmentReminderEscalation {
  const nowMs = parseInstant(nowISO, "now");
  for (const entry of schedule) {
    const state = matchingState(states, entry);
    if (state?.confirmation === "unsure") {
      return {
        due: true,
        reason: "unsure",
        kind: entry.kind,
        fireAtISO: entry.fireAtISO,
        escalateAtISO: state.escalationFlaggedAtISO ?? state.confirmationAtISO ?? toIso(nowMs),
      };
    }
  }
  const dayOf = schedule.find((entry) => entry.kind === "day_of_morning");
  if (dayOf === undefined) return NO_ESCALATION;
  const dayOfState = matchingState(states, dayOf);
  if (dayOfState?.confirmation !== undefined) return NO_ESCALATION;
  const escalateMs = Date.parse(dayOf.fireAtISO) + REMINDER_NO_CONFIRM_GRACE_MS;
  if (nowMs < escalateMs) return NO_ESCALATION;
  return {
    due: true,
    reason: "no_confirmation",
    kind: "day_of_morning",
    fireAtISO: dayOf.fireAtISO,
    escalateAtISO: toIso(escalateMs),
  };
}
