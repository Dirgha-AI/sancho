import {
  ArrowLeft,
  CalendarBlank,
  ChatCircleText,
  CheckCircle,
  FloppyDisk,
  Microphone,
  PaperPlaneTilt,
  Plus,
  SidebarSimple,
  SpeakerHigh,
  Trash,
  X,
} from "@phosphor-icons/react";
import {
  apiPath,
  createCaseId,
  type ChatRequest,
  type ChatResponse,
  type ConsultationSave,
} from "@sancho/core";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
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
import { speakTextBilingual, stopSpeech } from "@/audio/tts";
import { browserStorage } from "@/i18n/prefs";
import { Button } from "@/ui/button";
import { InfoTip } from "@/ui/InfoTip";
import { playChime } from "@/ui/sound";
import { cn } from "@/ui/utils";
import {
  deriveThreadTitle,
  loadThreads,
  pendingResendConversation,
  saveThreads,
  welcomeMessage,
  type ChatThread,
  type ChatThreadMessage,
} from "./threads";

const AppointmentCalendar = lazy(() =>
  import("@/appointments/AppointmentCalendar").then((m) => ({ default: m.AppointmentCalendar })),
);

/** Legacy browser key from the removed patient key-entry dialog; purged on mount. */
const LEGACY_KEY_STORAGE_KEY = "sancho.openrouter.key";

const STARTERS = [
  {
    hi: "कल रात से चक्कर और हल्का बुखार आ रहा है",
    en: "Feeling dizzy with mild fever since last night",
  },
  {
    hi: "2 दिन से पेट खराब है और कमजोरी लग रही है",
    en: "Loose motions and weakness for 2 days",
  },
  {
    hi: "बीपी की गोली खत्म होने वाली है, आगे क्या करें?",
    en: "BP tablets finishing soon, need clinic follow-up",
  },
] as const;

function formatTime(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function ChatConsult({
  languageTag,
  onClose,
}: {
  readonly languageTag: string;
  onClose: () => void;
}) {
  const storage = browserStorage();
  const isHindi = languageTag === "hi" || languageTag === "hi-Latn";
  const synthLang = isHindi ? "hi-IN" : languageTag === "ta" ? "ta-IN" : "en-IN";
  const [caseId] = useState(() => createCaseId());

  const [threads, setThreads] = useState<readonly ChatThread[]>(() => loadThreads(storage, isHindi));
  const [activeId, setActiveId] = useState<string>(() => threads[0]?.id ?? "thread-new");
  const [drawerOpen, setDrawerOpen] = useState(false);

  const demoMode = import.meta.env.VITE_DEMO_MODE !== "false";

  // Live mode must never surface the synthetic fixture doctor: the
  // loadAppointment fallback (and any legacy record) carries
  // "Dr. Meera Verma", so live appointments are sanitized at entry. Demo
  // mode (`VITE_DEMO_MODE` unset/true) keeps the synthetic default unchanged.
  const [appointment, setAppointment] = useState<ClinicAppointment>(() => {
    const loaded = loadAppointment(storage);
    return demoMode ? loaded : sanitizeAppointmentForLive(loaded);
  });
  // Seed the list only from a real legacy record — never persist the synthetic
  // default appointment into the vault as if it were a booking.
  const [appointmentList, setAppointmentList] = useState<readonly ClinicAppointment[]>(() => {
    const legacy = parseLegacyAppointment(storage);
    if (!legacy) return [];
    return [demoMode ? legacy : sanitizeAppointmentForLive(legacy)];
  });
  const [calendarOpen, setCalendarOpen] = useState(false);
  const appointmentVaultRef = useRef<AppointmentVault | null>(null);
  const appointmentListRef = useRef(appointmentList);

  const applyAppointmentList = (list: readonly ClinicAppointment[]) => {
    appointmentListRef.current = list;
    setAppointmentList(list);
    const next = nextAppointment(list);
    if (next) setAppointment(next);
  };

  const persistAppointmentList = (list: readonly ClinicAppointment[]) => {
    // Strip synthetic fixture names in live mode before they reach state or
    // the sealed vault, so a booking can never persist them from live chat.
    // Demo mode keeps its synthetic default.
    const clean = demoMode ? list : list.map(sanitizeAppointmentForLive);
    applyAppointmentList(clean);
    const vault = appointmentVaultRef.current;
    if (vault) void vault.saveAll(clean).catch(() => undefined);
  };

  // Encrypted multi-appointment vault: open once in live mode, migrate any
  // legacy plaintext appointment into the vault (scrubbing the old key only
  // after the sealed save succeeds), then keep the primary appointment in
  // sync with the next upcoming entry. Demo mode stays in-memory only.
  useEffect(() => {
    if (demoMode) return;
    let alive = true;
    void import("@/appointments/vault")
      .then(async ({ migrateLegacyAppointments, openAppointmentVault }) => {
        const vault = await openAppointmentVault();
        appointmentVaultRef.current = vault;
        const migrated = await migrateLegacyAppointments(storage ?? null, vault);
        if (!alive) return;
        // Preserve any booking made in-memory before the vault finished opening.
        let merged = migrated;
        for (const appt of appointmentListRef.current) {
          if (!merged.some((item) => item.id === appt.id)) merged = bookAppointment(merged, appt);
        }
        // A pre-fix vault/legacy entry may still carry the synthetic doctor
        // name — clean it and persist the cleaned list so the fixture does
        // not survive hydration.
        const cleanMerged = merged.map(sanitizeAppointmentForLive);
        const sanitized = cleanMerged.some((appt, index) => appt !== merged[index]);
        if (merged !== migrated || sanitized) await vault.saveAll(cleanMerged).catch(() => undefined);
        if (alive) applyAppointmentList(cleanMerged);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoMode]);

  const [consultationSaved, setConsultationSaved] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakingIdx, setSpeakingIdx] = useState<number | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [error, setError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // A user bubble whose delivery failed (offline send, or a provider error).
  // The bubble stays in the thread; this marker lets the Retry button and the
  // browser `online` event resend it exactly once — no duplicate bubble.
  const pendingSendRef = useRef<{ readonly threadId: string; readonly text: string } | null>(null);
  const [hasPendingSend, setHasPendingSend] = useState(false);
  const markPendingSend = (threadId: string, text: string) => {
    pendingSendRef.current = { threadId, text };
    setHasPendingSend(true);
  };
  const clearPendingSend = () => {
    pendingSendRef.current = null;
    setHasPendingSend(false);
  };

  // Patients never enter a service key: the clinic key lives on the clinic
  // server. In a live (non-demo) build, clinic chat is only available when the
  // clinic has configured it server-side; otherwise say so plainly.
  const chatNotConfigured = !demoMode;
  const notConfiguredText = isHindi
    ? "क्लिनिक चैट अभी चालू नहीं है। कृपया बाद में फिर कोशिश करें।"
    : "Clinic chat is not configured. Please try again later.";

  useEffect(() => {
    // Purge any key a patient pasted into the removed key-entry dialog.
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.removeItem(LEGACY_KEY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => () => stopSpeech(), []);

  const activeThread = threads.find((t) => t.id === activeId) ?? threads[0]!;
  const messages = activeThread.messages;

  useEffect(() => {
    saveThreads(storage, threads);
  }, [threads, storage]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, activeId]);

  const updateActiveMessages = (updater: (prev: readonly ChatThreadMessage[]) => readonly ChatThreadMessage[]) => {
    setThreads((prev) =>
      prev.map((thread) => {
        if (thread.id !== activeThread.id) return thread;
        const nextMsgs = updater(thread.messages);
        const autoTitle = deriveThreadTitle(nextMsgs, isHindi ? "नई स्वास्थ्य बातचीत" : "New health chat");
        return {
          ...thread,
          titleEn: thread.id === "thread-new" || thread.titleEn === "New health chat" ? autoTitle : thread.titleEn,
          titleHi: thread.id === "thread-new" || thread.titleHi === "नई स्वास्थ्य बातचीत" ? autoTitle : thread.titleHi,
          messages: nextMsgs,
        };
      }),
    );
  };

  const createNewChat = () => {
    playChime("tap");
    const newThread: ChatThread = {
      id: `thread-${Date.now()}`,
      titleEn: "New health chat",
      titleHi: "नई स्वास्थ्य बातचीत",
      dateLabelEn: "Today",
      dateLabelHi: "आज",
      messages: [welcomeMessage(isHindi, formatTime())],
    };
    setThreads((prev) => [newThread, ...prev]);
    setActiveId(newThread.id);
    setConsultationSaved(false);
    setDrawerOpen(false);
    setError("");
    clearPendingSend();
  };

  const deleteThread = (id: string) => {
    playChime("tap");
    if (pendingSendRef.current?.threadId === id) clearPendingSend();
    const remaining = threads.filter((t) => t.id !== id);
    if (remaining.length === 0) {
      const fresh: ChatThread = {
        id: `thread-${Date.now()}`,
        titleEn: "New health chat",
        titleHi: "नई स्वास्थ्य बातचीत",
        dateLabelEn: "Today",
        dateLabelHi: "आज",
        messages: [welcomeMessage(isHindi, formatTime())],
      };
      setThreads([fresh]);
      setActiveId(fresh.id);
      return;
    }
    setThreads(remaining);
    if (activeId === id) {
      setActiveId(remaining[0]!.id);
    }
  };

  const saveConsultation = async () => {
    if (messages.length <= 1) {
      setError(isHindi ? "सहेजने के लिए पहले अपनी परेशानी बताएं।" : "Please share a message before saving.");
      return;
    }
    setSending(true);
    setError("");

    try {
      const body: ConsultationSave = {
        caseId,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        languageTag,
      };

      const response = await fetch(apiPath("/v1/cases/:id/consultation", { id: caseId }), {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        if (response.status === 401) {
          setError(notConfiguredText);
        } else {
          setError(isHindi ? "बातचीत सहेजी नहीं जा सकी। फिर से कोशिश करें।" : "Could not save consultation. Please try again.");
        }
        return;
      }

      setThreads((prev) =>
        prev.map((t) => (t.id === activeThread.id ? { ...t, savedForClinician: true } : t)),
      );
      setConsultationSaved(true);
      playChime("success");
    } catch {
      setError(isHindi ? "नेटवर्क त्रुटि। कृपया थोड़ी देर बाद फिर कोशिश करें।" : "Network error saving consultation. Please try again.");
    } finally {
      setSending(false);
    }
  };

  const sendMessage = async (text: string) => {
    if (!text.trim() || sending) return;
    if (chatNotConfigured) {
      setError(notConfiguredText);
      return;
    }

    playChime("tap");
    const userMsg: ChatThreadMessage = { role: "user", content: text.trim(), timestamp: formatTime() };
    const nextConversation = [...messages, userMsg];
    updateActiveMessages(() => nextConversation);
    setInput("");
    setSending(true);
    setError("");

    try {
      const body: ChatRequest = {
        consentId: caseId,
        languageTag,
        messages: nextConversation.map((m) => ({ role: m.role, content: m.content })),
      };

      const response = await fetch(apiPath("/v1/chat", {}), {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        // Keep the bubble deliverable: Retry (or reconnect) resends it once.
        markPendingSend(activeThread.id, text.trim());
        if (response.status === 401) {
          setError(notConfiguredText);
        } else if (response.status === 403) {
          setError(isHindi ? "बातचीत भेजने के लिए सेटिंग्स में अनुमति चालू करें।" : "Consent required. Please allow clinic sharing in Settings.");
        } else {
          setError(isHindi ? "सहायक से संपर्क नहीं हो सका। कृपया फिर प्रयास करें।" : "Could not reach the clinic guide. Please try again.");
        }
        return;
      }

      clearPendingSend();
      const data: ChatResponse = await response.json();
      const assistantMsg: ChatThreadMessage = {
        role: "assistant",
        content: data.result.text,
        timestamp: formatTime(),
      };
      const spokenIdx = nextConversation.length;
      updateActiveMessages((prev) => [...prev, assistantMsg]);
      playChime("calm");
      if (autoSpeak) {
        void speakTextBilingual({
          text: data.result.text,
          languageTag,
          onStart: () => setSpeakingIdx(spokenIdx),
          onEnd: () => setSpeakingIdx((curr) => (curr === spokenIdx ? null : curr)),
        });
      }
    } catch {
      // Offline (or dropped) send: the bubble stays in the thread and is
      // marked pending so reconnect/Retry can deliver it exactly once.
      markPendingSend(activeThread.id, text.trim());
      setError(isHindi ? "नेटवर्क त्रुटि। कृपया अपना इंटरनेट जांचें।" : "Network error. Please check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  /** Resend the pending failed bubble once, without adding a duplicate. */
  const resendPending = async (): Promise<void> => {
    const pending = pendingSendRef.current;
    if (!pending || sending || chatNotConfigured) return;
    const thread = threads.find((t) => t.id === pending.threadId);
    const conversation = thread ? pendingResendConversation(thread.messages, pending.text) : null;
    if (!thread || !conversation) {
      clearPendingSend();
      return;
    }
    setSending(true);
    setError("");
    try {
      const response = await fetch(apiPath("/v1/chat", {}), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          consentId: caseId,
          languageTag,
          messages: conversation.map((m) => ({ role: m.role, content: m.content })),
        } satisfies ChatRequest),
      });
      if (!response.ok) {
        if (response.status === 401) {
          setError(notConfiguredText);
        } else if (response.status === 403) {
          setError(isHindi ? "बातचीत भेजने के लिए सेटिंग्स में अनुमति चालू करें।" : "Consent required. Please allow clinic sharing in Settings.");
        } else {
          setError(isHindi ? "सहायक से संपर्क नहीं हो सका। कृपया फिर प्रयास करें।" : "Could not reach the clinic guide. Please try again.");
        }
        return;
      }
      clearPendingSend();
      const data: ChatResponse = await response.json();
      const assistantMsg: ChatThreadMessage = {
        role: "assistant",
        content: data.result.text,
        timestamp: formatTime(),
      };
      const spokenIdx = conversation.length;
      setThreads((prev) =>
        prev.map((t) => (t.id === pending.threadId ? { ...t, messages: [...t.messages, assistantMsg] } : t)),
      );
      playChime("calm");
      if (autoSpeak) {
        void speakTextBilingual({
          text: data.result.text,
          languageTag,
          onStart: () => setSpeakingIdx(spokenIdx),
          onEnd: () => setSpeakingIdx((curr) => (curr === spokenIdx ? null : curr)),
        });
      }
    } catch {
      setError(isHindi ? "नेटवर्क त्रुटि। कृपया अपना इंटरनेट जांचें।" : "Network error. Please check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  const resendRef = useRef(resendPending);
  useEffect(() => {
    resendRef.current = resendPending;
  });

  // Reconnect delivery: when the browser comes back online, deliver the
  // pending bubble once instead of leaving it stuck under an error.
  useEffect(() => {
    const onOnline = () => {
      void resendRef.current();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(input);
    }
  };

  const handleSpeak = () => {
    if (typeof window === "undefined") {
      setError(isHindi ? "इस ब्राउज़र में वॉइस इनपुट उपलब्ध नहीं है।" : "Voice input is not supported in this browser.");
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: (() => void) | null; onend: (() => void) | null; start: () => void };
      webkitSpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: (() => void) | null; onend: (() => void) | null; start: () => void };
    };
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Ctor) {
      setError(isHindi ? "माइक्रोफ़ोन पहचान इस ब्राउज़र में उपलब्ध नहीं है — नीचे उदाहरण चुनें या लिखें।" : "Voice recognition is unavailable in this browser — tap an example or type below.");
      return;
    }
    const rec = new Ctor();
    rec.lang = synthLang;
    rec.interimResults = false;
    setListening(true);
    setError("");
    playChime("tap");
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript ?? "";
      setInput(transcript);
      setListening(false);
    };
    rec.onerror = () => {
      setListening(false);
      setError(isHindi ? "आवाज़ साफ़ नहीं सुनाई दी। कृपया दोबारा बोलें या लिखें।" : "Could not capture voice clearly. Please try again or type.");
    };
    rec.onend = () => setListening(false);
    rec.start();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between gap-4 bg-surface p-4">
      <div className="flex flex-col gap-3 overflow-hidden">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-wide text-ink">
            {isHindi ? "पिछली बातचीत" : "Previous chats"}
          </span>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label={isHindi ? "सूची बंद करें" : "Close history"}
            className="inline-flex size-9 items-center justify-center rounded-xl text-ink hover:bg-canvas md:hidden"
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={createNewChat}
          className="press inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus size={16} weight="bold" aria-hidden="true" />
          <span>{isHindi ? "नई बातचीत शुरू करें" : "New chat"}</span>
        </button>

        <ul className="scroll-slim grid gap-2 overflow-y-auto pr-1" aria-label={isHindi ? "बातचीत इतिहास" : "Conversation history"}>
          {threads.map((thread) => {
            const selected = thread.id === activeThread.id;
            const title = isHindi ? thread.titleHi : thread.titleEn;
            const dateLabel = isHindi ? thread.dateLabelHi : thread.dateLabelEn;
            return (
              <li key={thread.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    playChime("tap");
                    setActiveId(thread.id);
                    setConsultationSaved(Boolean(thread.savedForClinician));
                    setDrawerOpen(false);
                  }}
                  className={cn(
                    "flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center rounded-2xl border px-3 py-2 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-canvas text-ink shadow-xs ring-1 ring-primary/15"
                      : "border-transparent text-ink hover:border-border/30 hover:bg-canvas/85",
                  )}
                >
                  <span className="flex w-full items-center gap-2 truncate text-sm font-semibold">
                    <ChatCircleText size={15} weight="duotone" className={selected ? "shrink-0 text-primary" : "shrink-0 text-ink-muted"} aria-hidden="true" />
                    <span className="truncate">{title}</span>
                  </span>
                  <span className="ps-5 text-[11px] font-medium text-ink-muted">
                    {dateLabel}
                    {thread.savedForClinician ? (isHindi ? " · डॉक्टर को भेजा" : " · Saved for doctor") : ""}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => deleteThread(thread.id)}
                  aria-label={isHindi ? `${title} हटाएँ` : `Delete ${title}`}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl text-ink-muted hover:bg-canvas hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Trash size={14} weight="duotone" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Next appointment mini card inside sidebar */}
      <div className="rounded-2xl border border-border/35 bg-canvas p-3.5 shadow-xs">
        <p className="text-[11px] font-semibold text-primary">
          {isHindi ? "अगला अपॉइंटमेंट" : "Next appointment"}
        </p>
        <p className="mt-1 text-sm font-semibold text-ink tabular-nums">
          {formatAppointmentDate(appointment.dateISO, languageTag)} · {appointment.timeSlot}
        </p>
        <p className="text-xs font-medium text-ink-muted">{appointment.doctorName}</p>
        <button
          type="button"
          onClick={() => {
            playChime("tap");
            setCalendarOpen(true);
          }}
          className="mt-2.5 inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-primary/30 bg-[var(--color-pastel-sky)] px-3 text-xs font-semibold text-primary hover:bg-surface"
        >
          <CalendarBlank size={14} weight="duotone" aria-hidden="true" />
          <span>{isHindi ? "कैलेंडर खोलें" : "Open calendar"}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh bg-canvas">
      {/* Desktop persistent left sidebar */}
      <aside className="hidden w-72 shrink-0 border-r border-border/20 md:block">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over history drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="w-80 max-w-[85vw] border-r border-border/20 bg-canvas shadow-soft">
            {sidebarContent}
          </div>
          <button
            type="button"
            aria-label={isHindi ? "बंद करें" : "Dismiss"}
            onClick={() => setDrawerOpen(false)}
            className="flex-1 bg-ink/25 backdrop-blur-xs"
          />
        </div>
      ) : null}

      {/* Main chat canvas */}
      <main className="flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="sticky top-0 z-20 border-b border-border/20 bg-canvas/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose} className="gap-1.5 rounded-xl">
                <ArrowLeft size={16} weight="bold" aria-hidden="true" />
                <span>{isHindi ? "होम" : "Back"}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  playChime("tap");
                  setDrawerOpen(true);
                }}
                className="gap-1.5 rounded-xl md:hidden"
                aria-label={isHindi ? "पिछली बातचीत" : "Chat history"}
              >
                <SidebarSimple size={16} weight="duotone" aria-hidden="true" />
                <span>{isHindi ? "इतिहास" : "Chats"}</span>
              </Button>
              <div className="flex items-center gap-1.5 ps-1">
                <div className="flex flex-col">
                  <h1 className="font-display text-sm font-semibold text-ink">
                    {isHindi ? activeThread.titleHi : activeThread.titleEn}
                  </h1>
                  <p className="text-[11px] text-ink-muted">
                    {isHindi ? "साँचो बातचीत" : "Sancho Consult"} · {languageTag.toUpperCase()}
                  </p>
                </div>
                <InfoTip
                  label={isHindi ? "बातचीत कैसे काम करती है" : "How guided chat works"}
                  body={
                    isHindi
                      ? "अपनी परेशानी बोलें या लिखें। बाईं सूची में आपकी पिछली बातचीत सुरक्षित रहती है। 'सहेजें' दबाते ही सारांश डॉक्टर के पास जाता है।"
                      : "Your past chats stay neatly in the sidebar. Tap 'Save for doctor' when ready so a clinician can review your summary."
                  }
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !autoSpeak;
                  setAutoSpeak(next);
                  if (!next) stopSpeech();
                  playChime("tap");
                }}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors",
                  autoSpeak
                    ? "border-primary/30 bg-[var(--color-pastel-mint)] text-primary"
                    : "border-border/35 bg-canvas text-ink-muted",
                )}
              >
                <SpeakerHigh size={15} weight={autoSpeak ? "duotone" : "regular"} aria-hidden="true" />
                <span className="hidden sm:inline">
                  {autoSpeak ? (isHindi ? "आवाज़ चालू" : "Voice on") : (isHindi ? "आवाज़ बंद" : "Voice off")}
                </span>
              </button>
              {!consultationSaved && !sending ? (
                <Button type="button" onClick={() => void saveConsultation()} className="gap-1.5 rounded-xl px-4">
                  <FloppyDisk size={16} weight="duotone" aria-hidden="true" />
                  <span>{isHindi ? "डॉक्टर के लिए सहेजें" : "Save for doctor"}</span>
                </Button>
              ) : consultationSaved ? (
                <Button type="button" variant="outline" onClick={onClose} className="gap-1.5 rounded-xl px-4">
                  <CheckCircle size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                  <span>{isHindi ? "सहेजा गया" : "Saved"}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </header>

        {chatNotConfigured && (
          <div className="mx-auto w-full max-w-2xl px-4 pt-4">
            <div role="status" className="rounded-2xl border border-border/40 bg-surface px-4 py-3 text-sm text-ink">
              {notConfiguredText}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-2xl">
            {messages.map((m, i) => (
              <div
                key={i}
                className={cn(
                  "calm-enter mb-5 flex gap-3",
                  m.role === "user" ? "flex-row-reverse" : "flex-row",
                )}
              >
                <div
                  className={cn(
                    "max-w-[85%] rounded-3xl px-4 py-3.5 text-base leading-relaxed shadow-xs",
                    m.role === "user"
                      ? "rounded-tr-md bg-primary text-primary-foreground"
                      : "rounded-tl-md border border-border/20 bg-[var(--color-pastel-mint)] text-ink",
                  )}
                >
                  <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.content}</p>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <p
                      className={cn(
                        "text-[11px]",
                        m.role === "user" ? "text-primary-foreground/80" : "text-ink-muted",
                      )}
                    >
                      {m.timestamp}
                    </p>
                    {m.role === "assistant" ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (speakingIdx === i) {
                            stopSpeech();
                            setSpeakingIdx(null);
                            return;
                          }
                          void speakTextBilingual({
                            text: m.content,
                            languageTag,
                            onStart: () => setSpeakingIdx(i),
                            onEnd: () => setSpeakingIdx((curr) => (curr === i ? null : curr)),
                          });
                        }}
                        aria-label={isHindi ? "संदेश सुनें" : "Listen to message"}
                        className="inline-flex items-center gap-1 rounded-lg border border-primary/25 bg-canvas px-2.5 py-1 text-xs font-semibold text-primary hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <SpeakerHigh size={14} weight="duotone" aria-hidden="true" />
                        <span>
                          {speakingIdx === i
                            ? (isHindi ? "बोल रहे हैं…" : "Speaking…")
                            : (isHindi ? "सुनें" : "Listen")}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}

            {messages.length === 1 ? (
              <div className="mb-6 grid gap-2.5">
                <p className="text-xs font-semibold text-ink-muted">
                  {isHindi ? "एक टैप में उदाहरण से शुरू करें:" : "Start in one tap:"}
                </p>
                <div className="flex flex-wrap gap-2">
                  {STARTERS.map((starter) => {
                    const label = isHindi ? starter.hi : starter.en;
                    return (
                      <button
                        key={starter.en}
                        type="button"
                        disabled={chatNotConfigured || sending}
                        onClick={() => void sendMessage(label)}
                        className="press rounded-2xl border border-border/35 bg-canvas px-4 py-2.5 text-start text-sm font-medium text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {sending && (
              <div className="mb-6 flex flex-row gap-3">
                <div className="rounded-3xl rounded-tl-md border border-border/20 bg-surface px-4 py-3 text-ink">
                  <div className="flex gap-1.5">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-primary" />
                    <span className="h-2 w-2 animate-pulse rounded-full bg-primary" style={{ animationDelay: "0.2s" }} />
                    <span className="h-2 w-2 animate-pulse rounded-full bg-primary" style={{ animationDelay: "0.4s" }} />
                  </div>
                </div>
              </div>
            )}

            {consultationSaved ? (
              <div role="status" className="mb-4 rounded-2xl border border-primary/25 bg-[var(--color-pastel-mint)] px-4 py-3 text-sm text-ink">
                {isHindi
                  ? "आपकी बातचीत सुरक्षित रूप से सहेजी गई। डॉक्टर अब इसे समीक्षा कतार में देख सकते हैं।"
                  : "Conversation saved locally and ready for Dr. Meera Verma's review."}
              </div>
            ) : null}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {error && (
          <div className="mx-auto mb-4 w-full max-w-2xl px-4">
            <div role="alert" className="rounded-2xl border border-danger/35 bg-danger/10 px-4 py-3 text-sm text-danger">
              <p>{error}</p>
              {hasPendingSend && pendingSendRef.current?.threadId === activeThread.id ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={sending}
                  onClick={() => void resendPending()}
                  className="mt-2 min-h-10 rounded-xl px-4 text-sm"
                >
                  {isHindi ? "फिर प्रयास करें" : "Retry"}
                </Button>
              ) : null}
            </div>
          </div>
        )}

        <div className="border-t border-border/20 bg-canvas/95 py-3 backdrop-blur-md">
          <div className="mx-auto flex max-w-2xl items-end gap-2 px-4">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                chatNotConfigured
                  ? (isHindi ? "क्लिनिक चैट अभी चालू नहीं है…" : "Clinic chat is not configured…")
                  : (isHindi ? "अपनी परेशानी यहाँ बोलें या लिखें…" : "Speak or type what is bothering you…")
              }
              rows={1}
              className="min-h-12 max-h-[120px] min-w-0 flex-1 resize-none rounded-2xl border border-input/40 bg-surface/60 px-4 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              disabled={chatNotConfigured || sending}
            />
            <Button
              type="button"
              variant="outline"
              onClick={handleSpeak}
              disabled={chatNotConfigured || sending}
              className={cn("min-h-12 shrink-0 gap-1.5 rounded-2xl px-3.5", listening ? "border-danger text-danger" : "")}
              title={isHindi ? "बोलकर लिखें" : "Voice input"}
              aria-label={isHindi ? "बोलकर लिखें" : "Voice input"}
            >
              <Microphone size={18} weight="duotone" aria-hidden="true" />
              <span className="hidden sm:inline">{listening ? (isHindi ? "सुन रहे हैं…" : "Listening…") : (isHindi ? "बोलें" : "Speak")}</span>
            </Button>
            <Button
              type="button"
              onClick={() => void sendMessage(input)}
              disabled={chatNotConfigured || sending || !input.trim()}
              className="min-h-12 shrink-0 gap-1.5 rounded-2xl px-4 sm:px-5"
            >
              <PaperPlaneTilt size={18} weight="duotone" aria-hidden="true" />
              <span>{sending ? (isHindi ? "भेज रहे हैं…" : "Sending…") : (isHindi ? "भेजें" : "Send")}</span>
            </Button>
          </div>
        </div>
      </main>

      {calendarOpen ? (
        <Suspense fallback={null}>
          <AppointmentCalendar
            open={calendarOpen}
            isHindi={isHindi}
            languageTag={languageTag}
            appointment={appointment}
            onBooked={(next) => persistAppointmentList(bookAppointment(appointmentListRef.current, next))}
            onClose={() => setCalendarOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
