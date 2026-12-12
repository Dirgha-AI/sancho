import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AppointmentRecordV1,
  applyReminderConfirmation,
  computeReminderSchedule,
  createReminderTriggerStates,
  createUuidV4,
  evaluateReminderEscalation,
  markReminderDelivered,
  nextReminderDue,
  resolveReminderChannel,
  type AppointmentReminderTriggerState,
  type ScheduledAppointmentReminder,
} from "../../src/index.js";

// All instants below are pinned literals (fake clock = injected `nowISO`).
// Asia/Kolkata is UTC+5:30 year-round: 11:00 IST == 05:30Z, 08:00 IST == 02:30Z.
const IST = "Asia/Kolkata";
const NOW_EARLY = "2026-12-18T00:00:00.000Z";

function appt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    tenantId: "org-a",
    patientSubjectId: "synthetic-patient",
    startsAt: "2026-12-20T05:30:00.000Z", // 11:00 IST, 2026-12-20
    endsAt: "2026-12-20T06:00:00.000Z",
    status: "scheduled",
    source: "api",
    createdBy: "synthetic-patient",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    ...overrides,
  };
}

function scheduleFor(overrides: Record<string, unknown> = {}, nowISO = NOW_EARLY, tz = IST) {
  return computeReminderSchedule(appt(overrides) as never, tz, nowISO);
}

function byKind(schedule: readonly ScheduledAppointmentReminder[], kind: string) {
  const entry = schedule.find((candidate) => candidate.kind === kind);
  if (entry === undefined) throw new Error(`missing ${kind}`);
  return entry;
}

describe("computeReminderSchedule triggers (IST)", () => {
  it("fires T-24h, day-of morning 08:00 local, and T-2h, sorted, in-app by default", () => {
    const schedule = scheduleFor();
    expect(schedule.map((entry) => entry.kind)).toEqual(["t_minus_24h", "day_of_morning", "t_minus_2h"]);
    expect(byKind(schedule, "t_minus_24h")).toMatchObject({
      fireAtISO: "2026-12-19T05:30:00.000Z", // Dec 19, 11:00 IST
      channel: "in_app",
      quietDeferred: false,
    });
    expect(byKind(schedule, "day_of_morning")).toMatchObject({
      fireAtISO: "2026-12-20T02:30:00.000Z", // Dec 20, 08:00 IST
      quietDeferred: false,
    });
    expect(byKind(schedule, "t_minus_2h")).toMatchObject({
      fireAtISO: "2026-12-20T03:30:00.000Z", // Dec 20, 09:00 IST
      quietDeferred: false,
    });
  });

  it("converts a negative-offset zone generically (America/New_York, EST in December)", () => {
    // 11:00 EST == 16:00Z
    const schedule = scheduleFor(
      { startsAt: "2026-12-20T16:00:00.000Z", endsAt: "2026-12-20T16:30:00.000Z" },
      NOW_EARLY,
      "America/New_York",
    );
    expect(byKind(schedule, "t_minus_24h").fireAtISO).toBe("2026-12-19T16:00:00.000Z");
    expect(byKind(schedule, "day_of_morning").fireAtISO).toBe("2026-12-20T13:00:00.000Z"); // 08:00 EST
    expect(byKind(schedule, "t_minus_2h").fireAtISO).toBe("2026-12-20T14:00:00.000Z"); // 09:00 EST
  });

  it("omits day-of morning when it would duplicate T-2h (10:00 IST appointment)", () => {
    const schedule = scheduleFor({ startsAt: "2026-12-20T04:30:00.000Z", endsAt: "2026-12-20T05:00:00.000Z" });
    expect(schedule.map((entry) => entry.kind)).toEqual(["t_minus_24h", "t_minus_2h"]);
    expect(byKind(schedule, "t_minus_2h").fireAtISO).toBe("2026-12-20T02:30:00.000Z"); // the 08:00 IST moment
  });

  it("omits day-of morning for a pre-08:00 appointment (T-2h covers that morning)", () => {
    // 07:30 IST == 02:00Z; T-2h raw is 05:30 IST (quiet) -> deferred to 07:00 IST == 01:30Z, still before start.
    const schedule = scheduleFor({ startsAt: "2026-12-20T02:00:00.000Z", endsAt: "2026-12-20T02:30:00.000Z" });
    expect(schedule.map((entry) => entry.kind)).toEqual(["t_minus_24h", "t_minus_2h"]);
    expect(byKind(schedule, "t_minus_2h")).toMatchObject({
      fireAtISO: "2026-12-20T01:30:00.000Z",
      quietDeferred: true,
    });
  });

  it("returns no triggers for terminal or already-ended appointments", () => {
    expect(scheduleFor({ status: "cancelled" })).toEqual([]);
    expect(scheduleFor({ status: "completed" })).toEqual([]);
    expect(scheduleFor({ status: "no_show" })).toEqual([]);
    expect(scheduleFor({}, "2026-12-20T06:00:00.000Z")).toEqual([]); // now == endsAt
  });

  it("is idempotent: recomputation (any now before the end) yields the identical schedule", () => {
    const first = scheduleFor();
    expect(scheduleFor()).toEqual(first);
    expect(scheduleFor({}, "2026-12-19T12:00:00.000Z")).toEqual(first);
    expect(scheduleFor({}, "2026-12-20T05:00:00.000Z")).toEqual(first);
  });

  it("rejects an invalid time zone and an invalid now instant", () => {
    expect(() => scheduleFor({}, NOW_EARLY, "Not/AZone")).toThrow(/invalid patient time zone/);
    expect(() => scheduleFor({}, "not-a-date")).toThrow(/invalid now instant/);
  });
});

describe("quiet hours 21:00-07:00 local", () => {
  it("defers a 22:30 T-24h across midnight to next-day 07:00 local", () => {
    // 22:30 IST Dec 20 == 17:00Z; T-24h raw Dec 19 22:30 IST -> Dec 20 07:00 IST == 01:30Z.
    const schedule = scheduleFor({ startsAt: "2026-12-20T17:00:00.000Z", endsAt: "2026-12-20T17:30:00.000Z" });
    expect(byKind(schedule, "t_minus_24h")).toMatchObject({
      fireAtISO: "2026-12-20T01:30:00.000Z",
      quietDeferred: true,
    });
    expect(byKind(schedule, "day_of_morning").fireAtISO).toBe("2026-12-20T02:30:00.000Z");
    expect(byKind(schedule, "t_minus_2h").fireAtISO).toBe("2026-12-20T15:00:00.000Z"); // 20:30 IST, not quiet
  });

  it("defers an early-morning trigger to same-day 07:00, but never past the appointment start", () => {
    // 06:30 IST Dec 20 == 01:00Z. T-24h raw Dec 19 06:30 IST -> Dec 19 07:00 IST (01:30Z).
    // T-2h raw Dec 20 04:30 IST would defer to 07:00 IST == 01:30Z Dec 20, at/after the
    // 01:00Z start, so the original quiet instant is kept instead.
    const schedule = scheduleFor({ startsAt: "2026-12-20T01:00:00.000Z", endsAt: "2026-12-20T01:30:00.000Z" });
    expect(byKind(schedule, "t_minus_24h")).toMatchObject({
      fireAtISO: "2026-12-19T01:30:00.000Z",
      quietDeferred: true,
    });
    expect(byKind(schedule, "t_minus_2h")).toMatchObject({
      fireAtISO: "2026-12-19T23:00:00.000Z",
      quietDeferred: false,
    });
  });
});

describe("channel priority (modelled only; nothing is sent)", () => {
  it("defaults to in-app, then local notification, then external only when opted in", () => {
    expect(resolveReminderChannel(undefined)).toBe("in_app");
    expect(resolveReminderChannel({})).toBe("in_app");
    expect(resolveReminderChannel({ inApp: false, localNotification: true, externalOptedIn: true })).toBe("local_notification");
    expect(resolveReminderChannel({ inApp: false, externalOptedIn: true })).toBe("external");
    expect(resolveReminderChannel({ inApp: false })).toBe("in_app"); // in-app surface always exists
    expect(resolveReminderChannel({ externalOptedIn: true })).toBe("in_app"); // priority: in-app wins
  });

  it("reads preferences from the appointment record and options override them", () => {
    const fromRecord = scheduleFor({ reminderPreferences: { inApp: false, localNotification: true } });
    expect(fromRecord[0]?.channel).toBe("local_notification");
    const overridden = computeReminderSchedule(
      appt({ reminderPreferences: { inApp: false, localNotification: true } }) as never,
      IST,
      NOW_EARLY,
      { channels: { inApp: false, externalOptedIn: true } },
    );
    expect(overridden[0]?.channel).toBe("external");
  });
});

describe("nextReminderDue + missedLate", () => {
  const schedule = scheduleFor();
  const t24 = byKind(schedule, "t_minus_24h");

  it("is null before the first trigger, due exactly at fire time (not late)", () => {
    const states = createReminderTriggerStates(schedule);
    expect(nextReminderDue(schedule, "2026-12-19T05:29:00.000Z", states)).toBeNull();
    expect(nextReminderDue(schedule, t24.fireAtISO, states)).toMatchObject({
      kind: "t_minus_24h",
      missedLate: false,
    });
  });

  it("fires late with missedLate=true when evaluated after the instant (never dropped)", () => {
    const states = createReminderTriggerStates(schedule);
    expect(nextReminderDue(schedule, "2026-12-20T00:00:00.000Z", states)).toMatchObject({
      kind: "t_minus_24h",
      missedLate: true,
    });
  });

  it("skips delivered triggers and returns the earliest remaining due one", () => {
    let states = createReminderTriggerStates(schedule);
    const delivered = markReminderDelivered(states[0]!, t24.fireAtISO);
    states = states.map((state) => (state.kind === "t_minus_24h" ? delivered : state));
    expect(nextReminderDue(schedule, "2026-12-19T06:00:00.000Z", states)).toBeNull();
    // Both morning (02:30Z) and T-2h (03:30Z) are past at 04:00Z: morning is earliest.
    expect(nextReminderDue(schedule, "2026-12-20T04:00:00.000Z", states)).toMatchObject({
      kind: "day_of_morning",
      missedLate: true,
    });
  });

  it("ignores stale states whose fireAtISO no longer matches (reschedule)", () => {
    const stale: AppointmentReminderTriggerState[] = [
      { kind: "t_minus_24h", fireAtISO: "2026-12-18T05:30:00.000Z", channel: "in_app", deliveredAtISO: "2026-12-18T05:30:00.000Z" },
    ];
    expect(nextReminderDue(schedule, t24.fireAtISO, stale)).toMatchObject({ kind: "t_minus_24h", missedLate: false });
  });
});

describe("delivery + confirmation transitions", () => {
  const schedule = scheduleFor();
  const fresh = createReminderTriggerStates(schedule)[0]!;

  it("markReminderDelivered stamps first delivery and derives missedLate; re-marking is a no-op", () => {
    const onTime = markReminderDelivered(fresh, fresh.fireAtISO);
    expect(onTime.deliveredAtISO).toBe(fresh.fireAtISO);
    expect(onTime.missedLate).toBeUndefined();
    const late = markReminderDelivered(fresh, "2026-12-19T09:30:00.000Z");
    expect(late.missedLate).toBe(true);
    expect(markReminderDelivered(late, "2026-12-19T10:00:00.000Z")).toBe(late);
    expect(fresh.deliveredAtISO).toBeUndefined(); // input untouched
  });

  it("confirmed is terminal; didnt_catch/unsure may be revised by a later tap", () => {
    const delivered = markReminderDelivered(fresh, fresh.fireAtISO);
    const unsure = applyReminderConfirmation(delivered, "unsure", "2026-12-19T06:00:00.000Z");
    expect(unsure.confirmation).toBe("unsure");
    expect(unsure.escalationFlaggedAtISO).toBe("2026-12-19T06:00:00.000Z");
    const confirmed = applyReminderConfirmation(unsure, "confirmed", "2026-12-19T07:00:00.000Z");
    expect(confirmed.confirmation).toBe("confirmed");
    expect(confirmed.confirmationAtISO).toBe("2026-12-19T07:00:00.000Z");
    expect(applyReminderConfirmation(confirmed, "unsure", "2026-12-19T08:00:00.000Z")).toBe(confirmed);

    const didntCatch = applyReminderConfirmation(delivered, "didnt_catch", "2026-12-19T06:05:00.000Z");
    expect(didntCatch.confirmation).toBe("didnt_catch");
    expect(didntCatch.escalationFlaggedAtISO).toBeUndefined();
    expect(applyReminderConfirmation(didntCatch, "confirmed", "2026-12-19T06:10:00.000Z").confirmation).toBe("confirmed");
  });

  it("rejects unknown confirmation values and invalid instants", () => {
    const bad = "maybe" as never;
    expect(() => applyReminderConfirmation(fresh, bad, "2026-12-19T06:00:00.000Z")).toThrow(/unknown confirmation/);
    expect(() => applyReminderConfirmation(fresh, "confirmed", "junk")).toThrow(/invalid now instant/);
  });
});

describe("escalation evaluation", () => {
  const schedule = scheduleFor();
  const dayOf = byKind(schedule, "day_of_morning"); // 2026-12-20T02:30:00.000Z

  function statesWith(patch: (states: AppointmentReminderTriggerState[]) => AppointmentReminderTriggerState[]) {
    return patch([...createReminderTriggerStates(schedule)]);
  }

  it("flags an unsure response immediately, on any trigger", () => {
    const states = statesWith((all) =>
      all.map((state) =>
        state.kind === "t_minus_24h"
          ? applyReminderConfirmation(markReminderDelivered(state, state.fireAtISO), "unsure", "2026-12-19T06:00:00.000Z")
          : state,
      ),
    );
    expect(evaluateReminderEscalation(schedule, states, "2026-12-19T06:30:00.000Z")).toMatchObject({
      due: true,
      reason: "unsure",
      kind: "t_minus_24h",
      escalateAtISO: "2026-12-19T06:00:00.000Z",
    });
  });

  it("escalates no-confirmation only at day-of + 2h, and a confirmation cancels that path", () => {
    const delivered = statesWith((all) =>
      all.map((state) => (state.kind === "day_of_morning" ? markReminderDelivered(state, state.fireAtISO) : state)),
    );
    expect(evaluateReminderEscalation(schedule, delivered, "2026-12-20T04:29:00.000Z").due).toBe(false);
    expect(evaluateReminderEscalation(schedule, delivered, "2026-12-20T04:30:00.000Z")).toMatchObject({
      due: true,
      reason: "no_confirmation",
      kind: "day_of_morning",
      escalateAtISO: "2026-12-20T04:30:00.000Z", // 02:30Z + 2h
    });

    const confirmed = delivered.map((state) =>
      state.kind === "day_of_morning" ? applyReminderConfirmation(state, "confirmed", "2026-12-20T03:00:00.000Z") : state,
    );
    expect(evaluateReminderEscalation(schedule, confirmed, "2026-12-20T09:00:00.000Z").due).toBe(false);

    const didntCatch = delivered.map((state) =>
      state.kind === "day_of_morning" ? applyReminderConfirmation(state, "didnt_catch", "2026-12-20T03:00:00.000Z") : state,
    );
    // didnt_catch is a response: it does not trip the no-confirm timer.
    expect(evaluateReminderEscalation(schedule, didntCatch, "2026-12-20T09:00:00.000Z").due).toBe(false);
    expect(dayOf.fireAtISO).toBe("2026-12-20T02:30:00.000Z");
  });

  it("never escalates with no schedule (terminal/ended appointment)", () => {
    expect(evaluateReminderEscalation([], [], "2026-12-20T09:00:00.000Z")).toEqual({
      due: false,
      reason: null,
      kind: null,
      fireAtISO: null,
      escalateAtISO: null,
    });
  });
});

describe("additive record fields (back-compat)", () => {
  it("parses records with and without patientTimeZone/reminderPreferences", () => {
    expect(AppointmentRecordV1.safeParse(appt()).success).toBe(true);
    const withPrefs = AppointmentRecordV1.parse(
      appt({ patientTimeZone: "Asia/Kolkata", reminderPreferences: { externalOptedIn: true } }),
    );
    expect(withPrefs.patientTimeZone).toBe("Asia/Kolkata");
    expect(withPrefs.reminderPreferences).toEqual({ externalOptedIn: true });
  });

  it("rejects unknown preference keys and non-boolean flags", () => {
    expect(AppointmentRecordV1.safeParse(appt({ reminderPreferences: { sms: true } })).success).toBe(false);
    expect(AppointmentRecordV1.safeParse(appt({ reminderPreferences: { inApp: "yes" } })).success).toBe(false);
  });
});

describe("purity guard", () => {
  it("reminders.ts never reads the wall clock (now is always injected)", () => {
    const source = readFileSync(fileURLToPath(new URL("../../src/appointments/reminders.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/\bDate\.now\(\)/);
    expect(source).not.toMatch(/\bnew Date\(\)/);
  });
});
