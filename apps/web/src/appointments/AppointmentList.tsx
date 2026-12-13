import { useReducer } from "react";
import { CalendarBlank } from "@phosphor-icons/react";
import { playChime } from "@/ui/sound";
import {
  cancelAppointment,
  formatAppointmentDate,
  sortAppointments,
  toLocalDateISO,
  type ClinicAppointment,
} from "./store";

/**
 * Appointment cards with a two-step cancel control. Controlled component:
 * it owns only the confirm/cancelled interaction state. Persistence is the
 * parent's job — on the second tap it calls `onAppointmentsChange` with the
 * list produced by the store's `cancelAppointment(list, id)`, and the parent
 * saves that list to the encrypted vault (no persistence happens here).
 * Not yet mounted by any parent screen — see merge notes in the PR/return.
 */

export interface AppointmentListProps {
  readonly appointments: readonly ClinicAppointment[];
  readonly isHindi: boolean;
  readonly languageTag: string;
  /** Receives the full next list from `cancelAppointment(...)` after a confirmed cancel. */
  readonly onAppointmentsChange?: (next: readonly ClinicAppointment[]) => void;
  /** "Today" for upcoming/past decisions; defaults to the real today. */
  readonly baseDate?: Date;
}

/** True only for a not-yet-cancelled, not-completed appointment dated today or later. */
export function isCancellableAppointment(
  appt: ClinicAppointment,
  baseDate: Date = new Date(),
): boolean {
  return (
    appt.status !== "cancelled" &&
    appt.status !== "completed" &&
    appt.dateISO >= toLocalDateISO(baseDate)
  );
}

/**
 * Appointments shown as cards: everything except cancelled ones (whether the
 * store already marked them cancelled or this component just cancelled them),
 * in date/slot order. Past and completed appointments stay visible (without
 * a cancel control).
 */
export function visibleAppointments(
  list: readonly ClinicAppointment[],
  cancelledIds: readonly string[],
): readonly ClinicAppointment[] {
  const cancelled = new Set(cancelledIds);
  return sortAppointments(
    list.filter((item) => item.status !== "cancelled" && !cancelled.has(item.id)),
  );
}

export interface AppointmentCancelState {
  readonly confirmingId: string | null;
  readonly cancelledIds: readonly string[];
}

export const INITIAL_APPOINTMENT_CANCEL_STATE: AppointmentCancelState = {
  confirmingId: null,
  cancelledIds: [],
};

export type AppointmentCancelAction =
  | { readonly type: "request"; readonly id: string }
  | { readonly type: "keep"; readonly id: string }
  | { readonly type: "confirm"; readonly id: string };

/**
 * The exact actions the card buttons dispatch. First tap only arms the
 * confirmation (`request`); `confirm` is a no-op unless that appointment is
 * the one currently armed, so a single tap can never cancel.
 */
export function appointmentCancelReducer(
  state: AppointmentCancelState,
  action: AppointmentCancelAction,
): AppointmentCancelState {
  switch (action.type) {
    case "request":
      return { ...state, confirmingId: action.id };
    case "keep":
      return state.confirmingId === action.id ? { ...state, confirmingId: null } : state;
    case "confirm":
      if (state.confirmingId !== action.id) return state;
      return {
        confirmingId: null,
        cancelledIds: state.cancelledIds.includes(action.id)
          ? state.cancelledIds
          : [...state.cancelledIds, action.id],
      };
  }
}

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function AppointmentList({
  appointments,
  isHindi,
  languageTag,
  onAppointmentsChange,
  baseDate = new Date(),
}: AppointmentListProps): React.JSX.Element {
  const [cancelState, dispatch] = useReducer(
    appointmentCancelReducer,
    INITIAL_APPOINTMENT_CANCEL_STATE,
  );

  const visible = visibleAppointments(appointments, cancelState.cancelledIds);
  const statusText =
    cancelState.cancelledIds.length > 0
      ? isHindi
        ? "अपॉइंटमेंट रद्द कर दिया गया है।"
        : "Appointment cancelled."
      : "";

  const requestCancel = (id: string) => {
    playChime("tap");
    dispatch({ type: "request", id });
  };

  const keepAppointment = (id: string) => {
    playChime("tap");
    dispatch({ type: "keep", id });
  };

  const confirmCancel = (id: string) => {
    playChime("tap");
    dispatch({ type: "confirm", id });
    onAppointmentsChange?.(cancelAppointment(appointments, id));
  };

  const cancelButtonClass =
    "press inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-danger/45 bg-danger/10 px-4 text-sm font-semibold text-danger transition-colors hover:bg-danger/15 " +
    FOCUS_RING;

  return (
    <div className="grid gap-3">
      <p
        role="status"
        aria-live="polite"
        className={
          statusText ? "px-1 text-sm font-medium text-ink" : "sr-only"
        }
      >
        {statusText}
      </p>

      {visible.length === 0 ? (
        <p className="rounded-2xl border border-border/25 bg-surface/50 px-4 py-3 text-sm text-ink-muted">
          {isHindi ? "अभी कोई अपॉइंटमेंट नहीं है।" : "No appointments yet."}
        </p>
      ) : (
        <ul className="grid gap-3">
          {visible.map((appt) => {
            const cancellable = isCancellableAppointment(appt, baseDate);
            const confirming = cancelState.confirmingId === appt.id;
            return (
              <li
                key={appt.id}
                className="rounded-2xl border border-border/35 bg-canvas p-4 shadow-xs"
              >
                <div className="flex items-start gap-3">
                  <span
                    className="grid size-11 shrink-0 place-items-center rounded-xl border border-border/25 bg-surface text-primary"
                    aria-hidden="true"
                  >
                    <CalendarBlank size={20} weight="duotone" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink tabular-nums">
                      {formatAppointmentDate(appt.dateISO, languageTag)} · {appt.timeSlot}
                    </p>
                    <p className="text-sm text-ink-muted">{appt.doctorName}</p>
                    <p className="text-xs text-ink-muted">
                      {isHindi ? appt.locationHi : appt.locationEn} ·{" "}
                      {appt.mode === "clinic"
                        ? isHindi
                          ? "क्लिनिक विज़िट"
                          : "Clinic visit"
                        : isHindi
                          ? "वॉइस / वीडियो"
                          : "Voice / Video"}
                    </p>
                  </div>
                </div>

                {cancellable ? (
                  confirming ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => confirmCancel(appt.id)}
                        className={`${cancelButtonClass} flex-1`}
                      >
                        <span>
                          {isHindi
                            ? "रद्द करने के लिए फिर से टैप करें"
                            : "Tap again to confirm cancel"}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => keepAppointment(appt.id)}
                        className={`press inline-flex min-h-12 items-center justify-center rounded-xl border border-border/25 bg-canvas px-4 text-sm font-semibold text-ink transition-colors hover:bg-surface ${FOCUS_RING}`}
                      >
                        <span>{isHindi ? "अपॉइंटमेंट रखें" : "Keep appointment"}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => requestCancel(appt.id)}
                      className={`${cancelButtonClass} mt-3 w-full`}
                    >
                      <span>{isHindi ? "अपॉइंटमेंट रद्द करें" : "Cancel appointment"}</span>
                    </button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
