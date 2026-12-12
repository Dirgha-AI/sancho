import { describe, expect, it } from "vitest";
import {
  APPOINTMENT_STORAGE_KEY,
  bookAppointment,
  cancelAppointment,
  cancelledAppointments,
  defaultAppointment,
  findSlotConflict,
  formatAppointmentDate,
  loadAppointment,
  nextAppointment,
  parseLegacyAppointment,
  pastAppointments,
  rescheduleAppointment,
  saveAppointment,
  scrubLegacyAppointment,
  toLocalDateISO,
  upcomingAppointments,
  upcomingCalendarDays,
  type ClinicAppointment,
} from "./store";

const BASE = new Date(2026, 11, 9); // Dec 9, 2026 (local)

function makeAppt(id: string, dateISO: string, timeSlot: string): ClinicAppointment {
  return {
    id,
    dateISO,
    timeSlot,
    doctorName: "Dr. Test",
    locationEn: "Test PHC",
    locationHi: "टेस्ट केंद्र",
    mode: "clinic",
    status: "booked",
  };
}

function memoryStorage(initial: ReadonlyMap<string, string> = new Map()) {
  const map = new Map(initial);
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    } as unknown as Storage,
  };
}

describe("appointment store", () => {
  it("generates 14 consecutive local calendar days", () => {
    const base = new Date(2026, 10, 30); // Nov 30, 2026
    const days = upcomingCalendarDays(base, 14);
    expect(days).toHaveLength(14);
    expect(toLocalDateISO(days[0]!)).toBe("2026-11-30");
    expect(toLocalDateISO(days[3]!)).toBe("2026-12-03");
  });

  it("provides a default synthetic upcoming appointment and formats in EN and HI", () => {
    const base = new Date(2026, 10, 30);
    const appt = defaultAppointment(base);
    expect(appt.dateISO).toBe("2026-12-03");
    expect(appt.doctorName).toBe("Dr. Meera Verma");
    expect(formatAppointmentDate(appt.dateISO, "en")).toContain("Dec");
    expect(formatAppointmentDate(appt.dateISO, "hi").length).toBeGreaterThan(4);
  });

  it("deprecated saveAppointment no longer writes plaintext; loadAppointment only reads a legacy key", () => {
    const { map, storage } = memoryStorage();
    const updated = {
      ...defaultAppointment(new Date(2026, 10, 30)),
      dateISO: "2026-12-05",
      timeSlot: "04:00 PM",
      mode: "voice" as const,
    };
    saveAppointment(updated, storage);
    // No plaintext appointment bytes in localStorage after a "save".
    expect(map.has(APPOINTMENT_STORAGE_KEY)).toBe(false);
    expect(loadAppointment(storage, new Date(2026, 10, 30)).dateISO).toBe("2026-12-03");

    // A pre-existing legacy key is still readable exactly once for migration.
    map.set(APPOINTMENT_STORAGE_KEY, JSON.stringify(updated));
    const restored = loadAppointment(storage);
    expect(restored.dateISO).toBe("2026-12-05");
    expect(restored.timeSlot).toBe("04:00 PM");
    expect(restored.mode).toBe("voice");
    scrubLegacyAppointment(storage);
    expect(map.has(APPOINTMENT_STORAGE_KEY)).toBe(false);
    expect(parseLegacyAppointment(storage)).toBeNull();
  });

  it("invalid legacy payloads parse to null instead of throwing", () => {
    const { storage } = memoryStorage(new Map([[APPOINTMENT_STORAGE_KEY, "{not json"]]));
    expect(parseLegacyAppointment(storage)).toBeNull();
    const numeric = memoryStorage(new Map([[APPOINTMENT_STORAGE_KEY, JSON.stringify({ dateISO: 42 })]]));
    expect(parseLegacyAppointment(numeric.storage)).toBeNull();
  });
});

describe("multi-appointment list model", () => {
  it("books two appointments and lists upcoming in date/slot order, past separately", () => {
    const later = makeAppt("a2", "2026-12-12", "09:30 AM");
    const sooner = makeAppt("a1", "2026-12-10", "04:00 PM");
    const past = makeAppt("a0", "2026-12-01", "11:00 AM");
    let list = bookAppointment([], later);
    list = bookAppointment(list, sooner);
    list = bookAppointment(list, past);
    expect(list).toHaveLength(3);
    expect(upcomingAppointments(list, BASE).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(pastAppointments(list, BASE).map((a) => a.id)).toEqual(["a0"]);
    expect(nextAppointment(list, BASE)?.id).toBe("a1");
  });

  it("re-booking the same id replaces instead of duplicating", () => {
    let list = bookAppointment([], makeAppt("a1", "2026-12-10", "11:00 AM"));
    list = bookAppointment(list, makeAppt("a1", "2026-12-11", "02:30 PM"));
    expect(list).toHaveLength(1);
    expect(list[0]?.dateISO).toBe("2026-12-11");
  });

  it("reschedules date/time/mode without changing id or count", () => {
    let list = bookAppointment([], makeAppt("a1", "2026-12-10", "11:00 AM"));
    list = rescheduleAppointment(list, "a1", { dateISO: "2026-12-13", timeSlot: "04:00 PM", mode: "voice" });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "a1", dateISO: "2026-12-13", timeSlot: "04:00 PM", mode: "voice", status: "booked" });
  });

  it("cancels into history: excluded from upcoming, listed as cancelled, next moves on", () => {
    let list = bookAppointment([], makeAppt("a1", "2026-12-10", "11:00 AM"));
    list = bookAppointment(list, makeAppt("a2", "2026-12-12", "11:00 AM"));
    list = cancelAppointment(list, "a1");
    expect(upcomingAppointments(list, BASE).map((a) => a.id)).toEqual(["a2"]);
    expect(cancelledAppointments(list).map((a) => a.id)).toEqual(["a1"]);
    expect(nextAppointment(list, BASE)?.id).toBe("a2");
  });

  it("finds slot conflicts only for other booked appointments at the same date+slot", () => {
    const list = [...bookAppointment([], makeAppt("a1", "2026-12-10", "11:00 AM")), makeAppt("a2", "2026-12-10", "02:30 PM")];
    expect(findSlotConflict(list, "2026-12-10", "11:00 AM")?.id).toBe("a1");
    expect(findSlotConflict(list, "2026-12-10", "11:00 AM", "a1")).toBeUndefined();
    expect(findSlotConflict(list, "2026-12-10", "04:00 PM")).toBeUndefined();
    const cancelled = cancelAppointment(list, "a1");
    expect(findSlotConflict(cancelled, "2026-12-10", "11:00 AM")).toBeUndefined();
  });
});
