import { useMemo, useState } from "react";
import { CalendarCheck, Clock, Hospital, PhoneCall, X } from "@phosphor-icons/react";
import { InfoTip } from "@/ui/InfoTip";
import { playChime } from "@/ui/sound";
import {
  AVAILABLE_TIME_SLOTS,
  formatAppointmentDate,
  saveAppointment,
  toLocalDateISO,
  upcomingCalendarDays,
  type ClinicAppointment,
} from "./store";

export interface AppointmentCalendarProps {
  readonly open: boolean;
  readonly isHindi: boolean;
  readonly languageTag: string;
  readonly storage: Storage | null | undefined;
  readonly appointment: ClinicAppointment;
  readonly onBooked: (next: ClinicAppointment) => void;
  readonly onClose: () => void;
}

export function AppointmentCalendar({
  open,
  isHindi,
  languageTag,
  storage,
  appointment,
  onBooked,
  onClose,
}: AppointmentCalendarProps): React.JSX.Element | null {
  const days = useMemo(() => upcomingCalendarDays(new Date(), 14), []);
  const [selectedDateISO, setSelectedDateISO] = useState(appointment.dateISO);
  const [selectedSlot, setSelectedSlot] = useState(appointment.timeSlot);
  const [mode, setMode] = useState<"clinic" | "voice">(appointment.mode);

  if (!open) return null;

  const locale = isHindi ? "hi-IN" : "en-IN";
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    days[0] ?? new Date(),
  );

  const confirm = () => {
    const next: ClinicAppointment = {
      ...appointment,
      id: `appt-${Date.now()}`,
      dateISO: selectedDateISO,
      timeSlot: selectedSlot,
      mode,
    };
    saveAppointment(next, storage);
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
      <div className="calm-enter w-full max-w-md rounded-t-3xl border border-border/30 bg-canvas p-6 shadow-soft sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[var(--color-pastel-mint)] text-primary">
              <CalendarCheck size={20} weight="duotone" aria-hidden="true" />
            </span>
            <div>
              <h2 id="appt-calendar-title" className="text-xl font-semibold text-ink">
                {isHindi ? "डॉक्टर अपॉइंटमेंट चुनें" : "Book Clinic Visit"}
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
                  ? "तारीख और समय चुनते ही आपका अगला अपॉइंटमेंट होम स्क्रीन पर दिखने लगेगा और आपकी आवाज़ रिपोर्ट डॉक्टर से जुड़ जाएगी।"
                  : "Pick a date and time slot. Your voice brief stays linked so the doctor sees everything before you arrive."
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

        {/* Visit type */}
        <div className="mt-5 grid grid-cols-2 gap-2 rounded-2xl bg-surface p-1.5">
          <button
            type="button"
            onClick={() => {
              playChime("tap");
              setMode("clinic");
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium transition-colors whitespace-nowrap ${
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
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium transition-colors whitespace-nowrap ${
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
                  className={`press flex min-h-13 flex-col items-center justify-center rounded-xl border text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground font-semibold"
                      : "border-border/25 bg-surface/60 text-ink hover:bg-surface"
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
                  className={`press min-h-12 rounded-xl border px-3 text-sm font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring whitespace-nowrap ${
                    active
                      ? "border-primary bg-[var(--color-pastel-mint)] text-primary font-semibold"
                      : "border-border/25 bg-canvas text-ink hover:bg-surface"
                  }`}
                >
                  {slot}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-6 flex items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-3 text-xs text-ink-muted">
          <span>{isHindi ? "चुना गया समय:" : "Selected:"}</span>
          <strong className="text-sm font-semibold text-ink tabular-nums">
            {formatAppointmentDate(selectedDateISO, languageTag)} · {selectedSlot}
          </strong>
        </div>

        <button
          type="button"
          onClick={confirm}
          className="press mt-4 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-6 text-base font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <CalendarCheck size={20} weight="duotone" aria-hidden="true" />
          <span>{isHindi ? "अपॉइंटमेंट पक्का करें" : "Confirm appointment"}</span>
        </button>
      </div>
    </div>
  );
}
