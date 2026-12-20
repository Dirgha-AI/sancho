import { useMemo, useState } from "react";
import { ArrowUpRight, CalendarCheck, Clock, DownloadSimple, Hospital, X } from "@phosphor-icons/react";
import { PhoneCall } from "../ui/glyph";
import { InfoTip } from "@/ui/InfoTip";
import { playChime } from "@/ui/sound";
import { buildGoogleCalendarUrl, downloadAppointmentIcs } from "./ics";
import {
  AVAILABLE_TIME_SLOTS,
  formatAppointmentDate,
  toLocalDateISO,
  upcomingCalendarDays,
  type ClinicAppointment,
} from "./store";

export interface AppointmentCalendarProps {
  readonly open: boolean;
  readonly isHindi: boolean;
  readonly languageTag: string;
  readonly appointment: ClinicAppointment;
  readonly onBooked: (next: ClinicAppointment) => void;
  readonly onClose: () => void;
  /**
   * Honest-slot confirmation: when a voice request named a clock
   * time that is not an offered slot, the calendar opens pre-selected to the
   * requested date + nearest offered slot and shows `requestedTimeLabel`.
   * Nothing is booked until the user presses "Confirm appointment" here —
   * the requested time is never silently snapped to an offered slot.
   */
  readonly initialDateISO?: string;
  readonly initialSlot?: string;
  readonly requestedTimeLabel?: string;
  readonly nearestSlots?: readonly string[];
}

export function AppointmentCalendar({
  open,
  isHindi,
  languageTag,
  appointment,
  onBooked,
  onClose,
  initialDateISO,
  initialSlot,
  requestedTimeLabel,
  nearestSlots,
}: AppointmentCalendarProps): React.JSX.Element | null {
  const days = useMemo(() => upcomingCalendarDays(new Date(), 14), []);
  const [selectedDateISO, setSelectedDateISO] = useState(initialDateISO ?? appointment.dateISO);
  const [selectedSlot, setSelectedSlot] = useState(initialSlot ?? appointment.timeSlot);
  const [mode, setMode] = useState<"clinic" | "voice">(appointment.mode);

  if (!open) return null;

  const locale = isHindi ? "hi-IN" : "en-IN";
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    days[0] ?? new Date(),
  );

  const previewAppointment: ClinicAppointment = {
    ...appointment,
    dateISO: selectedDateISO,
    timeSlot: selectedSlot,
    mode,
  };

  const confirm = () => {
    // Reschedule semantics: confirming in the calendar moves the SAME
    // appointment (stable id); parents persist via the encrypted vault in
    // `onBooked` (bookAppointment replaces by id in the list model).
    const next: ClinicAppointment = {
      ...previewAppointment,
      id: appointment.id,
      status: "booked",
    };
    playChime("success");
    onBooked(next);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="appt-calendar-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/35 p-0 backdrop-blur-xs sm:items-center sm:p-4"
    >
      <div className="calm-enter w-full max-w-md rounded-t-3xl border border-border/25 bg-canvas p-6 shadow-soft sm:rounded-2xl">
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-border/40 sm:hidden" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/25 bg-surface text-primary">
              <CalendarCheck size={20} weight="duotone" aria-hidden="true" />
            </span>
            <div>
              <h2 id="appt-calendar-title" className="font-display text-lg font-semibold text-ink">
                {isHindi ? "डॉक्टर अपॉइंटमेंट चुनें" : "Schedule clinic visit"}
              </h2>
              <p className="text-xs text-ink-muted">
                {appointment.doctorName} · {isHindi ? appointment.locationHi : appointment.locationEn}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <InfoTip
              label={isHindi ? "अपॉइंटमेंट की जानकारी" : "How visits work"}
              body={
                isHindi
                  ? "तारीख और समय चुनते ही आपका अगला अपॉइंटमेंट सहेज लिया जाएगा। आप इसे अपने फ़ोन कैलेंडर (.ics) में भी जोड़ सकते हैं।"
                  : "Pick a date and slot. Your voice brief stays linked, and you can add the visit to your device calendar (.ics) or Google Calendar."
              }
            />
            <button
              type="button"
              onClick={onClose}
              aria-label={isHindi ? "बंद करें" : "Close calendar"}
              className="inline-flex size-11 items-center justify-center rounded-xl text-ink-muted hover:bg-surface hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X size={20} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>

        {requestedTimeLabel ? (
          <p
            role="note"
            className="mt-4 rounded-xl border border-border/25 bg-surface/60 px-4 py-3 text-xs leading-relaxed text-ink"
          >
            {isHindi
              ? `आपने ${requestedTimeLabel} माँगा था — यह समय उपलब्ध नहीं है। सबसे पास के समय: ${(nearestSlots ?? []).join(", ")}। नीचे एक समय चुनकर "पक्का करें" दबाएँ — अभी कुछ बुक नहीं हुआ है।`
              : `You asked for ${requestedTimeLabel} — that time isn't offered. Nearest available slots: ${(nearestSlots ?? []).join(", ")}. Pick one below and press Confirm — nothing is booked yet.`}
          </p>
        ) : null}

        {/* Visit type */}
        <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-xl bg-surface p-1">
          <button
            type="button"
            onClick={() => {
              playChime("tap");
              setMode("clinic");
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors whitespace-nowrap ${
              mode === "clinic" ? "bg-canvas text-primary shadow-xs" : "text-ink-muted hover:text-ink"
            }`}
          >
            <Hospital size={16} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "क्लिनिक जाएँ" : "Clinic visit"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              playChime("tap");
              setMode("voice");
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors whitespace-nowrap ${
              mode === "voice" ? "bg-canvas text-primary shadow-xs" : "text-ink-muted hover:text-ink"
            }`}
          >
            <PhoneCall size={16} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "फ़ोन / वीडियो" : "Voice / Video"}</span>
          </button>
        </div>

        {/* Calendar dates */}
        <div className="mt-5">
          <p className="mb-2.5 text-sm font-semibold text-ink">{monthLabel}</p>
          <div className="grid grid-cols-7 gap-1.5">
            {days.map((d) => {
              const iso = toLocalDateISO(d);
              const selected = iso === selectedDateISO;
              const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(d);
              const dayNum = d.getDate();
              return (
                <button
                  key={iso}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    playChime("tap");
                    setSelectedDateISO(iso);
                  }}
                  className={`press flex min-h-12 flex-col items-center justify-center rounded-xl border text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground font-semibold"
                      : "border-border/20 bg-surface/50 text-ink hover:bg-surface"
                  }`}
                >
                  <span className={`text-[10px] ${selected ? "text-primary-foreground/85" : "text-ink-muted"}`}>
                    {weekday}
                  </span>
                  <span className="text-sm tabular-nums">{dayNum}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Time slots */}
        <div className="mt-5">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
            <Clock size={15} weight="duotone" className="text-primary" aria-hidden="true" />
            <span>{isHindi ? "समय चुनें" : "Choose a time"}</span>
          </p>
          <div className="grid grid-cols-2 gap-2">
            {AVAILABLE_TIME_SLOTS.map((slot) => {
              const active = slot === selectedSlot;
              return (
                <button
                  key={slot}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    playChime("tap");
                    setSelectedSlot(slot);
                  }}
                  className={`press min-h-11 rounded-xl border px-3 text-sm font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring whitespace-nowrap ${
                    active
                      ? "border-primary bg-primary/10 text-primary font-semibold"
                      : "border-border/25 bg-canvas text-ink hover:bg-surface"
                  }`}
                >
                  {slot}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-border/20 bg-surface/50 px-4 py-3 text-xs text-ink-muted">
          <span>{isHindi ? "चुना गया समय:" : "Selected:"}</span>
          <strong className="text-sm font-semibold text-ink tabular-nums">
            {formatAppointmentDate(selectedDateISO, languageTag)} · {selectedSlot}
          </strong>
        </div>

        <button
          type="button"
          onClick={confirm}
          className="press mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-6 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CalendarCheck size={18} weight="duotone" aria-hidden="true" />
          <span>{isHindi ? "अपॉइंटमेंट पक्का करें" : "Confirm appointment"}</span>
        </button>

        {/* Native OS calendar export row */}
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/15 pt-3 text-xs">
          <button
            type="button"
            onClick={() => {
              playChime("tap");
              downloadAppointmentIcs(previewAppointment, isHindi);
            }}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 font-medium text-ink-muted transition-colors hover:bg-surface hover:text-ink"
          >
            <DownloadSimple size={15} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "फ़ोन कैलेंडर (.ics)" : "Add to Calendar (.ics)"}</span>
          </button>
          <a
            href={buildGoogleCalendarUrl(previewAppointment, isHindi)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2.5 font-medium text-primary transition-colors hover:bg-surface"
          >
            <span>{isHindi ? "Google Calendar" : "Google Calendar"}</span>
            <ArrowUpRight size={13} weight="bold" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}
