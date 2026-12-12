import type { AppointmentRecordV1, AppointmentStatus } from "./api";
import {
  cancelAppointment,
  rescheduleAppointment,
  slotMinutes,
  SYNTHETIC_DOCTOR_NAME,
  toLocalDateISO,
  type ClinicAppointment,
} from "./store";

/**
 * Pure two-way Google Calendar sync engine for Sancho appointments (PR-6a, dark).
 *
 * This module has no I/O: it maps between local appointment records and Google
 * Calendar event resources and plans a sync (`planSync`) from a local list, a
 * remote event list, and the last-synced state. The fetch/OAuth/token code and
 * the effectful runner live in `./googleCalendar`; the runner executes a plan.
 *
 * Idempotency: every event Sancho creates carries the appointment id in the
 * private extended property `sanchoAppointmentId` (plus `sanchoUpdatedAt`, the
 * local `updatedAt` at push time). Matching on later syncs prefers that
 * property, then the stored link (`SyncState.links`), so a retried push
 * updates the existing event instead of duplicating it. Google offers no
 * idempotency key on insert, so an insert whose response is lost can still
 * duplicate once; the next pull sees both copies via the extended property
 * and `planSync` deletes the older duplicate (see `deleteDuplicateRemote`).
 * Events without the Sancho extended property (the user's own calendar
 * entries) are ignored — never imported, updated, or deleted.
 *
 * Conflict policy: last-write-wins by updated timestamp. When BOTH sides
 * changed since the last successful sync and their payloads differ, the plan
 * also carries a typed `SyncConflict` naming the winner and both versions, so
 * the UI can surface it instead of silently discarding the loser. A cancelled
 * Google event is a tombstone: a local edit newer than the cancellation wins
 * by recreating the event (new insert, same extended property); see the
 * limitation note on `planSync`.
 *
 * `.ics` remains the fallback (`./ics`): sync here is opt-in per user consent
 * and must never become a prerequisite for the local vault list.
 */

/** Extended-property key carrying the Sancho appointment id on Google events. */
export const SANCHO_APPOINTMENT_EXTENDED_KEY = "sanchoAppointmentId";
/** Extended-property key carrying the local `updatedAt` captured at push time. */
export const SANCHO_UPDATED_EXTENDED_KEY = "sanchoUpdatedAt";

// ---------------------------------------------------------------------------
// Google Calendar event resource (subset used by this engine)
// ---------------------------------------------------------------------------

export interface GoogleEventTimePoint {
  /** RFC 3339 date-time, e.g. `2026-12-20T10:00:00+05:30` or trailing `Z`. */
  readonly dateTime?: string;
  /** All-day date `YYYY-MM-DD` (never produced by Sancho; read for robustness). */
  readonly date?: string;
  readonly timeZone?: string;
}

export interface GoogleCalendarEventResource {
  readonly id?: string;
  /** `confirmed` (default), `tentative`, or `cancelled` for tombstones. */
  readonly status?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
  readonly start?: GoogleEventTimePoint;
  readonly end?: GoogleEventTimePoint;
  /** RFC 3339 last-modified timestamp assigned by Google. */
  readonly updated?: string;
  readonly extendedProperties?: {
    readonly private?: Readonly<Record<string, string>>;
    readonly shared?: Readonly<Record<string, string>>;
  };
}

export interface GoogleEventsListPage {
  readonly items?: readonly GoogleCalendarEventResource[];
  readonly nextPageToken?: string;
  readonly nextSyncToken?: string;
}

// ---------------------------------------------------------------------------
// Sync state and patches
// ---------------------------------------------------------------------------

/**
 * Tenant/subject/calendar identity a Google connection belongs to. Stamped
 * inside the sealed vault payloads (never in row ids); a mismatch with the
 * current session means "treat as disconnected, make no Google calls"
 * (design §3.3.4 — one connection per tenant/subject/device).
 */
export interface GoogleConnectionContext {
  readonly tenantId: string;
  readonly subjectId: string;
  readonly calendarId: string;
}

/** One remembered local↔remote pairing and the timestamps seen at last sync. */
export interface SyncLink {
  readonly googleEventId: string;
  /** Local `updatedAt` at the last successful sync of this pair. */
  readonly localUpdatedAt: string;
  /** Remote `updated` at the last successful sync of this pair. */
  readonly remoteUpdatedAt: string;
}

export interface SyncState {
  readonly links: Readonly<Record<string, SyncLink>>;
  /** Google incremental-sync token from the last completed pull. */
  readonly syncToken?: string;
  /**
   * Connection identity this state belongs to (PR-6a context guard). Absent
   * on legacy/private rows: a vault opened with an expected context treats
   * context-less state as belonging to nobody (forced reconnect, never
   * cross-context migration).
   */
  readonly context?: GoogleConnectionContext;
}

export const EMPTY_SYNC_STATE: SyncState = { links: {} };

/**
 * An instruction to change the LOCAL list from a remote change. The caller
 * applies it with its own persistence (`applySyncPatchToClinicAppointments`
 * for the vault list, or record merge for the API list). `updatedAt` is the
 * remote `updated` timestamp; callers should stamp it as the local
 * `updatedAt` so the next plan sees a clean baseline.
 */
export interface SyncLocalPatch {
  readonly id: string;
  readonly googleEventId: string;
  readonly action: "upsert" | "cancel";
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly updatedAt: string;
  readonly summary?: string;
  readonly location?: string;
  readonly description?: string;
  /** False when the id has no local record (remote-only Sancho event). */
  readonly knownLocally: boolean;
}

export interface SyncConflict {
  readonly id: string;
  readonly googleEventId: string;
  readonly winner: "local" | "remote";
  readonly localUpdatedAt: string;
  readonly remoteUpdatedAt: string;
  readonly local: AppointmentRecordV1;
  readonly remote: SyncLocalPatch;
}

export interface SyncPlanUpdate {
  readonly appointment: AppointmentRecordV1;
  readonly googleEventId: string;
}

export interface SyncPlanDelete {
  readonly id: string;
  readonly googleEventId: string;
}

export interface SyncPlan {
  /** Local records with no remote counterpart: insert them. */
  readonly create: readonly AppointmentRecordV1[];
  /** Local records changed since baseline: PATCH the linked remote event. */
  readonly update: readonly SyncPlanUpdate[];
  /** Locally cancelled appointments whose remote event must be deleted. */
  readonly deleteRemote: readonly SyncPlanDelete[];
  /** Extra remote copies for one appointment (dedupe): DELETE these. */
  readonly deleteDuplicateRemote: readonly SyncPlanDelete[];
  /** Remote changes to apply locally (remote won, or only remote changed). */
  readonly applyLocal: readonly SyncLocalPatch[];
  /** Both sides changed divergently; winner already reflected in the lists above. */
  readonly conflicts: readonly SyncConflict[];
  readonly unchangedIds: readonly string[];
}

export interface PlanSyncOptions {
  /**
   * True when `remoteEvents` is a complete listing (no syncToken). A linked
   * event missing from a COMPLETE list was deleted remotely; missing from an
   * incremental delta list only means "unchanged".
   */
  readonly remoteIsComplete?: boolean;
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

/** Millisecond timestamp for an ISO/RFC3339 string; 0 when unparseable (sorts oldest). */
export function timestampMs(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function eventTimeToIso(point: GoogleEventTimePoint | undefined): string | undefined {
  if (!point) return undefined;
  if (typeof point.dateTime === "string" && point.dateTime.length > 0) {
    const parsed = Date.parse(point.dateTime);
    return Number.isNaN(parsed) ? point.dateTime : new Date(parsed).toISOString();
  }
  if (typeof point.date === "string" && point.date.length > 0) {
    return `${point.date}T00:00:00.000Z`;
  }
  return undefined;
}

/** The Sancho appointment id carried by a Google event, if any. */
export function googleEventAppointmentId(event: GoogleCalendarEventResource): string | undefined {
  const value = event.extendedProperties?.private?.[SANCHO_APPOINTMENT_EXTENDED_KEY];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isCancelledStatus(status: string | undefined): boolean {
  return status === "cancelled";
}

function localIsCancelled(record: AppointmentRecordV1): boolean {
  return record.status === "cancelled";
}

/** True when the remote event already reflects the local record (instants + cancel state). */
export function remoteMatchesLocal(
  record: AppointmentRecordV1,
  event: GoogleCalendarEventResource,
): boolean {
  if (isCancelledStatus(event.status) || localIsCancelled(record)) {
    return isCancelledStatus(event.status) && localIsCancelled(record);
  }
  const start = eventTimeToIso(event.start);
  const end = eventTimeToIso(event.end);
  return (
    start !== undefined &&
    end !== undefined &&
    timestampMs(start) === timestampMs(record.startsAt) &&
    timestampMs(end) === timestampMs(record.endsAt)
  );
}

// ---------------------------------------------------------------------------
// Mapping: local record -> Google event, Google event -> local patch
// ---------------------------------------------------------------------------

export interface AppointmentToGoogleEventOptions {
  readonly summary?: string;
  readonly location?: string;
  readonly description?: string;
  readonly timeZone?: string;
}

export function defaultAppointmentSummary(record: AppointmentRecordV1): string {
  return record.serviceType ? `Clinic Appointment · ${record.serviceType}` : "Clinic Appointment";
}

/** Insert/update body for a local record. Never carries a Google id (insert assigns one). */
export function appointmentToGoogleEvent(
  record: AppointmentRecordV1,
  options: AppointmentToGoogleEventOptions = {},
): GoogleCalendarEventResource {
  const timeZonePart = options.timeZone ? { timeZone: options.timeZone } : {};
  return {
    summary: options.summary ?? defaultAppointmentSummary(record),
    ...(options.description !== undefined ? { description: options.description } : {}),
    ...(options.location !== undefined ? { location: options.location } : {}),
    status: localIsCancelled(record) ? "cancelled" : "confirmed",
    start: { dateTime: record.startsAt, ...timeZonePart },
    end: { dateTime: record.endsAt, ...timeZonePart },
    extendedProperties: {
      private: {
        [SANCHO_APPOINTMENT_EXTENDED_KEY]: record.id,
        [SANCHO_UPDATED_EXTENDED_KEY]: record.updatedAt,
      },
    },
  };
}

/** Local patch for one remote event, or null when it is not a Sancho event or is unusable. */
export function googleEventToSyncPatch(
  event: GoogleCalendarEventResource,
  knownLocally = true,
): SyncLocalPatch | null {
  const id = googleEventAppointmentId(event);
  const googleEventId = event.id;
  if (id === undefined || googleEventId === undefined || googleEventId.length === 0) return null;
  const updatedAt = event.updated ?? "";
  if (isCancelledStatus(event.status)) {
    return { id, googleEventId, action: "cancel", updatedAt, knownLocally };
  }
  const startsAt = eventTimeToIso(event.start);
  if (startsAt === undefined) return null;
  return {
    id,
    googleEventId,
    action: "upsert",
    startsAt,
    endsAt: eventTimeToIso(event.end) ?? startsAt,
    updatedAt,
    ...(event.summary !== undefined ? { summary: event.summary } : {}),
    ...(event.location !== undefined ? { location: event.location } : {}),
    ...(event.description !== undefined ? { description: event.description } : {}),
    knownLocally,
  };
}

// ---------------------------------------------------------------------------
// ClinicAppointment (vault list) adapters — the vault shape has no instants
// or updatedAt, so callers supply updatedAt (see googleCalendar.ts hook).
// ---------------------------------------------------------------------------

export interface ClinicToSyncRecordOptions {
  /** Local updated timestamp for LWW comparisons; the vault rows carry none. */
  readonly updatedAt: string;
  readonly durationMinutes?: number;
  readonly tenantId?: string;
  readonly patientSubjectId?: string;
}

const CLINIC_STATUS_MAP: Readonly<Record<string, AppointmentStatus>> = {
  booked: "scheduled",
  cancelled: "cancelled",
  completed: "completed",
};

/** Vault appointment -> sync record. Start is the local wall-clock slot (browser TZ). */
export function clinicAppointmentToSyncRecord(
  appointment: ClinicAppointment,
  options: ClinicToSyncRecordOptions,
): AppointmentRecordV1 {
  const [yearText, monthText, dayText] = appointment.dateISO.split("-");
  const minutes = slotMinutes(appointment.timeSlot);
  const safeMinutes = Number.isFinite(minutes) ? minutes : 11 * 60;
  const start = new Date(
    Number(yearText) || 2026,
    (Number(monthText) || 1) - 1,
    Number(dayText) || 1,
    Math.floor(safeMinutes / 60),
    safeMinutes % 60,
    0,
    0,
  );
  const end = new Date(start.getTime() + (options.durationMinutes ?? 30) * 60_000);
  return {
    id: appointment.id,
    tenantId: options.tenantId ?? "local",
    patientSubjectId: options.patientSubjectId ?? "local-patient",
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    status: CLINIC_STATUS_MAP[appointment.status ?? "booked"] ?? "scheduled",
    source: appointment.mode === "voice" ? "voice" : "api",
    createdBy: options.patientSubjectId ?? "local-patient",
    createdAt: options.updatedAt,
    updatedAt: options.updatedAt,
    serviceType: appointment.doctorName,
    department: appointment.locationEn,
  };
}

export function clinicAppointmentSummary(appointment: ClinicAppointment): string {
  const visitKind = appointment.mode === "voice" ? "Voice / Video Consult" : "Clinic Visit";
  return `${visitKind} · ${appointment.doctorName}`;
}

/** Insert/update body for a vault appointment, mirroring the `.ics` summary/location wording. */
export function clinicAppointmentToGoogleEvent(
  appointment: ClinicAppointment,
  options: ClinicToSyncRecordOptions & AppointmentToGoogleEventOptions = { updatedAt: "" },
): GoogleCalendarEventResource {
  const record = clinicAppointmentToSyncRecord(appointment, options);
  return appointmentToGoogleEvent(record, {
    summary: options.summary ?? clinicAppointmentSummary(appointment),
    location: options.location ?? appointment.locationEn,
    description:
      options.description ??
      "Scheduled via Sancho. Your voice brief stays linked for clinician review before the visit.",
    ...(options.timeZone !== undefined ? { timeZone: options.timeZone } : {}),
  });
}

function formatSlotLabel(date: Date): string {
  const rawHour = date.getHours();
  const meridiem = rawHour >= 12 ? "PM" : "AM";
  const hour12 = rawHour % 12 === 0 ? 12 : rawHour % 12;
  return `${String(hour12).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")} ${meridiem}`;
}

/**
 * Applies one remote patch to the vault list using the existing pure store
 * helpers. Unknown-id upserts synthesize a clinic row (doctor parsed from the
 * summary suffix after `·`, falling back to the whole summary); cancels of
 * unknown ids stay unknown (a later local record, if any, reconciles).
 */
export function applySyncPatchToClinicAppointments(
  list: readonly ClinicAppointment[],
  patch: SyncLocalPatch,
): readonly ClinicAppointment[] {
  if (patch.action === "cancel") {
    return cancelAppointment(list, patch.id);
  }
  if (patch.startsAt === undefined) return list;
  const start = new Date(patch.startsAt);
  if (Number.isNaN(start.getTime())) return list;
  const dateISO = toLocalDateISO(start);
  const timeSlot = formatSlotLabel(start);
  const known = list.some((item) => item.id === patch.id);
  if (known) {
    return rescheduleAppointment(list, patch.id, { dateISO, timeSlot });
  }
  // Fallback name is the labelled synthetic fixture (demo surfaces only);
  // live Settings sanitises it via `sanitizeAppointmentForLive` before sync.
  const doctorName = patch.summary?.split("·").at(-1)?.trim() || patch.summary || SYNTHETIC_DOCTOR_NAME;
  const synthesized: ClinicAppointment = {
    id: patch.id,
    dateISO,
    timeSlot,
    doctorName,
    locationEn: patch.location ?? "Sitapur Primary Health Centre",
    locationHi: patch.location ?? "Sitapur Primary Health Centre",
    mode: "clinic",
    status: "booked",
  };
  return [...list, synthesized];
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

function pickPrimaryEvent(
  candidates: readonly GoogleCalendarEventResource[],
  linkedGoogleEventId: string | undefined,
): GoogleCalendarEventResource | undefined {
  if (candidates.length === 0) return undefined;
  if (linkedGoogleEventId !== undefined) {
    const linked = candidates.find((event) => event.id === linkedGoogleEventId);
    if (linked) return linked;
  }
  return [...candidates].sort(
    (a, b) => timestampMs(b.updated) - timestampMs(a.updated) || (a.id ?? "").localeCompare(b.id ?? ""),
  )[0];
}

function compareUpdated(a: string, b: string): number {
  const diff = timestampMs(a) - timestampMs(b);
  if (diff !== 0) return diff;
  return a.localeCompare(b);
}

/**
 * Plans one sync round. Pure: same inputs -> same plan.
 *
 * LIMITATION (cancel vs later local edit): a Google cancellation tombstone
 * cannot be un-cancelled, so when the local side wins over a tombstone the
 * plan inserts a fresh event carrying the same `sanchoAppointmentId`. The
 * tombstone remains until Google expires it; the next pull's dedupe (same
 * extended property, newer `updated` wins) keeps the live copy.
 */
export function planSync(
  local: readonly AppointmentRecordV1[],
  remoteEvents: readonly GoogleCalendarEventResource[],
  state: SyncState,
  options: PlanSyncOptions = {},
): SyncPlan {
  const create: AppointmentRecordV1[] = [];
  const update: SyncPlanUpdate[] = [];
  const deleteRemote: SyncPlanDelete[] = [];
  const deleteDuplicateRemote: SyncPlanDelete[] = [];
  const applyLocal: SyncLocalPatch[] = [];
  const conflicts: SyncConflict[] = [];
  const unchangedIds: string[] = [];

  const localById = new Map<string, AppointmentRecordV1>();
  for (const record of local) {
    if (record && typeof record.id === "string" && record.id.length > 0) localById.set(record.id, record);
  }

  const remoteBySanchoId = new Map<string, GoogleCalendarEventResource[]>();
  const remoteByGoogleId = new Map<string, GoogleCalendarEventResource>();
  for (const event of remoteEvents) {
    if (event.id) remoteByGoogleId.set(event.id, event);
    const sanchoId = googleEventAppointmentId(event);
    if (sanchoId !== undefined) {
      const group = remoteBySanchoId.get(sanchoId) ?? [];
      group.push(event);
      remoteBySanchoId.set(sanchoId, group);
    }
  }

  const markDuplicates = (sanchoId: string, candidates: readonly GoogleCalendarEventResource[], primary: GoogleCalendarEventResource | undefined): void => {
    for (const candidate of candidates) {
      if (candidate !== primary && candidate.id) {
        deleteDuplicateRemote.push({ id: sanchoId, googleEventId: candidate.id });
      }
    }
  };

  for (const [id, record] of localById) {
    const link = state.links[id];
    const candidates = remoteBySanchoId.get(id) ?? [];
    let primary = pickPrimaryEvent(candidates, link?.googleEventId);
    if (!primary && link) {
      primary = remoteByGoogleId.get(link.googleEventId);
    }
    markDuplicates(id, candidates, primary);

    const localCancelled = localIsCancelled(record);
    const localChanged = !link || compareUpdated(record.updatedAt, link.localUpdatedAt) > 0;

    if (!primary) {
      if (link && options.remoteIsComplete === true) {
        // Linked event absent from a complete listing: deleted remotely.
        if (localChanged && !localCancelled) {
          create.push(record);
        } else if (!localCancelled) {
          applyLocal.push({
            id,
            googleEventId: link.googleEventId,
            action: "cancel",
            updatedAt: record.updatedAt,
            knownLocally: true,
          });
        }
        continue;
      }
      if (link) {
        // Incremental silence means unchanged; only a local edit pushes an update.
        if (localChanged && !localCancelled) {
          update.push({ appointment: record, googleEventId: link.googleEventId });
        } else {
          unchangedIds.push(id);
        }
        continue;
      }
      if (!localCancelled) create.push(record);
      continue;
    }

    const googleEventId = primary.id ?? link?.googleEventId ?? "";
    const remoteUpdated = primary.updated ?? "";
    const remoteTombstone = isCancelledStatus(primary.status);

    if (localCancelled && !remoteTombstone) {
      if (googleEventId) deleteRemote.push({ id, googleEventId });
      continue;
    }
    if (localCancelled && remoteTombstone) {
      unchangedIds.push(id);
      continue;
    }

    const equal = remoteMatchesLocal(record, primary);
    if (equal && !remoteTombstone) {
      unchangedIds.push(id);
      continue;
    }

    const remotePatch: SyncLocalPatch | null = remoteTombstone
      ? { id, googleEventId, action: "cancel", updatedAt: remoteUpdated, knownLocally: true }
      : googleEventToSyncPatch(primary, true);

    if (remoteTombstone) {
      const localWins = localChanged && compareUpdated(record.updatedAt, remoteUpdated) > 0;
      if (localChanged && link) {
        conflicts.push({
          id,
          googleEventId,
          winner: localWins ? "local" : "remote",
          localUpdatedAt: record.updatedAt,
          remoteUpdatedAt: remoteUpdated,
          local: record,
          remote: remotePatch ?? { id, googleEventId, action: "cancel", updatedAt: remoteUpdated, knownLocally: true },
        });
      }
      if (localWins) {
        create.push(record);
      } else {
        applyLocal.push({
          id,
          googleEventId,
          action: "cancel",
          updatedAt: remoteUpdated,
          knownLocally: true,
        });
      }
      continue;
    }

    if (!link) {
      // Matched by extended property but no baseline (state reset/loss):
      // payload diff + last-write-wins, surfaced as a conflict.
      const winner = compareUpdated(record.updatedAt, remoteUpdated) > 0 ? "local" : "remote";
      if (remotePatch) {
        conflicts.push({ id, googleEventId, winner, localUpdatedAt: record.updatedAt, remoteUpdatedAt: remoteUpdated, local: record, remote: remotePatch });
      }
      if (winner === "local") {
        if (googleEventId) update.push({ appointment: record, googleEventId });
        else create.push(record);
      } else if (remotePatch) {
        applyLocal.push(remotePatch);
      }
      continue;
    }

    const remoteChanged = compareUpdated(remoteUpdated, link.remoteUpdatedAt) > 0 || remoteUpdated === "";
    if (localChanged && remoteChanged) {
      const winner = compareUpdated(record.updatedAt, remoteUpdated) > 0 ? "local" : "remote";
      if (remotePatch) {
        conflicts.push({ id, googleEventId, winner, localUpdatedAt: record.updatedAt, remoteUpdatedAt: remoteUpdated, local: record, remote: remotePatch });
      }
      if (winner === "local") {
        update.push({ appointment: record, googleEventId });
      } else if (remotePatch) {
        applyLocal.push(remotePatch);
      }
    } else if (remoteChanged) {
      if (remotePatch) applyLocal.push(remotePatch);
    } else if (localChanged) {
      update.push({ appointment: record, googleEventId });
    } else {
      unchangedIds.push(id);
    }
  }

  // Remote-only Sancho events (no local record): apply as patches, dedupe copies.
  for (const [sanchoId, candidates] of remoteBySanchoId) {
    if (localById.has(sanchoId)) continue;
    const primary = pickPrimaryEvent(candidates, state.links[sanchoId]?.googleEventId);
    markDuplicates(sanchoId, candidates, primary);
    if (!primary) continue;
    const patch = googleEventToSyncPatch(primary, false);
    if (patch) applyLocal.push(patch);
  }

  return { create, update, deleteRemote, deleteDuplicateRemote, applyLocal, conflicts, unchangedIds };
}
