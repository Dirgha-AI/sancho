import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  CalendarBlank,
  ChatCircleText,
  MagnifyingGlass,
  Microphone,
  PlayCircle,
  PhoneCall,
  ShieldCheck,
  SpeakerHigh,
  Stethoscope,
  UserCircleCheck,
} from "@phosphor-icons/react";
import {
  bookAppointment,
  formatAppointmentDate,
  loadAppointment,
  nextAppointment,
  parseLegacyAppointment,
  sanitizeAppointmentForLive,
  type ClinicAppointment,
} from "@/appointments/store";
import type { AppointmentVault } from "@/appointments/vault";
import { DEMO_CASE_ID, clinicianCasePath } from "@/clinician/model/routes";
import { browserStorage } from "@/i18n/prefs";
import { useStrings } from "@/i18n/useStrings";
import { KAMLA_DEMO_ID, KAMLA_DEMO_PATHWAY } from "@/intake/pathwayCards";
import { InfoTip } from "@/ui/InfoTip";
import { Link, useNavigate } from "@/ui/router";
import { routePath } from "@/ui/routes";
import { playChime } from "@/ui/sound";
import { StatusBanner } from "@/ui/StatusBanner";

const AppointmentCalendar = lazy(() =>
  import("@/appointments/AppointmentCalendar").then((m) => ({ default: m.AppointmentCalendar })),
);
// Lazy (size fix): the appointments list + cancel flow stay out of the
// initial home bundle until the dashboard section renders.
const AppointmentList = lazy(() =>
  import("@/appointments/AppointmentList").then((m) => ({ default: m.AppointmentList })),
);

const PATHWAY_STORAGE_KEY = "sancho.pathway";
const DEMO_PRESET_STORAGE_KEY = "sancho.demoPreset";
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

function forcedOffline(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("offline") === "1";
}

function readOnline(): boolean {
  return forcedOffline() ? false : typeof navigator === "undefined" || navigator.onLine;
}

/**
 * Banner appointment: the next upcoming entry from the list, falling back to
 * the legacy/default appointment only when the list is empty. A non-empty
 * list with no upcoming entry (e.g. everything cancelled) yields null so the
 * banner shows the honest "no upcoming appointment" state instead of a
 * stale cancelled/past appointment.
 */
export function bannerAppointmentFor(
  list: readonly ClinicAppointment[],
  fallback: ClinicAppointment,
  baseDate?: Date,
): ClinicAppointment | null {
  return nextAppointment(list, baseDate) ?? (list.length === 0 ? fallback : null);
}

function ActionTile({
  href,
  icon,
  title,
  shortNote,
  tooltip,
  actionLabel,
  pastelBg,
  illustration,
  illustrationAlt,
  preview,
}: {
  readonly href: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly shortNote: string;
  readonly tooltip: string;
  readonly actionLabel: string;
  readonly pastelBg: string;
  readonly illustration?: string;
  readonly illustrationAlt?: string;
  readonly preview?: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="card-lift relative flex flex-col justify-between gap-4 rounded-3xl border border-border/30 bg-canvas p-5 shadow-soft"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3">
          <span
            className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border/25 text-primary shadow-xs"
            style={{ backgroundColor: pastelBg }}
            aria-hidden="true"
          >
            {icon}
          </span>
          <div className="grid gap-1">
            <h2 className="text-lg font-semibold leading-snug text-ink">{title}</h2>
            <p className="text-sm leading-snug text-ink-muted">{shortNote}</p>
          </div>
        </div>
        <InfoTip label={title} body={tooltip} />
      </div>

      {illustration ? (
        <div className="overflow-hidden rounded-2xl border border-border/20 bg-surface">
          <img
            src={illustration}
            alt={illustrationAlt ?? ""}
            referrerPolicy="no-referrer"
            className="h-28 w-full object-cover object-center"
            loading="lazy"
          />
        </div>
      ) : preview ? (
        <div
          className="flex h-28 flex-col justify-center overflow-hidden rounded-2xl border border-border/20 p-3"
          style={{ backgroundColor: pastelBg }}
        >
          {preview}
        </div>
      ) : null}

      <Link
        href={href}
        onClick={() => playChime("tap")}
        className={`press inline-flex min-h-14 w-full items-center justify-between rounded-2xl border border-primary/25 bg-surface px-4 text-base font-semibold text-primary transition-colors hover:bg-[var(--color-pastel-mint)] ${FOCUS_RING}`}
      >
        <span>{actionLabel}</span>
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}

export function PatientDashboard(): React.JSX.Element {
  const { language, text } = useStrings();
  const navigate = useNavigate();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const storage = browserStorage();

  const [online, setOnline] = useState(readOnline);
  // The dashboard is a live surface: never render the synthetic demo doctor
  // name from the default/legacy appointment (live-mode guard, same sanitize
  // ChatConsult applies outside demo mode).
  const [appointment, setAppointment] = useState<ClinicAppointment>(() =>
    sanitizeAppointmentForLive(loadAppointment(storage)),
  );
  // Seed only from a real legacy record — never persist the synthetic default.
  const [appointmentList, setAppointmentList] = useState<readonly ClinicAppointment[]>(() => {
    const legacy = parseLegacyAppointment(storage);
    return legacy ? [sanitizeAppointmentForLive(legacy)] : [];
  });
  const [calendarOpen, setCalendarOpen] = useState(false);
  const appointmentVaultRef = useRef<AppointmentVault | null>(null);
  const appointmentListRef = useRef(appointmentList);

  const applyAppointmentList = (list: readonly ClinicAppointment[]) => {
    appointmentListRef.current = list;
    setAppointmentList(list);
  };

  const handleAppointmentsChange = (next: readonly ClinicAppointment[]) => {
    applyAppointmentList(next);
    const upcoming = nextAppointment(next);
    if (upcoming) setAppointment(upcoming);
    const vault = appointmentVaultRef.current;
    if (vault) void vault.saveAll(next).catch(() => undefined);
  };

  // Encrypted multi-appointment vault: migrate any legacy plaintext
  // appointment once, then the banner shows the next upcoming entry from the
  // sealed list. Falls back to the synchronous legacy/default appointment if
  // the vault cannot open (e.g. storage unavailable).
  useEffect(() => {
    let alive = true;
    void import("@/appointments/vault")
      .then(async ({ migrateLegacyAppointments, openAppointmentVault }) => {
        const vault = await openAppointmentVault();
        appointmentVaultRef.current = vault;
        const migrated = (await migrateLegacyAppointments(storage ?? null, vault)).map((appt) =>
          sanitizeAppointmentForLive(appt),
        );
        if (!alive) return;
        // Preserve any booking made in-memory before the vault finished opening.
        let merged: readonly ClinicAppointment[] = migrated;
        for (const appt of appointmentListRef.current) {
          if (!merged.some((item) => item.id === appt.id)) merged = bookAppointment(merged, appt);
        }
        if (merged.length === 0) return;
        if (merged !== migrated) await vault.saveAll(merged).catch(() => undefined);
        applyAppointmentList(merged);
        const next = nextAppointment(merged);
        if (next) setAppointment(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [speakingHero, setSpeakingHero] = useState(false);

  useEffect(() => {
    const onStatus = () => setOnline(readOnline());
    window.addEventListener("online", onStatus);
    window.addEventListener("offline", onStatus);
    return () => {
      window.removeEventListener("online", onStatus);
      window.removeEventListener("offline", onStatus);
    };
  }, []);

  const launchKamlaDemoIntake = () => {
    playChime("calm");
    storage?.setItem(PATHWAY_STORAGE_KEY, KAMLA_DEMO_PATHWAY);
    storage?.setItem(DEMO_PRESET_STORAGE_KEY, KAMLA_DEMO_ID);
    navigate?.(routePath("intake"));
  };

  const listenHero = () => {
    const line = isHindi
      ? "नमस्ते। मैं साँचो हूँ। अपनी परेशानी अपनी भाषा में बोलकर बताएं, टाइप करने की ज़रूरत नहीं।"
      : "Hello. I am Sancho. Tap Consult Sancho and speak your symptoms in your own words, with zero typing.";
    void import("@/audio/tts").then(({ speakTextBilingual }) =>
      speakTextBilingual({
        text: line,
        languageTag: language.bcp47,
        onStart: () => setSpeakingHero(true),
        onEnd: () => setSpeakingHero(false),
      }),
    );
  };

  const bannerAppointment = bannerAppointmentFor(appointmentList, appointment);

  return (
    <main data-testid="patient-dashboard" className="min-h-dvh w-full bg-canvas">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
        {online ? null : <StatusBanner state="offline" message={text("banner.offline")} />}

        {/* HERO: Minimalist 1-Tap Voice Intake + Crisp White Framing */}
        <section className="calm-enter grid items-stretch gap-6 rounded-3xl border border-border/30 bg-canvas p-6 shadow-soft lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:p-8">
          <div className="flex flex-col justify-between gap-5">
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
                  {isHindi ? "एक टैप · ऑफ़लाइन-रेडी क्लिनिक जाँच" : "Voice-first · Offline-ready intake"}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={listenHero}
                    className="inline-flex min-h-14 items-center gap-1.5 rounded-full border border-primary/25 bg-canvas px-4 text-sm font-semibold text-primary transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <SpeakerHigh size={15} weight="duotone" aria-hidden="true" />
                    <span>
                      {speakingHero
                        ? (isHindi ? "बोल रहे हैं…" : "Speaking…")
                        : (isHindi ? "हिन्दी में सुनें" : "Listen")}
                    </span>
                  </button>
                  <InfoTip
                    label={isHindi ? "यह कैसे मदद करता है" : "About voice intake"}
                    body={
                      isHindi
                        ? "बस बोलकर अपनी परेशानी बताएं और चाहें तो दवाई के पत्ते की फ़ोटो लें। साँचो डॉक्टर के लिए 15 सेकंड का साफ़ सारांश बना देता है।"
                        : "Speak your symptoms naturally in Hindi or English and optionally snap a tablet strip photo. Sancho builds a clean brief for your doctor."
                    }
                  />
                </div>
              </div>

              <h1 className="text-balance text-3xl font-semibold leading-tight text-ink sm:text-4xl lg:text-5xl">
                {text("dashboard.title")}
              </h1>

              <p className="max-w-xl text-base leading-relaxed text-ink-muted">
                {isHindi
                  ? "टाइप किए बिना अपनी भाषा में बोलें। डॉक्टर तक आपकी पूरी बात सही पहुँचेगी।"
                  : "Speak what is bothering you in one tap. Clear summary for your doctor, zero typing."}
              </p>
            </div>

            <div className="grid gap-3">
              <Link
                href={routePath("intake")}
                onClick={() => playChime("calm")}
                className={`press relative inline-flex min-h-16 items-center justify-center gap-3 rounded-2xl bg-primary px-8 text-lg font-semibold text-primary-foreground shadow-soft transition-colors hover:bg-primary/90 sm:justify-self-start ${FOCUS_RING}`}
              >
                <span className="relative grid size-9 place-items-center rounded-full bg-white/20">
                  <span className="voice-ring absolute inset-0 rounded-full bg-white/40" aria-hidden="true" />
                  <Microphone size={20} weight="duotone" aria-hidden="true" />
                </span>
                <span>{text("dashboard.startIntakeAction")}</span>
                <span className="sr-only"> — {text("dashboard.startIntake")}</span>
              </Link>

              <div className="flex flex-wrap gap-2">
                <Link
                  href={routePath("demoV5")}
                  onClick={() => playChime("tap")}
                  className={`press inline-flex min-h-14 items-center gap-2 rounded-full border border-primary/30 bg-canvas px-5 text-base font-semibold text-primary transition-colors hover:bg-surface ${FOCUS_RING}`}
                >
                  <PlayCircle size={18} weight="duotone" aria-hidden="true" />
                  <span>{isHindi ? "कमला डेमो देखें" : "Watch Kamla demo"}</span>
                </Link>
                <Link
                  href={routePath("research")}
                  onClick={() => playChime("tap")}
                  className={`press inline-flex min-h-14 items-center gap-2 rounded-full border border-border/40 bg-canvas px-5 text-base font-semibold text-ink transition-colors hover:bg-surface ${FOCUS_RING}`}
                >
                  <MagnifyingGlass size={18} weight="duotone" aria-hidden="true" />
                  <span>{isHindi ? "रिसर्च डेमो" : "Research demo"}</span>
                </Link>
              </div>

              <ul className="grid grid-cols-1 gap-2 pt-2 text-xs text-ink-muted sm:grid-cols-3" aria-label={isHindi ? "सुरक्षा नियम" : "Safety architecture"}>
                <li className="rounded-xl border border-border/20 bg-surface px-3 py-2 font-medium">
                  {isHindi ? "बिना इंटरनेट तुरंत 112 सहायता" : "Instant offline 112 emergency help"}
                </li>
                <li className="rounded-xl border border-border/20 bg-surface px-3 py-2 font-medium">
                  {isHindi ? "बिना अनुमति सब कुछ फ़ोन में सुरक्षित" : "Private on your phone until you share"}
                </li>
                <li className="rounded-xl border border-border/20 bg-surface px-3 py-2 font-medium">
                  {isHindi ? "हर दवाई केवल डॉक्टर की मंज़ूरी के बाद" : "Every medicine signed by a doctor"}
                </li>
              </ul>
            </div>
          </div>

          <div className="flex items-center justify-center overflow-hidden rounded-2xl border border-border/25 bg-canvas">
            <img
              src="/illustrations/hero-care.jpg"
              alt={isHindi ? "अपनी भाषा में बोलती मरीज़ और परिवार" : "Calm patient speaking in her own language with family support"}
              referrerPolicy="no-referrer"
              loading="lazy"
              className="h-56 w-full object-cover object-center lg:h-full lg:max-h-72"
            />
          </div>
        </section>

        {/* NEXT APPOINTMENT BANNER + 1-TAP CALENDAR */}
        <section
          aria-labelledby="next-appt-heading"
          className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-border/35 bg-canvas p-5 shadow-soft"
        >
          <div className="flex items-center gap-3.5">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl border border-primary/20 bg-[var(--color-pastel-sky)] text-primary">
              <CalendarBlank size={22} weight="duotone" aria-hidden="true" />
            </span>
            <div className="grid gap-0.5">
              <div className="flex items-center gap-1.5">
                <h2 id="next-appt-heading" className="text-base font-semibold text-ink">
                  {bannerAppointment
                    ? isHindi
                      ? `अगला अपॉइंटमेंट: ${formatAppointmentDate(bannerAppointment.dateISO, language.bcp47)} · ${bannerAppointment.timeSlot}`
                      : `Next appointment: ${formatAppointmentDate(bannerAppointment.dateISO, language.bcp47)} · ${bannerAppointment.timeSlot}`
                    : isHindi
                      ? "कोई आगामी अपॉइंटमेंट नहीं है"
                      : "No upcoming appointment"}
                </h2>
                {bannerAppointment ? (
                  <InfoTip
                    label={isHindi ? "अपॉइंटमेंट की जानकारी" : "Appointment details"}
                    body={
                      isHindi
                        ? "कैलेंडर खोलकर अपनी सुविधा अनुसार क्लिनिक या फ़ोन पर बात करने का दिन और समय चुनें।"
                        : "Tap Calendar to pick a new clinic or voice follow-up date and time in 2 taps."
                    }
                  />
                ) : null}
              </div>
              <p className="text-sm text-ink-muted">
                {bannerAppointment ? (
                  <>
                    {bannerAppointment.doctorName} ·{" "}
                    {isHindi ? bannerAppointment.locationHi : bannerAppointment.locationEn} ·{" "}
                    {bannerAppointment.mode === "clinic"
                      ? isHindi ? "क्लिनिक विज़िट" : "Clinic visit"
                      : isHindi ? "वॉइस / वीडियो" : "Voice / Video"}
                  </>
                ) : isHindi ? (
                  "विज़िट बुक करने के लिए कैलेंडर टैप करें"
                ) : (
                  "Tap Calendar to book a visit"
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playChime("tap");
              setCalendarOpen(true);
            }}
            className={`press inline-flex min-h-14 items-center gap-2 rounded-2xl border border-primary/30 bg-[var(--color-pastel-sky)] px-5 text-sm font-semibold text-primary transition-colors hover:bg-surface ${FOCUS_RING}`}
          >
            <CalendarBlank size={18} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "तारीख बदलें / बुक करें" : "Calendar · Book visit"}</span>
          </button>
        </section>

        {/* YOUR APPOINTMENTS + CANCEL */}
        <section
          aria-labelledby="your-appointments-heading"
          className="grid gap-4 rounded-3xl border border-border/35 bg-canvas p-5 shadow-soft"
        >
          <h2 id="your-appointments-heading" className="text-base font-semibold text-ink">
            {isHindi ? "आपके अपॉइंटमेंट" : "Your appointments"}
          </h2>
          <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading appointments…</p>}>
            <AppointmentList
              appointments={appointmentList.length > 0 ? appointmentList : [appointment]}
              isHindi={isHindi}
              languageTag={language.bcp47}
              onAppointmentsChange={handleAppointmentsChange}
            />
          </Suspense>
        </section>

        {/* 4 MINIMALIST 1-TAP ACTION TILES */}
        <section aria-labelledby="primary-tasks-title" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <h2 id="primary-tasks-title" className="sr-only">
            {text("dashboard.primaryTasks")}
          </h2>

          <ActionTile
            href={routePath("chat")}
            icon={<ChatCircleText size={22} weight="duotone" />}
            title={isHindi ? "बातचीत और इतिहास" : "Guided chat"}
            shortNote={isHindi ? "पिछली बातचीत देखें और सवाल पूछें" : "Previous chats & live symptom guide"}
            tooltip={
              isHindi
                ? "बाईं तरफ़ पिछली बातचीत की सूची मिलती है, और आप कभी भी नई बातचीत शुरू कर सकते हैं।"
                : "Includes a side history of past conversations plus instant voice/text symptom guidance."
            }
            actionLabel={isHindi ? "चैट खोलें" : "Open chat"}
            pastelBg="var(--color-pastel-sky)"
            preview={
              <div className="grid gap-2 text-xs" aria-hidden="true">
                <div className="w-4/5 rounded-xl bg-[var(--color-pastel-sky)] px-2.5 py-1.5 font-medium text-ink">
                  {isHindi ? "कल रात से हल्का बुखार है…" : "Mild fever & dizziness since night…"}
                </div>
                <div className="ms-auto w-4/5 rounded-xl bg-primary px-2.5 py-1.5 font-medium text-primary-foreground">
                  {isHindi ? "डॉक्टर सारांश व सलाह तैयार" : "Summary ready · Listen in Hindi"}
                </div>
              </div>
            }
          />

          <ActionTile
            href={routePath("voiceNotes")}
            icon={<Microphone size={22} weight="duotone" />}
            title={text("dashboard.voiceNote")}
            shortNote={isHindi ? "ऑफ़लाइन आवाज़ नोट रिकॉर्ड करें" : "Quick offline symptom memo"}
            tooltip={text("dashboard.voiceNoteDescription")}
            actionLabel={text("dashboard.voiceNoteAction")}
            pastelBg="var(--color-pastel-lavender)"
            preview={
              <div className="flex flex-col items-center justify-center gap-2" aria-hidden="true">
                <svg viewBox="0 0 160 40" className="h-11 w-full" fill="none" stroke="#0f6e6a" strokeWidth="5" strokeLinecap="round">
                  <path d="M12 24v-8m14 11V13m14 18V9m14 16V15m14 19V6m14 21V13m14 15V16m14 19V8m14 17V14m14 15V10m14 14v-8" />
                </svg>
                <span className="text-[11px] font-semibold text-primary">
                  {isHindi ? "0:18 · ऑफ़लाइन सहेजा गया" : "0:18 · Saved offline on device"}
                </span>
              </div>
            }
          />

          <ActionTile
            href={routePath("reminders")}
            icon={<Bell size={22} weight="duotone" />}
            title={text("dashboard.reminders")}
            shortNote={isHindi ? "सुबह-शाम की स्वीकृत दवाइयाँ" : "Doctor-approved dose schedule"}
            tooltip={text("dashboard.remindersDescription")}
            actionLabel={text("dashboard.viewReminders")}
            pastelBg="var(--color-pastel-butter)"
            illustration="/illustrations/medicine-sun.jpg"
            illustrationAlt={isHindi ? "सुबह की दवाई और चाय का शांतिपूर्ण दृश्य" : "Morning medicine box and soothing tea cup"}
          />

          <ActionTile
            href={routePath("clinician")}
            icon={<Stethoscope size={22} weight="duotone" />}
            title={isHindi ? "डॉक्टर कतार" : "Clinician queue"}
            shortNote={isHindi ? "15-सेकंड का मरीज़ सारांश व मंज़ूरी" : "15-sec brief & prescription gate"}
            tooltip={
              isHindi
                ? "डॉक्टर यहाँ मरीज़ की आवाज़, ट्रांसक्रिप्ट और दवाई के पत्ते की फ़ोटो देखकर ही दवाई को मंज़ूरी देते हैं।"
                : "Clinicians review source-linked patient audio, English brief, and unconfirmed strip photos before approving reminders."
            }
            actionLabel={isHindi ? "कतार खोलें" : "Open queue"}
            pastelBg="var(--color-pastel-mint)"
            illustration="/illustrations/doctor-brief.jpg"
            illustrationAlt={isHindi ? "टैबलेट पर रिपोर्ट देखती डॉक्टर" : "Doctor calmly reviewing patient summary on tablet"}
          />
        </section>

        {/* COMPACT PRIVACY, DEMO & EMERGENCY STRIP */}
        <footer className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-border/35 bg-surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl border border-border/20 bg-canvas text-primary shadow-xs" aria-hidden="true">
              <ShieldCheck size={20} weight="duotone" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-ink">{text("dashboard.privacyTitle")}</h2>
              <p className="text-xs text-ink-muted">
                {isHindi ? "सब कुछ आपके फ़ोन पर सुरक्षित — बिना अनुमति कुछ बाहर नहीं जाता।" : "Encrypted on your device. Never shared without your yes."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={launchKamlaDemoIntake}
              className={`press inline-flex min-h-14 items-center gap-2 rounded-2xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 ${FOCUS_RING}`}
            >
              <UserCircleCheck size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "कमला देवी डेमो" : "Try demo patient flow"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                playChime("tap");
                navigate?.(clinicianCasePath(DEMO_CASE_ID));
              }}
              className={`press inline-flex min-h-14 items-center gap-2 rounded-2xl border border-border/40 bg-canvas px-4 text-sm font-semibold text-ink transition-colors hover:bg-[var(--color-pastel-mint)] ${FOCUS_RING}`}
            >
              <Stethoscope size={18} weight="duotone" aria-hidden="true" />
              <span>Demo case</span>
            </button>

            <Link
              href={routePath("settings")}
              className={`press inline-flex min-h-14 items-center rounded-2xl border border-border/40 bg-canvas px-4 text-sm font-semibold text-ink hover:bg-[var(--color-pastel-mint)] ${FOCUS_RING}`}
            >
              {text("dashboard.settings")}
            </Link>

            <Link
              href={routePath("emergency")}
              className="press inline-flex min-h-14 items-center gap-1.5 rounded-2xl border border-danger/45 bg-danger/10 px-4 text-sm font-semibold text-danger hover:bg-danger/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
            >
              <PhoneCall size={17} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "आपातकाल 112" : "Emergency 112"}</span>
            </Link>
          </div>
        </footer>
      </div>

      {calendarOpen ? (
        <Suspense fallback={null}>
          <AppointmentCalendar
            open={calendarOpen}
            isHindi={isHindi}
            languageTag={language.bcp47}
            appointment={appointment}
            onBooked={(next) => {
              const list = bookAppointment(appointmentListRef.current, next);
              applyAppointmentList(list);
              setAppointment(next);
              const vault = appointmentVaultRef.current;
              if (vault) void vault.saveAll(list).catch(() => undefined);
            }}
            onClose={() => setCalendarOpen(false)}
          />
        </Suspense>
      ) : null}
    </main>
  );
}
