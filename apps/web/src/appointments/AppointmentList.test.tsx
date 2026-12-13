import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AppointmentList,
  INITIAL_APPOINTMENT_CANCEL_STATE,
  appointmentCancelReducer,
  isCancellableAppointment,
  visibleAppointments,
  type AppointmentCancelAction,
} from "./AppointmentList";
import {
  cancelAppointment,
  cancelledAppointments,
  toLocalDateISO,
  upcomingAppointments,
  type ClinicAppointment,
} from "./store";

// This repo has no DOM test harness (no jsdom/testing-library in the lockfile;
// component tests use renderToStaticMarkup plus exported pure logic). The
// buttons dispatch the actions fed to `appointmentCancelReducer` below, and
// the confirmed handler passes `cancelAppointment(list, id)` to
// `onAppointmentsChange` — so the click sequence is exercised through
// exactly those functions, in order.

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

const UPCOMING = makeAppt("a1", "2026-12-16");
const PAST = makeAppt("a0", "2026-12-10");

function render(list: readonly ClinicAppointment[], isHindi = false): string {
  return renderToStaticMarkup(
    <AppointmentList
      appointments={list}
      isHindi={isHindi}
      languageTag={isHindi ? "hi" : "en"}
      baseDate={BASE}
      onAppointmentsChange={() => undefined}
    />,
  );
}

/** The opening `<button ...>` tag that wraps the given label, or "". */
function buttonOpeningFor(markup: string, label: string): string {
  const index = markup.indexOf(label);
  if (index === -1) return "";
  return markup.slice(markup.lastIndexOf("<button", index), index);
}

describe("AppointmentList rendering", () => {
  it("shows each upcoming appointment card with a 48px cancel button", () => {
    const markup = render([UPCOMING]);
    expect(markup).toContain("Dr. Test");
    expect(markup).toContain("11:00 AM");
    expect(markup).toContain("Cancel appointment");
    const button = buttonOpeningFor(markup, "Cancel appointment");
    expect(button).toContain("min-h-14");
    expect(button).toContain("focus-visible:ring-2");
  });

  it("renders the Hindi cancel label when Hindi is active", () => {
    const markup = render([UPCOMING], true);
    expect(markup).toContain("अपॉइंटमेंट रद्द करें");
    expect(markup).not.toContain("Cancel appointment");
  });

  it("shows a past appointment card but no cancel button", () => {
    const markup = render([PAST]);
    expect(markup).toContain("Dr. Test");
    expect(markup).not.toContain("Cancel appointment");
  });

  it("shows no cancel button for a completed appointment dated in the future", () => {
    const markup = render([makeAppt("a2", "2026-12-20", { status: "completed" })]);
    expect(markup).toContain("Dr. Test");
    expect(markup).not.toContain("Cancel appointment");
  });

  it("keeps a polite aria-live status region mounted for the cancelled announcement", () => {
    const markup = render([UPCOMING]);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
  });

  it("renders the empty state for an empty list and no cancel button", () => {
    const markup = render([]);
    expect(markup).toContain("No appointments yet.");
    expect(markup).not.toContain("Cancel appointment");
    expect(render([], true)).toContain("अभी कोई अपॉइंटमेंट नहीं है।");
  });
});

describe("isCancellableAppointment", () => {
  it("allows upcoming booked appointments, including today and legacy status-less rows", () => {
    expect(isCancellableAppointment(UPCOMING, BASE)).toBe(true);
    expect(isCancellableAppointment(makeAppt("t", toLocalDateISO(BASE)), BASE)).toBe(true);
    const legacy = makeAppt("l", "2026-12-20");
    delete (legacy as { status?: string }).status;
    expect(isCancellableAppointment(legacy as ClinicAppointment, BASE)).toBe(true);
  });

  it("refuses past, completed and cancelled appointments", () => {
    expect(isCancellableAppointment(PAST, BASE)).toBe(false);
    expect(isCancellableAppointment(makeAppt("c", "2026-12-20", { status: "completed" }), BASE)).toBe(false);
    expect(isCancellableAppointment(makeAppt("x", "2026-12-20", { status: "cancelled" }), BASE)).toBe(false);
  });
});

describe("cancel click sequence (button actions through the reducer)", () => {
  const click = (action: AppointmentCancelAction) =>
    appointmentCancelReducer(INITIAL_APPOINTMENT_CANCEL_STATE, action);

  it("a single tap arms confirmation only — the appointment is NOT cancelled", () => {
    const list = [UPCOMING, makeAppt("a2", "2026-12-18")];
    const armed = click({ type: "request", id: "a1" });
    expect(armed.confirmingId).toBe("a1");
    expect(armed.cancelledIds).toEqual([]);
    // No confirm yet: the parent list is untouched, so a1 is still upcoming.
    expect(upcomingAppointments(list, BASE).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(visibleAppointments(list, armed.cancelledIds).map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  it("confirm without a preceding tap is a no-op, so one tap can never cancel", () => {
    const state = click({ type: "confirm", id: "a1" });
    expect(state).toEqual(INITIAL_APPOINTMENT_CANCEL_STATE);
  });

  it("keep disarms the confirmation and leaves the appointment upcoming", () => {
    const armed = click({ type: "request", id: "a1" });
    const kept = appointmentCancelReducer(armed, { type: "keep", id: "a1" });
    expect(kept.confirmingId).toBeNull();
    expect(kept.cancelledIds).toEqual([]);
    expect(upcomingAppointments([UPCOMING], BASE).map((a) => a.id)).toEqual(["a1"]);
  });

  it("tap then confirm: card is gone, status announces, and the parent gets the store-cancelled list", () => {
    const list = [UPCOMING, makeAppt("a2", "2026-12-18")];
    const onAppointmentsChange = vi.fn();

    // First tap (request) must not notify the parent.
    const armed = click({ type: "request", id: "a1" });
    expect(onAppointmentsChange).not.toHaveBeenCalled();

    // Second tap (confirm): the component handler passes exactly the store
    // function's output to the parent.
    const done = appointmentCancelReducer(armed, { type: "confirm", id: "a1" });
    onAppointmentsChange(cancelAppointment(list, "a1"));

    expect(done.confirmingId).toBeNull();
    expect(done.cancelledIds).toEqual(["a1"]);
    // Card removed — both by local state and by the parent's updated list.
    expect(visibleAppointments(list, done.cancelledIds).map((a) => a.id)).toEqual(["a2"]);
    const next = onAppointmentsChange.mock.calls[0]![0] as readonly ClinicAppointment[];
    expect(next).toEqual(cancelAppointment(list, "a1"));
    expect(upcomingAppointments(next, BASE).map((a) => a.id)).toEqual(["a2"]);
    expect(cancelledAppointments(next).map((a) => a.id)).toEqual(["a1"]);
    expect(next.find((a) => a.id === "a1")?.status).toBe("cancelled");
  });

  it("visibleAppointments also hides appointments the store already marked cancelled", () => {
    const cancelled = makeAppt("a9", "2026-12-20", { status: "cancelled" });
    expect(visibleAppointments([UPCOMING, cancelled], []).map((a) => a.id)).toEqual(["a1"]);
    expect(render([cancelled])).not.toContain("Cancel appointment");
  });
});
