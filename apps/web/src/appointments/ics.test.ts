import { describe, expect, it } from "vitest";
import { buildAppointmentIcs, buildAppointmentsIcs, buildGoogleCalendarUrl, resolveTimeZone } from "./ics";
import type { ClinicAppointment } from "./store";

const APPT: ClinicAppointment = {
  id: "appt-test-1",
  dateISO: "2026-12-10",
  timeSlot: "02:30 PM",
  doctorName: "Dr. Meera Verma",
  locationEn: "Sitapur Primary Health Centre",
  locationHi: "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
  mode: "voice",
};

const PINNED_DTSTAMP = "2026-12-01T08:30:00Z";
const OPTIONS = { timeZone: "Asia/Kolkata", dtstamp: PINNED_DTSTAMP } as const;

/** RFC 5545 §3.1 unfolding: CRLF followed by one space/tab is a continuation. */
function unfold(ics: string): string {
  return ics.replace(/\r\n[ \t]/g, "");
}

function contentLines(ics: string): string[] {
  const body = ics.endsWith("\r\n") ? ics.slice(0, -2) : ics;
  return body.split("\r\n");
}

function property(ics: string, name: string): string | undefined {
  return unfold(ics)
    .split("\r\n")
    .find((line) => line.startsWith(`${name}:`));
}

function sequenceOf(ics: string): number {
  const line = property(ics, "SEQUENCE");
  return line === undefined ? Number.NaN : Number(line.slice("SEQUENCE:".length));
}

function uidOf(ics: string): string | undefined {
  return property(ics, "UID");
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("native calendar export", () => {
  it("builds a valid RFC 5545 .ics calendar payload with 30-minute duration", () => {
    const ics = buildAppointmentIcs(APPT, false, OPTIONS);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("UID:appt-test-1@sancho.local");
    expect(ics).toContain("SUMMARY:Voice / Video Consult · Dr. Meera Verma");
    expect(ics).toContain("LOCATION:Sitapur Primary Health Centre");
    expect(ics).toContain("END:VCALENDAR");
  });

  it("emits zoned DTSTART/DTEND with a matching minimal VTIMEZONE", () => {
    const ics = buildAppointmentIcs(APPT, false, OPTIONS);
    expect(property(ics, "DTSTART;TZID=Asia/Kolkata")).toBe("DTSTART;TZID=Asia/Kolkata:20261210T143000");
    expect(property(ics, "DTEND;TZID=Asia/Kolkata")).toBe("DTEND;TZID=Asia/Kolkata:20261210T150000");
    expect(property(ics, "TZID")).toBe("TZID:Asia/Kolkata");
    expect(ics).toContain("BEGIN:VTIMEZONE");
    expect(ics).toContain("BEGIN:STANDARD");
    expect(property(ics, "TZOFFSETTO")).toBe("TZOFFSETTO:+0530");
    // VTIMEZONE must precede the event that references it.
    expect(ics.indexOf("BEGIN:VTIMEZONE")).toBeLessThan(ics.indexOf("BEGIN:VEVENT"));
  });

  it("writes DTSTAMP in UTC", () => {
    const ics = buildAppointmentIcs(APPT, false, OPTIONS);
    expect(property(ics, "DTSTAMP")).toBe("DTSTAMP:20261201T083000Z");
  });

  it("derives DAYLIGHT/STANDARD observances with correct offsets for a DST zone", () => {
    const ics = buildAppointmentIcs({ ...APPT, dateISO: "2026-07-04" }, false, {
      timeZone: "America/New_York",
      dtstamp: PINNED_DTSTAMP,
    });
    expect(property(ics, "DTSTART;TZID=America/New_York")).toBe("DTSTART;TZID=America/New_York:20260704T143000");
    expect(ics).toContain("BEGIN:DAYLIGHT");
    expect(ics).toContain("BEGIN:STANDARD");
    const offsets = contentLines(ics).filter((line) => line.startsWith("TZOFFSETTO:"));
    expect(offsets).toEqual(expect.arrayContaining(["TZOFFSETTO:-0400", "TZOFFSETTO:-0500"]));
    // 2026 US transitions: 8 March (EST→EDT) and 1 November (EDT→EST).
    expect(ics).toContain("DTSTART:20260308T020000");
    expect(ics).toContain("DTSTART:20261101T020000");
  });

  it("keeps the UID stable across reschedules and re-exports", () => {
    const first = buildAppointmentIcs(APPT, false, OPTIONS);
    const rescheduled = buildAppointmentIcs({ ...APPT, dateISO: "2026-12-12", timeSlot: "09:30 AM" }, false, {
      ...OPTIONS,
      updatedAt: "2026-12-09T12:00:00Z",
    });
    expect(uidOf(first)).toBe("UID:appt-test-1@sancho.local");
    expect(uidOf(rescheduled)).toBe(uidOf(first));
  });

  it("bumps SEQUENCE on a later revision so imports replace instead of duplicate", () => {
    const first = buildAppointmentIcs(APPT, false, OPTIONS);
    const rescheduled = buildAppointmentIcs({ ...APPT, timeSlot: "04:00 PM" }, false, {
      ...OPTIONS,
      updatedAt: "2026-12-09T12:00:00Z",
    });
    const later = buildAppointmentIcs(APPT, false, { ...OPTIONS, updatedAt: "2026-12-10T12:00:00Z" });
    expect(sequenceOf(first)).toBe(0);
    expect(sequenceOf(rescheduled)).toBeGreaterThan(sequenceOf(first));
    expect(sequenceOf(later)).toBeGreaterThan(sequenceOf(rescheduled));
    // Same revision → same SEQUENCE (deterministic, no hidden clock).
    expect(
      sequenceOf(
        buildAppointmentIcs(APPT, false, { ...OPTIONS, updatedAt: "2026-12-09T12:00:00Z" }),
      ),
    ).toBe(sequenceOf(rescheduled));
    // An explicit revision counter always wins.
    expect(sequenceOf(buildAppointmentIcs(APPT, false, { ...OPTIONS, sequence: 4 }))).toBe(4);
  });

  it("marks a cancelled appointment STATUS:CANCELLED in a single export", () => {
    const ics = buildAppointmentIcs({ ...APPT, status: "cancelled" }, false, OPTIONS);
    expect(ics).toContain("STATUS:CANCELLED");
  });

  it("exports one VEVENT per live appointment and one VTIMEZONE per zone", () => {
    const list: ClinicAppointment[] = [
      APPT,
      { ...APPT, id: "appt-2", dateISO: "2026-12-11" },
      { ...APPT, id: "appt-3", status: "cancelled" },
      { ...APPT, id: "appt-4", status: "completed" },
    ];
    const ics = buildAppointmentsIcs(list, false, OPTIONS);
    expect(countOccurrences(ics, "BEGIN:VEVENT")).toBe(2);
    expect(countOccurrences(ics, "END:VEVENT")).toBe(2);
    expect(countOccurrences(ics, "BEGIN:VTIMEZONE")).toBe(1);
    expect(ics).toContain("UID:appt-2@sancho.local");
    expect(ics).not.toContain("UID:appt-3@sancho.local");
    expect(ics).not.toContain("UID:appt-4@sancho.local");
  });

  it("honours a row-level timeZone field and emits one VTIMEZONE per distinct zone", () => {
    const kolkataRow = { ...APPT, timeZone: "Asia/Kolkata" } as unknown as ClinicAppointment;
    const newYorkRow = { ...APPT, id: "appt-2", timeZone: "America/New_York" } as unknown as ClinicAppointment;
    const ics = buildAppointmentsIcs([kolkataRow, newYorkRow], false, { dtstamp: PINNED_DTSTAMP });
    expect(countOccurrences(ics, "BEGIN:VTIMEZONE")).toBe(2);
    expect(ics).toContain("TZID:Asia/Kolkata");
    expect(ics).toContain("TZID:America/New_York");
  });

  it("folds long lines at 75 UTF-8 octets with CRLF continuations", () => {
    const ics = buildAppointmentIcs(APPT, true, OPTIONS); // Hindi location/description are long
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const lines = contentLines(ics);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(lines.some((line) => line.startsWith(" "))).toBe(true);
    // Unfolding restores the full value: no code point was lost or split.
    expect(unfold(ics)).toContain("LOCATION:सीतापुर प्राथमिक स्वास्थ्य केंद्र");
  });

  it("falls back to a supported zone when the requested zone is unknown", () => {
    const ics = buildAppointmentIcs(APPT, false, { timeZone: "Mars/Olympus", dtstamp: PINNED_DTSTAMP });
    const resolved = resolveTimeZone(APPT, { timeZone: "Mars/Olympus" });
    expect(resolved).not.toBe("Mars/Olympus");
    expect(property(ics, "TZID")).toBe(`TZID:${resolved}`);
    expect(resolveTimeZone(APPT, { timeZone: "Asia/Kolkata" })).toBe("Asia/Kolkata");
  });

  it("builds a Google Calendar quick-add template URL in the resolved zone", () => {
    const url = buildGoogleCalendarUrl(APPT, false, { timeZone: "Asia/Kolkata" });
    expect(url).toContain("https://calendar.google.com/calendar/render?");
    expect(url).toContain("dates=20261210T143000%2F20261210T150000");
    expect(url).toContain("ctz=Asia%2FKolkata");
    expect(url).toContain("Dr.+Meera+Verma");
  });
});
