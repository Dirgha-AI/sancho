import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createApprovedInstruction } from "../src/approval/instructions.js";
import { dueTimes } from "../src/approval/schedule.js";
import { createUuidV4 } from "../src/case/ids.js";
import { DoseSchedule } from "../src/case/schemas.js";
import { CoreValidationError } from "../src/errors.js";

// Amendment A4 (WP02b task 11). Synthetic schedules and fixed zones only.
const SEED = 20241118;
const RUNS = 200;
const HOUR = 3_600_000;
const DAY_MS = 24 * HOUR;
const ORIGIN = Date.UTC(2026, 0, 1);

const TIMES = ["00:00", "00:30", "01:30", "06:15", "08:00", "12:45", "20:00", "23:45"] as const;
const NO_DST_ZONES = ["UTC", "Asia/Kolkata"] as const;
const ANY_ZONES = [...NO_DST_ZONES, "America/New_York", "Europe/London", "Australia/Sydney"] as const;
const START_DATES = ["2026-03-06", "2026-10-30", "2026-12-30", "2027-01-01"] as const;

const schedule = fc.record({
  timesOfDay: fc.uniqueArray(fc.constantFrom(...TIMES), { minLength: 1, maxLength: 6 }),
  startDate: fc.constantFrom(...START_DATES),
  durationDays: fc.integer({ min: 1, max: 10 }),
});

const windowArb = fc
  .record({ startHours: fc.integer({ min: 0, max: 24 * 420 }), lengthHours: fc.integer({ min: 0, max: 24 * 5 }) })
  .map(({ startHours, lengthHours }) => ({
    from: new Date(ORIGIN + startHours * HOUR).toISOString(),
    to: new Date(ORIGIN + (startHours + lengthHours) * HOUR).toISOString(),
  }));

/** Adds calendar days to a YYYY-MM-DD date, using UTC arithmetic only. */
function addDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Formatters built once per zone, so each property run does not rebuild them. */
const testFormatters = new Map<string, Intl.DateTimeFormat>();

/** The local date and time of an instant, read with Intl in the test, independent of the implementation. */
function localParts(iso: string, timeZone: string): { date: string; time: string } {
  let formatter = testFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    testFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(new Date(iso));
  const read = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  return { date: `${read("year")}-${read("month")}-${read("day")}`, time: `${read("hour")}:${read("minute")}` };
}

/** Expected instants for a zone with a fixed offset (no daylight saving), computed without the implementation. */
function expectedFixedOffset(value: DoseSchedule, from: string, to: string, offsetMs: number): string[] {
  const instants: number[] = [];
  for (let dayOffset = 0; dayOffset < (value.durationDays ?? 0); dayOffset += 1) {
    const day = addDays(value.startDate, dayOffset);
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    for (const time of value.timesOfDay) {
      const wall = Date.UTC(year, month - 1, date, Number(time.slice(0, 2)), Number(time.slice(3, 5)));
      const instant = wall - offsetMs;
      if (instant >= Date.parse(from) && instant < Date.parse(to)) {
        instants.push(instant);
      }
    }
  }
  return instants.sort((left, right) => left - right).map((instant) => new Date(instant).toISOString());
}

describe("dueTimes properties", () => {
  it("P11.1: due times are sorted, unique, inside the window and inside the course for any zone", () => {
    fc.assert(
      fc.property(schedule, windowArb, fc.constantFrom(...ANY_ZONES), (value, win, zone) => {
        const result = dueTimes(value, win.from, win.to, zone);
        const sorted = [...result].sort((left, right) => Date.parse(left) - Date.parse(right));
        expect(result).toEqual(sorted);
        expect(new Set(result).size).toBe(result.length);

        const lastDay = addDays(value.startDate, value.durationDays - 1);
        const perDay = new Map<string, number>();
        for (const iso of result) {
          const ms = Date.parse(iso);
          expect(ms >= Date.parse(win.from) && ms < Date.parse(win.to)).toBe(true);
          const { date } = localParts(iso, zone);
          expect(date >= value.startDate && date <= lastDay).toBe(true);
          perDay.set(date, (perDay.get(date) ?? 0) + 1);
        }
        for (const count of perDay.values()) {
          expect(count).toBeLessThanOrEqual(value.timesOfDay.length);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P11.1: for zones without daylight saving, the result equals the independently computed due times", () => {
    fc.assert(
      fc.property(schedule, windowArb, fc.constantFrom(...NO_DST_ZONES), (value, win, zone) => {
        const offsetMs = zone === "Asia/Kolkata" ? 5.5 * HOUR : 0;
        const result = dueTimes(value, win.from, win.to, zone);
        expect(result).toEqual(expectedFixedOffset(value, win.from, win.to, offsetMs));
        for (const iso of result) {
          expect(value.timesOfDay).toContain(localParts(iso, zone).time);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P11.1: across a daylight-saving change, each day has one due time per listed time, with none skipped or doubled", () => {
    const courses = [
      { startDate: "2026-03-06", from: "2026-03-01T00:00:00.000Z", to: "2026-03-20T00:00:00.000Z" },
      { startDate: "2026-10-30", from: "2026-10-25T00:00:00.000Z", to: "2026-11-10T00:00:00.000Z" },
    ] as const;
    fc.assert(
      fc.property(fc.subarray([...TIMES], { minLength: 1, maxLength: 6 }), fc.constantFrom(...courses), (times, course) => {
        const result = dueTimes(
          { timesOfDay: [...times], startDate: course.startDate, durationDays: 5 },
          course.from,
          course.to,
          "America/New_York",
        );
        expect(result.length).toBe(5 * times.length);
        expect(new Set(result).size).toBe(result.length);
        const perDay = new Map<string, string[]>();
        for (const iso of result) {
          const { date, time } = localParts(iso, "America/New_York");
          perDay.set(date, [...(perDay.get(date) ?? []), time]);
          expect(times).toContain(time);
        }
        expect(perDay.size).toBe(5);
        for (const listed of perDay.values()) {
          expect(listed.length).toBe(times.length);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P11.1: an open course with untilReview returns every listed time in the window", () => {
    fc.assert(
      fc.property(fc.subarray([...TIMES], { minLength: 1, maxLength: 6 }), windowArb, (times, win) => {
        const open = { timesOfDay: [...times], startDate: "2026-01-01", untilReview: true as const };
        const result = dueTimes(open, win.from, win.to, "UTC");
        // Cover every calendar day up to the window end, so the expected list is complete.
        const daysToEnd = Math.ceil((Date.parse(win.to) - Date.parse("2026-01-01T00:00:00.000Z")) / DAY_MS) + 2;
        expect(result).toEqual(expectedFixedOffset({ ...open, durationDays: daysToEnd }, win.from, win.to, 0));
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

describe("dueTimes daylight-saving cases", () => {
  it("moves a time that does not exist on the spring-forward day forward by the gap", () => {
    const result = dueTimes(
      { timesOfDay: ["02:30"], startDate: "2026-03-08", durationDays: 1 },
      "2026-03-08T00:00:00.000Z",
      "2026-03-10T00:00:00.000Z",
      "America/New_York",
    );
    expect(result).toEqual(["2026-03-08T07:30:00.000Z"]);
  });

  it("gives one instant, the earlier one, for a time that happens twice on the fall-back day", () => {
    const result = dueTimes(
      { timesOfDay: ["01:30"], startDate: "2026-11-01", durationDays: 1 },
      "2026-10-31T00:00:00.000Z",
      "2026-11-03T00:00:00.000Z",
      "America/New_York",
    );
    expect(result).toEqual(["2026-11-01T05:30:00.000Z"]);
  });

  it("returns nothing for an empty window and rejects a window that ends before it starts", () => {
    const value = { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 2 };
    expect(dueTimes(value, "2026-11-18T00:00:00.000Z", "2026-11-18T00:00:00.000Z", "UTC")).toEqual([]);
    expect(() => dueTimes(value, "2026-11-19T00:00:00.000Z", "2026-11-18T00:00:00.000Z", "UTC")).toThrow(
      CoreValidationError,
    );
  });

  it("rejects an unknown time zone and an invalid schedule before any calculation", () => {
    const value = { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 2 };
    expect(() => dueTimes(value, "2026-11-18T00:00:00.000Z", "2026-11-20T00:00:00.000Z", "Not/AZone")).toThrow(
      CoreValidationError,
    );
    const broken = { timesOfDay: ["08:00"], startDate: "2026-11-18" } as unknown as DoseSchedule;
    expect(() => dueTimes(broken, "2026-11-18T00:00:00.000Z", "2026-11-20T00:00:00.000Z", "UTC")).toThrow(
      CoreValidationError,
    );
  });
});

describe("DoseSchedule validation", () => {
  const valid = { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 };

  it("accepts one valid end rule and rejects both or neither", () => {
    expect(DoseSchedule.safeParse(valid).success).toBe(true);
    expect(DoseSchedule.safeParse({ ...valid, untilReview: true }).success).toBe(false);
    const open = { timesOfDay: valid.timesOfDay, startDate: valid.startDate };
    expect(DoseSchedule.safeParse(open).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...open, untilReview: true }).success).toBe(true);
    expect(DoseSchedule.safeParse({ ...open, untilReview: false }).success).toBe(false);
  });

  it("rejects bad clock times, repeated times, too many times and impossible dates or durations", () => {
    expect(DoseSchedule.safeParse({ ...valid, timesOfDay: ["8:00"] }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, timesOfDay: ["24:00"] }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, timesOfDay: ["08:00", "08:00"] }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, timesOfDay: Array(7).fill("08:00") }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, startDate: "2026-02-30" }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, durationDays: 0 }).success).toBe(false);
    expect(DoseSchedule.safeParse({ ...valid, durationDays: 366 }).success).toBe(false);
  });

  it("keeps the approved schedule exactly on the approved instruction", () => {
    fc.assert(
      fc.property(schedule, (value) => {
        const result = createApprovedInstruction({
          id: createUuidV4(),
          clinicianId: "clinician-synthetic-1",
          approvedAtISO: "2026-11-18T10:00:00.000Z",
          medicineName: "Synthetic Medicine A",
          strength: "500 mg",
          dose: "1 tablet",
          frequency: "as listed",
          duration: "as listed",
          schedule: value,
          patientLanguage: "en",
          instructionText: "Take one tablet as listed.",
          instructionReview: "reviewed",
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.schedule).toEqual(value);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("reports a missing or invalid schedule as a missing field, without the value", () => {
    const base = {
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:00:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "as listed",
      duration: "as listed",
      patientLanguage: "en",
      instructionText: "Take one tablet as listed.",
      instructionReview: "reviewed",
    };
    expect(createApprovedInstruction(base)).toEqual({ ok: false, missing: ["schedule"] });
    expect(
      createApprovedInstruction({ ...base, schedule: { timesOfDay: ["99:99"], startDate: "2026-11-18", durationDays: 7 } }),
    ).toEqual({ ok: false, missing: ["schedule"] });
  });
});
