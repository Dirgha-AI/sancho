export interface ClinicAppointment {
  readonly id: string;
  readonly dateISO: string; // YYYY-MM-DD
  readonly timeSlot: string; // e.g. "10:30 AM"
  readonly doctorName: string;
  readonly locationEn: string;
  readonly locationHi: string;
  readonly mode: "clinic" | "voice";
}

export const APPOINTMENT_STORAGE_KEY = "sancho.appointments.v1";

export const AVAILABLE_TIME_SLOTS: readonly string[] = [
  "09:30 AM",
  "11:00 AM",
  "02:30 PM",
  "04:00 PM",
];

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

export function defaultAppointment(baseDate: Date = new Date()): ClinicAppointment {
  const target = addDays(baseDate, 3);
  return {
    id: "appt-default",
    dateISO: toLocalDateISO(target),
    timeSlot: "11:00 AM",
    doctorName: "Dr. Meera Verma",
    locationEn: "Sitapur Primary Health Centre",
    locationHi: "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
    mode: "clinic",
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

export function loadAppointment(storage?: Storage | null, baseDate: Date = new Date()): ClinicAppointment {
  if (!storage) return defaultAppointment(baseDate);
  try {
    const raw = storage.getItem(APPOINTMENT_STORAGE_KEY);
    if (!raw) return defaultAppointment(baseDate);
    const parsed = JSON.parse(raw) as Partial<ClinicAppointment>;
    if (
      typeof parsed.dateISO === "string" &&
      typeof parsed.timeSlot === "string" &&
      typeof parsed.doctorName === "string"
    ) {
      return {
        id: typeof parsed.id === "string" ? parsed.id : "appt-saved",
        dateISO: parsed.dateISO,
        timeSlot: parsed.timeSlot,
        doctorName: parsed.doctorName,
        locationEn: typeof parsed.locationEn === "string" ? parsed.locationEn : "Sitapur Primary Health Centre",
        locationHi: typeof parsed.locationHi === "string" ? parsed.locationHi : "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
        mode: parsed.mode === "voice" ? "voice" : "clinic",
      };
    }
  } catch {
    // Fallback cleanly to default synthetic slot
  }
  return defaultAppointment(baseDate);
}

export function saveAppointment(appt: ClinicAppointment, storage?: Storage | null): ClinicAppointment {
  if (storage) {
    try {
      storage.setItem(APPOINTMENT_STORAGE_KEY, JSON.stringify(appt));
    } catch {
      // Ignore storage quota errors
    }
  }
  return appt;
}
