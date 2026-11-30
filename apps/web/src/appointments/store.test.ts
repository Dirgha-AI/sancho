import { describe, expect, it } from "vitest";
import {
  defaultAppointment,
  formatAppointmentDate,
  loadAppointment,
  saveAppointment,
  toLocalDateISO,
  upcomingCalendarDays,
} from "./store";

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

  it("saves and restores updated appointment from storage", () => {
    const map = new Map<string, string>();
    const memoryStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    } as unknown as Storage;

    const updated = {
      ...defaultAppointment(new Date(2026, 10, 30)),
      dateISO: "2026-12-05",
      timeSlot: "04:00 PM",
      mode: "voice" as const,
    };
    saveAppointment(updated, memoryStorage);
    const restored = loadAppointment(memoryStorage);
    expect(restored.dateISO).toBe("2026-12-05");
    expect(restored.timeSlot).toBe("04:00 PM");
    expect(restored.mode).toBe("voice");
  });
});
