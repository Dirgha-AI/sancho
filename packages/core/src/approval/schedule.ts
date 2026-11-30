import { IsoInstant } from "../case/primitives.js";
import { DoseSchedule } from "../case/schemas.js";
import { CoreValidationError } from "../errors.js";

const DAY_MS = 86_400_000;

interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

interface WallClock extends CalendarDate {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Returns a cached formatter for a zone. An unknown zone throws `CoreValidationError` before any calculation. */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) {
    return cached;
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    throw new CoreValidationError("Time zone");
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

/** The wall-clock fields that a zone shows at one instant. */
function wallClockAt(instantMs: number, timeZone: string): WallClock {
  const parts = formatterFor(timeZone).formatToParts(new Date(instantMs));
  const read = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/** The zone's UTC offset in milliseconds at one instant, read at whole-second precision. */
function offsetAt(instantMs: number, timeZone: string): number {
  const wholeSecond = Math.floor(instantMs / 1000) * 1000;
  const wall = wallClockAt(wholeSecond, timeZone);
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) - wholeSecond;
}

/**
 * Converts a local wall-clock time to an instant. When the time happens twice (clocks go back), the earlier instant
 * is used, so one listed time gives one due time. When the time does not exist (clocks go forward), it moves forward
 * by the length of the gap, so a 02:30 dose on a spring-forward day is due at 03:30.
 */
function localToInstant(date: CalendarDate, hour: number, minute: number, timeZone: string): number {
  const target = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  const before = offsetAt(target - DAY_MS, timeZone);
  const offsets = new Set([before, offsetAt(target, timeZone), offsetAt(target + DAY_MS, timeZone)]);
  const valid: number[] = [];
  for (const offset of offsets) {
    const candidate = target - offset;
    if (offsetAt(candidate, timeZone) === offset) {
      valid.push(candidate);
    }
  }
  if (valid.length > 0) {
    return Math.min(...valid);
  }
  return target - before;
}

/** The local calendar date of an instant, as YYYY-MM-DD. */
function localDateOf(instantMs: number, timeZone: string): string {
  const wall = wallClockAt(instantMs, timeZone);
  return `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** Days since the Unix epoch for a YYYY-MM-DD calendar date. Pure calendar arithmetic, no zone. */
function dayIndexOf(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

function calendarOf(index: number): CalendarDate {
  const date = new Date(index * DAY_MS);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function isoDateOf(index: number): string {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Returns every due time for a schedule in a time range, as sorted ISO instants. The range is `from` inclusive and
 * `to` exclusive. Each listed time gives one instant per local day, in the given IANA zone, so daylight-saving changes
 * neither duplicate nor skip a dose. Only days from `startDate` through the last course day are included. A course
 * with `untilReview` has no last day. A gap-shifted time that lands on the same instant as another listed time on the
 * same day is returned once.
 */
export function dueTimes(schedule: DoseSchedule, from: string, to: string, timeZone: string): string[] {
  const parsed = DoseSchedule.safeParse(schedule);
  if (!parsed.success) {
    throw new CoreValidationError("Dose schedule");
  }
  if (!IsoInstant.safeParse(from).success || !IsoInstant.safeParse(to).success) {
    throw new CoreValidationError("Time range");
  }
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (fromMs > toMs) {
    throw new CoreValidationError("Time range");
  }
  formatterFor(timeZone);

  const { timesOfDay, startDate, durationDays } = parsed.data;
  const firstIndex = dayIndexOf(startDate);
  const lastIndex = durationDays === undefined ? undefined : firstIndex + durationDays - 1;
  const lastDate = lastIndex === undefined ? undefined : isoDateOf(lastIndex);
  // Local dates differ from UTC dates by at most one day, so a margin of two days covers every instant in the range.
  const lowIndex = Math.max(firstIndex, Math.floor(fromMs / DAY_MS) - 2);
  const highIndex = Math.min(lastIndex ?? Number.POSITIVE_INFINITY, Math.floor(toMs / DAY_MS) + 2);

  const found = new Set<number>();
  for (let index = lowIndex; index <= highIndex; index += 1) {
    const date = calendarOf(index);
    for (const time of timesOfDay) {
      const hour = Number(time.slice(0, 2));
      const minute = Number(time.slice(3, 5));
      const instant = localToInstant(date, hour, minute, timeZone);
      if (instant < fromMs || instant >= toMs) {
        continue;
      }
      const local = localDateOf(instant, timeZone);
      if (local < startDate || (lastDate !== undefined && local > lastDate)) {
        continue;
      }
      found.add(instant);
    }
  }

  return [...found]
    .sort((left, right) => left - right)
    .map((instant) => new Date(instant).toISOString());
}
