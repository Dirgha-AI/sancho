export interface ClinicAppointment {
  readonly id: string;
  readonly dateISO: string; // YYYY-MM-DD
  readonly timeSlot: string; // e.g. "10:30 AM"
  readonly doctorName: string;
  readonly locationEn: string;
  readonly locationHi: string;
  readonly mode: "clinic" | "voice";
  /** Optional lifecycle marker; absent means booked (backwards compatible). */
  readonly status?: "booked" | "cancelled" | "completed";
}

export const APPOINTMENT_STORAGE_KEY = "sancho.appointments.v1";

export const AVAILABLE_TIME_SLOTS: readonly string[] = [
  "09:30 AM",
  "11:00 AM",
  "02:30 PM",
  "04:00 PM",
];

/** Minimal storage surface for legacy-key reading/scrubbing (real `Storage` satisfies it). */
export interface AppointmentStorageLike {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function toLocalDateISO(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function addDays(base: Date, days: number): Date {
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  return next;
}

export function upcomingCalendarDays(baseDate: Date = new Date(), count = 14): readonly Date[] {
  const list: Date[] = [];
  for (let i = 0; i < count; i += 1) {
    list.push(addDays(baseDate, i));
  }
  return list;
}

/** Synthetic fixture clinician name. Demo surfaces only — never live mode. */
export const SYNTHETIC_DOCTOR_NAME = "Dr. Meera Verma";
const SYNTHETIC_DOCTOR_NAMES: ReadonlySet<string> = new Set([SYNTHETIC_DOCTOR_NAME, "डॉ. मीरा वर्मा"]);

/** Neutral clinician label used in live mode in place of synthetic fixtures. */
export const LIVE_DOCTOR_NAME = "your doctor";

/**
 * Live-mode guard: replaces the synthetic fixture doctor name with a
 * neutral label so live `/chat` (and bookings persisted to the sealed vault
 * from it) never present synthetic persons as if they were the user's
 * doctor. Demo mode keeps `defaultAppointment`'s fixture name unchanged.
 */
export function sanitizeAppointmentForLive(appt: ClinicAppointment): ClinicAppointment {
  return SYNTHETIC_DOCTOR_NAMES.has(appt.doctorName) ? { ...appt, doctorName: LIVE_DOCTOR_NAME } : appt;
}

/** Live boot appointment: the default dates/slots with no synthetic fixture name. */
export function liveDefaultAppointment(baseDate: Date = new Date()): ClinicAppointment {
  return sanitizeAppointmentForLive(defaultAppointment(baseDate));
}

export function defaultAppointment(baseDate: Date = new Date()): ClinicAppointment {
  const target = addDays(baseDate, 3);
  return {
    id: "appt-default",
    dateISO: toLocalDateISO(target),
    timeSlot: "11:00 AM",
    doctorName: SYNTHETIC_DOCTOR_NAME,
    locationEn: "Sitapur Primary Health Centre",
    locationHi: "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
    mode: "clinic",
    status: "booked",
  };
}

export function formatAppointmentDate(dateISO: string, langTag: string): string {
  const parts = dateISO.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateISO;
  const dt = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  const locale = langTag === "hi" || langTag === "hi-Latn" ? "hi-IN" : "en-IN";
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(dt);
}

/** Minutes after midnight for a slot label like "02:30 PM" (Infinity if unparseable, sorts last). */
export function slotMinutes(slot: string): number {
  const match = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(slot);
  if (!match) return Number.POSITIVE_INFINITY;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (match[3]!.toUpperCase() === "PM" && hour < 12) hour += 12;
  if (match[3]!.toUpperCase() === "AM" && hour === 12) hour = 0;
  return hour * 60 + minute;
}

/** Validates/sanitises an untrusted appointment value; returns null for invalid rows. */
export function sanitizeAppointment(raw: unknown): ClinicAppointment | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const parsed = raw as Partial<ClinicAppointment>;
  if (
    typeof parsed.dateISO !== "string" ||
    typeof parsed.timeSlot !== "string" ||
    typeof parsed.doctorName !== "string"
  ) {
    return null;
  }
  return {
    id: typeof parsed.id === "string" && parsed.id.length > 0 ? parsed.id : "appt-saved",
    dateISO: parsed.dateISO,
    timeSlot: parsed.timeSlot,
    doctorName: parsed.doctorName,
    locationEn: typeof parsed.locationEn === "string" ? parsed.locationEn : "Sitapur Primary Health Centre",
    locationHi: typeof parsed.locationHi === "string" ? parsed.locationHi : "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
    mode: parsed.mode === "voice" ? "voice" : "clinic",
    status:
      parsed.status === "cancelled" || parsed.status === "completed" || parsed.status === "booked"
        ? parsed.status
        : "booked",
  };
}

export function sanitizeAppointments(raw: unknown): readonly ClinicAppointment[] {
  if (!Array.isArray(raw)) return [];
  const out: ClinicAppointment[] = [];
  for (const item of raw) {
    const appt = sanitizeAppointment(item);
    if (appt) out.push(appt);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Multi-appointment list model. All operations are pure.
// ---------------------------------------------------------------------------

export function sortAppointments(list: readonly ClinicAppointment[]): readonly ClinicAppointment[] {
  return [...list].sort((a, b) => {
    if (a.dateISO !== b.dateISO) return a.dateISO < b.dateISO ? -1 : 1;
    return slotMinutes(a.timeSlot) - slotMinutes(b.timeSlot);
  });
}

/** Adds `appt` (replacing any existing appointment with the same id). */
export function bookAppointment(
  list: readonly ClinicAppointment[],
  appt: ClinicAppointment,
): readonly ClinicAppointment[] {
  const booked: ClinicAppointment = { ...appt, status: appt.status ?? "booked" };
  if (list.some((item) => item.id === booked.id)) {
    return list.map((item) => (item.id === booked.id ? booked : item));
  }
  return [...list, booked];
}

/** Marks an appointment cancelled (kept in the list for history, excluded from upcoming). */
export function cancelAppointment(
  list: readonly ClinicAppointment[],
  id: string,
): readonly ClinicAppointment[] {
  return list.map((item) => (item.id === id ? { ...item, status: "cancelled" as const } : item));
}

export interface ReschedulePatch {
  readonly dateISO?: string;
  readonly timeSlot?: string;
  readonly mode?: "clinic" | "voice";
}

/** Moves an appointment to a new date/time/mode; a rescheduled appointment is booked again. */
export function rescheduleAppointment(
  list: readonly ClinicAppointment[],
  id: string,
  patch: ReschedulePatch,
): readonly ClinicAppointment[] {
  return list.map((item) =>
    item.id === id
      ? {
          ...item,
          dateISO: patch.dateISO ?? item.dateISO,
          timeSlot: patch.timeSlot ?? item.timeSlot,
          mode: patch.mode ?? item.mode,
          status: "booked" as const,
        }
      : item,
  );
}

export function upcomingAppointments(
  list: readonly ClinicAppointment[],
  baseDate: Date = new Date(),
): readonly ClinicAppointment[] {
  const today = toLocalDateISO(baseDate);
  return sortAppointments(
    list.filter(
      (item) =>
        item.status !== "cancelled" && item.status !== "completed" && item.dateISO >= today,
    ),
  );
}

export function pastAppointments(
  list: readonly ClinicAppointment[],
  baseDate: Date = new Date(),
): readonly ClinicAppointment[] {
  const today = toLocalDateISO(baseDate);
  return [...sortAppointments(list.filter((item) => item.dateISO < today || item.status === "completed"))].reverse();
}

export function cancelledAppointments(list: readonly ClinicAppointment[]): readonly ClinicAppointment[] {
  return sortAppointments(list.filter((item) => item.status === "cancelled"));
}

export function nextAppointment(
  list: readonly ClinicAppointment[],
  baseDate: Date = new Date(),
): ClinicAppointment | undefined {
  return upcomingAppointments(list, baseDate)[0];
}

/** Another booked appointment already holding this date+slot (excluding `excludeId`). */
export function findSlotConflict(
  list: readonly ClinicAppointment[],
  dateISO: string,
  timeSlot: string,
  excludeId?: string,
): ClinicAppointment | undefined {
  return list.find(
    (item) =>
      item.id !== excludeId &&
      item.status !== "cancelled" &&
      item.dateISO === dateISO &&
      item.timeSlot === timeSlot,
  );
}

// ---------------------------------------------------------------------------
// Legacy single-appointment plaintext key: read-only migration surface.
// ---------------------------------------------------------------------------

/** Reads (but does not remove) the legacy plaintext appointment, if present and valid. */
export function parseLegacyAppointment(
  storage?: AppointmentStorageLike | null,
): ClinicAppointment | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(APPOINTMENT_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeAppointment(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Removes the legacy plaintext appointment key. Call only after the vault copy is saved. */
export function scrubLegacyAppointment(storage?: AppointmentStorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(APPOINTMENT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Synchronous backwards-compatible accessor for the primary (next upcoming or
 * legacy/default) appointment. Reads the legacy plaintext key only so a
 * one-time migration can surface it; new bookings must go through the
 * encrypted vault in `./vault` (see `createAppointmentVault`).
 *
 * @deprecated Prefer the vault-backed list (`nextAppointment` over
 * `AppointmentVault.list()`) — plaintext appointment persistence is removed.
 */
export function loadAppointment(storage?: Storage | null, baseDate: Date = new Date()): ClinicAppointment {
  const legacy = parseLegacyAppointment(storage);
  if (legacy) return legacy;
  return defaultAppointment(baseDate);
}

/**
 * @deprecated Plaintext `localStorage` appointment persistence is removed.
 * This no longer writes the legacy key; callers must persist
 * via the encrypted vault (`bookAppointment` + `AppointmentVault.saveAll`).
 * Kept as a no-op returning the appointment so unconverted call sites fail
 * visibly in review rather than silently keeping PHI in plaintext — convert
 * them to the vault list model.
 */
export function saveAppointment(appt: ClinicAppointment, _storage?: Storage | null): ClinicAppointment {
  void _storage;
  return appt;
}
