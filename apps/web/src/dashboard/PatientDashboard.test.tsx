import { describe, expect, it } from "vitest";
import { bannerAppointmentFor } from "./PatientDashboard";
import type { ClinicAppointment } from "@/appointments/store";

const BASE = new Date(2026, 11, 13); // Dec 13, 2026 (local) — deterministic "today"

function makeAppt(
  id: string,
  dateISO: string,
  overrides: Partial<ClinicAppointment> = {},
): ClinicAppointment {
  return {
    id,
    dateISO,
    timeSlot: "11:00 AM",
    doctorName: "Dr. Test",
    locationEn: "Test PHC",
    locationHi: "टेस्ट केंद्र",
    mode: "clinic",
    status: "booked",
    ...overrides,
  };
}

const FALLBACK = makeAppt("fallback", "2026-12-20");

describe("bannerAppointmentFor", () => {
  it("returns the fallback when the list is empty", () => {
    expect(bannerAppointmentFor([], FALLBACK, BASE)).toBe(FALLBACK);
  });

  it("returns null when the list is non-empty with only cancelled appointments", () => {
    const cancelled = makeAppt("c1", "2026-12-20", { status: "cancelled" });
    expect(bannerAppointmentFor([cancelled], FALLBACK, BASE)).toBeNull();
  });

  it("returns null when the list is non-empty with no upcoming appointment", () => {
    const past = makeAppt("p1", "2026-12-10");
    expect(bannerAppointmentFor([past], FALLBACK, BASE)).toBeNull();
  });

  it("returns the next upcoming appointment from a future + cancelled mix", () => {
    const cancelled = makeAppt("c1", "2026-12-15", { status: "cancelled" });
    const upcoming = makeAppt("a-next", "2026-12-18");
    const later = makeAppt("a-later", "2026-12-21");
    expect(bannerAppointmentFor([later, cancelled, upcoming], FALLBACK, BASE)).toBe(upcoming);
    expect(bannerAppointmentFor([cancelled, upcoming], FALLBACK, BASE)?.id).toBe("a-next");
  });
});
