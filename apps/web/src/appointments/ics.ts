import type { ClinicAppointment } from "./store";

/**
 * Native `.ics` export, RFC 5545.
 *
 * Time model: `ClinicAppointment` carries a wall-clock slot (`dateISO` +
 * `timeSlot`) and no timezone field or revision counter (see `./store`). We
 * emit zoned local times (`DTSTART;TZID=...`, RFC 5545 §3.2.19/§3.3.5) instead
 * of floating times, so an importer in another timezone keeps the visit at the
 * clinic's clock time rather than shifting it by the viewer's offset.
 *
 * Zone priority: explicit `options.timeZone` → a `timeZone` property on the
 * row if a future shape ever carries one → host zone
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`) → Asia/Kolkata. The last
 * default matches the Indian clinical context and is stable: IST has no DST.
 *
 * VTIMEZONE (§3.6.5) is generated from the runtime's `Intl` offset data around
 * the exported dates: an anchor observance plus every offset transition in a
 * ±1 year window. Full IANA rule sets (RRULE-based observances good for all
 * time) are deliberately out of scope: an exported appointment is a bounded
 * instant, so observances that cover its dates are sufficient. Offsets are
 * minute-granular (RFC allows seconds; `Intl` reports whole minutes for all
 * modern zones) and transitions are located to the minute. TZNAME is omitted:
 * it is optional (§3.6.5) and locale-dependent.
 */

const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const DEFAULT_DURATION_MINUTES = 30;
/** RFC 5545 §3.1: content lines SHOULD NOT be longer than 75 octets, excluding CRLF. */
const MAX_LINE_OCTETS = 75;
/** RFC 5545 §3.8.7.4: SEQUENCE is a non-negative 32-bit integer. */
const MAX_SEQUENCE = 2_147_483_647;
/** Safety cap for pathological zones with many transitions in the window. */
const MAX_VTIMEZONE_OBSERVANCES = 64;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface IcsExportOptions {
  /** IANA zone for the wall-clock fields. See the module comment for the fallback chain. */
  readonly timeZone?: string;
  /** Revision counter for SEQUENCE (§3.8.7.4). Overrides any value derived from `updatedAt`. */
  readonly sequence?: number;
  /**
   * Last modification instant (ISO-8601). Emits LAST-MODIFIED (§3.8.7.3) and,
   * when `sequence` is absent, a monotonic SEQUENCE derived from it.
   */
  readonly updatedAt?: string;
  /** Generation instant for DTSTAMP (§3.8.7.2, always UTC). Defaults to now; tests pin it. */
  readonly dtstamp?: Date | string;
  /** Visit length in minutes. Defaults to 30. */
  readonly durationMinutes?: number;
}

interface WallTime {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseSlotTime(timeSlot: string): { readonly hour: number; readonly minute: number } {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(timeSlot.trim());
  if (!match) return { hour: 11, minute: 0 };
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3]!.toUpperCase();
  if (meridiem === "PM" && hour < 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  return { hour, minute };
}

/** The appointment's wall-clock start, read from `dateISO` + `timeSlot`. */
function wallStart(appointment: ClinicAppointment): WallTime {
  const [year, month, day] = appointment.dateISO.split("-").map(Number);
  const { hour, minute } = parseSlotTime(appointment.timeSlot);
  return { year: year || 2026, month: month || 1, day: day || 1, hour, minute };
}

/** Wall-clock arithmetic (via UTC as a neutral carrier), so DST never shifts a slot. */
function addWallMinutes(wall: WallTime, minutes: number): WallTime {
  const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute + minutes));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

/** RFC 5545 §3.3.5 local DATE-TIME form (no Z suffix, seconds are always 00 here). */
function formatWall(wall: WallTime): string {
  return `${wall.year}${pad2(wall.month)}${pad2(wall.day)}T${pad2(wall.hour)}${pad2(wall.minute)}00`;
}

function wallToUtcMs(wall: WallTime): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
}

function wallFromUtc(utcMs: number, offsetMinutes: number): WallTime {
  const date = new Date(utcMs + offsetMinutes * MINUTE_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

/** RFC 5545 §3.8.7.2/§3.8.7.3: UTC form with the Z suffix. */
function formatUtcStamp(ms: number): string {
  const date = new Date(ms);
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

/** RFC 5545 §3.3.14 UTC-OFFSET (minute granularity). */
function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  return `${sign}${pad2(Math.floor(absolute / 60))}${pad2(absolute % 60)}`;
}

function parseInstant(value: string | Date | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

// ---------------------------------------------------------------------------
// Zone data via Intl
// ---------------------------------------------------------------------------

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const zoneValidity = new Map<string, boolean>();

function offsetFormatter(zone: string): Intl.DateTimeFormat {
  const cached = offsetFormatters.get(zone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  offsetFormatters.set(zone, formatter);
  return formatter;
}

/** Offset of `zone` from UTC at `utcMs`, in minutes (positive east of Greenwich). */
function zoneOffsetMinutes(zone: string, utcMs: number): number {
  const parts = offsetFormatter(zone).formatToParts(new Date(utcMs));
  const part = (type: string): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    return value === undefined ? 0 : Number(value);
  };
  const asUtc = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return Math.round((asUtc - utcMs) / MINUTE_MS);
}

/**
 * Validates by construction. `Intl.supportedValuesOf("timeZone")` enumerates
 * canonical zones only, while aliases such as `Asia/Calcutta` are equally valid,
 * so the set is not used as a hard gate.
 */
function isValidTimeZone(zone: string | undefined): zone is string {
  if (!zone) return false;
  const cached = zoneValidity.get(zone);
  if (cached !== undefined) return cached;
  let valid = true;
  try {
    offsetFormatter(zone);
  } catch {
    valid = false;
  }
  zoneValidity.set(zone, valid);
  return valid;
}

function appointmentTimeZone(appointment: ClinicAppointment): string | undefined {
  // ClinicAppointment has no timezone field today; honour one if a future row
  // carries it without widening the stored shape here.
  const candidate = (appointment as unknown as { readonly timeZone?: unknown }).timeZone;
  return typeof candidate === "string" && candidate.trim() !== "" ? candidate.trim() : undefined;
}

function hostTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export function resolveTimeZone(appointment: ClinicAppointment, options: IcsExportOptions = {}): string {
  const candidates: Array<string | undefined> = [
    options.timeZone,
    appointmentTimeZone(appointment),
    hostTimeZone(),
    DEFAULT_TIME_ZONE,
  ];
  for (const candidate of candidates) {
    if (isValidTimeZone(candidate)) return candidate;
  }
  // Unreachable while Intl knows Asia/Kolkata; UTC is the only zone every
  // runtime supports, so it is the last-resort value.
  return "UTC";
}

/** Approximate UTC instant of a wall-clock time in `zone` (two offset probes converge). */
function wallToInstant(zone: string, wall: WallTime): number {
  const naive = wallToUtcMs(wall);
  const firstGuess = naive - zoneOffsetMinutes(zone, naive) * MINUTE_MS;
  return naive - zoneOffsetMinutes(zone, firstGuess) * MINUTE_MS;
}

interface ZoneTransition {
  readonly atMs: number;
  readonly fromOffset: number;
  readonly toOffset: number;
}

/** Offset changes between two UTC instants, located to the minute by binary search. */
function findZoneTransitions(zone: string, fromMs: number, toMs: number): ZoneTransition[] {
  const transitions: ZoneTransition[] = [];
  let previousMs = fromMs;
  let previousOffset = zoneOffsetMinutes(zone, fromMs);
  for (
    let probe = fromMs + DAY_MS;
    probe <= toMs && transitions.length < MAX_VTIMEZONE_OBSERVANCES;
    probe += DAY_MS
  ) {
    const offset = zoneOffsetMinutes(zone, probe);
    if (offset !== previousOffset) {
      let lo = previousMs;
      let hi = probe;
      while (hi - lo > MINUTE_MS) {
        const mid = lo + Math.floor((hi - lo) / (2 * MINUTE_MS)) * MINUTE_MS;
        if (mid <= lo) break;
        if (zoneOffsetMinutes(zone, mid) === previousOffset) lo = mid;
        else hi = mid;
      }
      transitions.push({ atMs: hi, fromOffset: previousOffset, toOffset: offset });
    }
    previousMs = probe;
    previousOffset = offset;
  }
  return transitions;
}

/** Minimal VTIMEZONE (RFC 5545 §3.6.5) covering the exported events' dates. */
function vtimezoneLines(zone: string, firstEventMs: number, lastEventMs: number): string[] {
  const start = Date.UTC(new Date(firstEventMs).getUTCFullYear() - 1, 0, 1);
  const end = Date.UTC(new Date(lastEventMs).getUTCFullYear() + 2, 0, 1);
  const transitions = findZoneTransitions(zone, start, end);
  const offsetAtStart = zoneOffsetMinutes(zone, start);
  // Constant-offset zones (e.g. Asia/Kolkata) get the canonical 1970 anchor;
  // if the offset changed since 1970, anchor at the export window instead.
  const anchorMs = transitions.length > 0 || zoneOffsetMinutes(zone, 0) !== offsetAtStart ? start : 0;
  const anchorOffset = zoneOffsetMinutes(zone, anchorMs);

  const lines = ["BEGIN:VTIMEZONE", `TZID:${zone}`, `X-LIC-LOCATION:${zone}`];
  lines.push(
    "BEGIN:STANDARD",
    `DTSTART:${formatWall(wallFromUtc(anchorMs, anchorOffset))}`,
    `TZOFFSETFROM:${formatOffset(anchorOffset)}`,
    `TZOFFSETTO:${formatOffset(anchorOffset)}`,
    "END:STANDARD",
  );
  for (const transition of transitions) {
    // Convention: an offset increase is a DST onset. A few zones model this
    // inversely (negative DST); the observances still carry correct offsets.
    const kind = transition.toOffset >= transition.fromOffset ? "DAYLIGHT" : "STANDARD";
    lines.push(
      `BEGIN:${kind}`,
      `DTSTART:${formatWall(wallFromUtc(transition.atMs, transition.fromOffset))}`,
      `TZOFFSETFROM:${formatOffset(transition.fromOffset)}`,
      `TZOFFSETTO:${formatOffset(transition.toOffset)}`,
      `END:${kind}`,
    );
  }
  lines.push("END:VTIMEZONE");
  return lines;
}

// ---------------------------------------------------------------------------
// Content lines
// ---------------------------------------------------------------------------

/** RFC 5545 §3.3.11 TEXT escaping (newlines are normalised first). */
function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function utf8Length(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * RFC 5545 §3.1 line folding: at most 75 octets per line, continuation lines
 * start with one space. Iterates code points so a multi-byte UTF-8 sequence is
 * never split.
 */
function foldIcsLine(line: string): string {
  const out: string[] = [];
  let current = "";
  let octets = 0;
  for (const char of line) {
    const size = utf8Length(char.codePointAt(0)!);
    if (octets + size > MAX_LINE_OCTETS) {
      out.push(current);
      current = ` ${char}`;
      octets = 1 + size;
    } else {
      current += char;
      octets += size;
    }
  }
  out.push(current);
  return out.join("\r\n");
}

function assembleCalendar(zoneComponents: readonly string[][], eventComponents: readonly string[][]): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sancho Care//Clinic Appointment//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  for (const zone of zoneComponents) lines.push(...zone);
  for (const event of eventComponents) lines.push(...event);
  lines.push("END:VCALENDAR");
  // RFC 5545 §3.1: every content line is terminated by CRLF.
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------------------
// UID / SEQUENCE
// ---------------------------------------------------------------------------

function sequenceFor(options: IcsExportOptions): number {
  if (options.sequence !== undefined && Number.isFinite(options.sequence)) {
    return Math.max(0, Math.min(MAX_SEQUENCE, Math.floor(options.sequence)));
  }
  const updatedAt = parseInstant(options.updatedAt);
  if (updatedAt) {
    // The vault row has no revision counter. A timestamp-derived value is
    // monotonic in updatedAt, so a later revision always supersedes the
    // previous import instead of duplicating it (RFC 5545 §3.8.7.4).
    return Math.min(MAX_SEQUENCE, Math.floor(updatedAt.getTime() / 1000));
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function eventLines(
  appointment: ClinicAppointment,
  isHindi: boolean,
  zone: string,
  options: IcsExportOptions,
  dtstampMs: number,
): string[] {
  const start = wallStart(appointment);
  const end = addWallMinutes(start, options.durationMinutes ?? DEFAULT_DURATION_MINUTES);
  const visitKind =
    appointment.mode === "voice"
      ? isHindi
        ? "फ़ोन / वीडियो परामर्श"
        : "Voice / Video Consult"
      : isHindi
        ? "क्लिनिक अपॉइंटमेंट"
        : "Clinic Visit";
  const summary = `${visitKind} · ${appointment.doctorName}`;
  const location = isHindi ? appointment.locationHi : appointment.locationEn;
  const description = isHindi
    ? "साँचो द्वारा सहेजा गया अपॉइंटमेंट। आपकी वॉइस रिपोर्ट डॉक्टर की समीक्षा के लिए तैयार रहेगी।"
    : "Scheduled via Sancho. Your voice brief stays linked for clinician review before the visit.";

  const lines = [
    "BEGIN:VEVENT",
    // Stable identity across reschedules (§3.8.4.7): calendars replace by UID.
    `UID:${appointment.id}@sancho.local`,
    `DTSTAMP:${formatUtcStamp(dtstampMs)}`,
    `DTSTART;TZID=${zone}:${formatWall(start)}`,
    `DTEND;TZID=${zone}:${formatWall(end)}`,
    `SEQUENCE:${sequenceFor(options)}`,
  ];
  if (appointment.status === "cancelled") {
    // With no export history we cannot know whether this event was ever
    // imported; a same-UID STATUS:CANCELLED is the only export that can
    // retract a previously imported event, and is harmless otherwise.
    lines.push("STATUS:CANCELLED");
  }
  lines.push(
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(location)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
  );
  const updatedAt = parseInstant(options.updatedAt);
  if (updatedAt) lines.push(`LAST-MODIFIED:${formatUtcStamp(updatedAt.getTime())}`);
  lines.push("END:VEVENT");
  return lines;
}

function dtstampMs(options: IcsExportOptions): number {
  return (parseInstant(options.dtstamp) ?? new Date()).getTime();
}

/**
 * Builds a standards-compliant RFC 5545 `.ics` file that opens natively in
 * Apple Calendar, Android Calendar, Outlook, and Google Calendar with zero OAuth friction.
 */
export function buildAppointmentIcs(
  appointment: ClinicAppointment,
  isHindi = false,
  options: IcsExportOptions = {},
): string {
  const zone = resolveTimeZone(appointment, options);
  const instant = wallToInstant(zone, wallStart(appointment));
  return assembleCalendar(
    [vtimezoneLines(zone, instant, instant)],
    [eventLines(appointment, isHindi, zone, options, dtstampMs(options))],
  );
}

/**
 * Multi-appointment export: one VCALENDAR, one VEVENT per row, one VTIMEZONE
 * per distinct zone. Cancelled and completed rows are excluded (a bulk export
 * is for upcoming visits; per-row cancellation is handled by
 * `buildAppointmentIcs`). Date filtering is the caller's job: pass
 * `upcomingAppointments(list)` from `./store` for "upcoming" semantics.
 */
export function buildAppointmentsIcs(
  appointments: readonly ClinicAppointment[],
  isHindi = false,
  options: IcsExportOptions = {},
): string {
  const stamp = dtstampMs(options);
  const zoneRanges = new Map<string, { min: number; max: number }>();
  const events: string[][] = [];
  for (const appointment of appointments) {
    if (appointment.status === "cancelled" || appointment.status === "completed") continue;
    const zone = resolveTimeZone(appointment, options);
    const instant = wallToInstant(zone, wallStart(appointment));
    const range = zoneRanges.get(zone);
    if (range) {
      range.min = Math.min(range.min, instant);
      range.max = Math.max(range.max, instant);
    } else {
      zoneRanges.set(zone, { min: instant, max: instant });
    }
    events.push(eventLines(appointment, isHindi, zone, options, stamp));
  }
  const zones = [...zoneRanges.entries()].map(([zone, range]) => vtimezoneLines(zone, range.min, range.max));
  return assembleCalendar(zones, events);
}

/** Triggers a native `.ics` download in the browser so the OS calendar app imports the appointment. */
export function downloadAppointmentIcs(appointment: ClinicAppointment, isHindi = false): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const ics = buildAppointmentIcs(appointment, isHindi);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `sancho-visit-${appointment.dateISO}.ics`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Builds a Google Calendar quick-add URL. Google interprets `dates` in `ctz`
 * when the parameter is present (else UTC), so wall-clock parts + `ctz` keep
 * the same semantics as the TZID-based `.ics`.
 */
export function buildGoogleCalendarUrl(
  appointment: ClinicAppointment,
  isHindi = false,
  options: IcsExportOptions = {},
): string {
  const zone = resolveTimeZone(appointment, options);
  const start = wallStart(appointment);
  const end = addWallMinutes(start, options.durationMinutes ?? DEFAULT_DURATION_MINUTES);
  const visitKind = appointment.mode === "voice" ? "Voice / Video Consult" : "Clinic Visit";
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${visitKind} · ${appointment.doctorName}`,
    dates: `${formatWall(start)}/${formatWall(end)}`,
    ctz: zone,
    location: isHindi ? appointment.locationHi : appointment.locationEn,
    details: "Scheduled via Sancho Care. Bring your saved intake brief or tablet strips.",
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
