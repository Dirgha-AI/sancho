import {
  ArrowLeft,
  CalendarBlank,
  ChatCircleText,
  Check,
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
import { estimateSpeechDurationMs, speakTextBilingual, stopSpeech } from "@/audio/tts";
import { browserStorage } from "@/i18n/prefs";
import { Button } from "@/ui/button";
import { InfoTip } from "@/ui/InfoTip";
import type { VoiceTransport, VoiceTransportErrorKind } from "@/voice/transport";

// Lazy: keeps transport + wave strip out of the initial route bundle
// (size budget); both load on first voice interaction.
const AcousticWave = lazy(() => import("@/voice/AcousticWave").then((m) => ({ default: m.AcousticWave })));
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
  const [karaokeCount, setKaraokeCount] = useState(0);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [error, setError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<VoiceTransport | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [voiceProcessing, setVoiceProcessing] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState<number | null>(null);
  const [voiceError, setVoiceError] = useState(false);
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
  useEffect(
    () => () => {
      transportRef.current?.dispose();
      transportRef.current = null;
    },
    [],
  );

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
    setVoiceError(false);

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

  const voiceErrorText = (kind: VoiceTransportErrorKind): string =>
    kind === "denied"
      ? isHindi
        ? "माइक्रोफ़ोन की अनुमति नहीं मिली। अनुमति दें, फिर दोबारा बोलें — या नीचे लिखें।"
        : "Microphone permission was denied. Allow the microphone and try again, or type below."
      : kind === "unavailable"
        ? isHindi
          ? "इस ब्राउज़र में आवाज़ उपलब्ध नहीं है। आप नीचे लिख सकते हैं।"
          : "Voice input is not available in this browser. You can type below."
        : kind === "consent"
          ? isHindi
            ? "आवाज़ लिखने के लिए अनुमति चाहिए। आप नीचे लिख सकते हैं।"
            : "Permission is needed to write voice to text. You can type below."
          : isHindi
            ? "आवाज़ साफ़ नहीं सुनाई दी। फिर से बोलें या लिखें।"
            : "Could not capture voice clearly. Please try again or type.";

  // The dock mic pill drives the tiered voice transport: browser speech
  // recognition when offered, otherwise (or on any SR failure) a recorder
  // take transcribed through the consent-gated ASR endpoint. Voice errors
  // surface actionable recovery actions and never disable the composer.
  const handleSpeak = async () => {
    if (voiceProcessing) return;
    if (listening) {
      void transportRef.current?.stop();
      return;
    }
    setError("");
    setVoiceError(false);
    playChime("tap");
    const { createVoiceTransport } = await import("@/voice/transport");
    const transport = createVoiceTransport(
      { languageTag: synthLang, consentId: caseId, caseId },
      {
        onTranscript: (text) => {
          setInput(text);
          setListening(false);
          setVoiceProcessing(false);
          setVoiceLevel(null);
          setVoiceError(false);
          transportRef.current = null;
        },
        onState: (state) => {
          setListening(state === "listening");
          setVoiceProcessing(state === "processing");
          if (state !== "listening") setVoiceLevel(null);
        },
        onLevel: (level) => setVoiceLevel(level),
        onError: (kind) => {
          setListening(false);
          setVoiceProcessing(false);
          setVoiceLevel(null);
          setVoiceError(true);
          setError(voiceErrorText(kind));
          transportRef.current = null;
        },
      },
    );
    transportRef.current = transport;
    void transport.start();
  };

  // v5: no orb in the chat dock — a labelled mic pill (below) carries the same
  // transport toggle; the waveform strip shows listening/speaking state.
  const dockStatus = listening
    ? isHindi
      ? "सुन रहे हैं… बोलकर लिखें"
      : "Listening… speak now"
    : speakingIdx !== null
      ? isHindi
        ? "साँचो बोल रहा है…"
        : "Sancho is speaking…"
      : sending || voiceProcessing
        ? isHindi
          ? "साँचो सोच रहा है…"
          : "Sancho is thinking…"
        : isHindi
          ? "बोलने के लिए माइक बटन दबाएँ, या लिखें"
          : "Tap to speak, or type";

  // Karaoke caption reveal while TTS plays an assistant reply. The speech
  // engine exposes no word-boundary events, so words advance on a timer
  // derived from the same duration estimate TTS uses — an approximation
  // tied to the speaking state, deliberately not claimed as sync-accurate.
  const speakingText = speakingIdx !== null ? (messages[speakingIdx]?.content ?? "") : "";
  useEffect(() => {
    if (speakingIdx === null || speakingText.trim() === "") {
      setKaraokeCount(0);
      return;
    }
    const words = speakingText.trim().split(/\s+/).filter(Boolean).length;
    if (words === 0) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setKaraokeCount(words);
      return;
    }
    setKaraokeCount(0);
    const stepMs = Math.max(90, Math.round(estimateSpeechDurationMs(speakingText) / words));
    const timer = setInterval(() => {
      setKaraokeCount((count) => (count >= words ? count : count + 1));
    }, stepMs);
    return () => clearInterval(timer);
  }, [speakingIdx, speakingText]);

  const renderSpokenText = (text: string, spokenCount: number): React.ReactNode => {
    let wordIndex = -1;
    return text.split(/(\s+)/).map((part, index) => {
      if (part === "" || /^\s+$/.test(part)) return <span key={index}>{part}</span>;
      wordIndex += 1;
      const className =
        wordIndex < spokenCount
          ? "font-semibold text-primary"
          : wordIndex === spokenCount
            ? "font-semibold text-primary underline decoration-primary/40 underline-offset-4"
            : "opacity-45";
      return (
        <span key={index} className={className}>
          {part}
        </span>
      );
    });
  };

  // Desktop companion rail (lg+ only): the patient's own words from this thread,
  // restated from existing message data — no summary content is generated here.
  const sharedPoints = messages.filter((m) => m.role === "user").map((m) => m.content);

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
            className="inline-flex size-12 items-center justify-center rounded-xl text-ink hover:bg-canvas md:hidden"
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
                  className="inline-flex size-12 shrink-0 items-center justify-center rounded-xl text-ink-muted hover:bg-canvas hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          className="mt-2.5 inline-flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl border border-primary/30 bg-[var(--color-pastel-sky)] px-3 text-sm font-semibold text-primary hover:bg-surface"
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
          <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={onClose} className="min-h-14 gap-1.5 rounded-full text-base">
                <ArrowLeft size={16} weight="bold" aria-hidden="true" />
                <span>{isHindi ? "होम" : "Back"}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  playChime("tap");
                  setDrawerOpen(true);
                }}
                className="min-h-14 gap-1.5 rounded-full text-base md:hidden"
                aria-label={isHindi ? "बातचीत — पिछली बातचीत" : "Chats — chat history"}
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
                aria-label={
                  autoSpeak
                    ? isHindi
                      ? "आवाज़ चालू — बंद करने के लिए दबाएँ"
                      : "Voice on — tap to turn off"
                    : isHindi
                      ? "आवाज़ बंद — चालू करने के लिए दबाएँ"
                      : "Voice off — tap to turn on"
                }
                aria-pressed={autoSpeak}
                className={cn(
                  "inline-flex min-h-14 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors",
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
                <Button type="button" onClick={() => void saveConsultation()} className="min-h-14 gap-1.5 rounded-full px-4 text-base">
                  <FloppyDisk size={16} weight="duotone" aria-hidden="true" />
                  <span>{isHindi ? "डॉक्टर के लिए सहेजें" : "Save for doctor"}</span>
                </Button>
              ) : consultationSaved ? (
                <Button type="button" variant="outline" onClick={onClose} className="min-h-14 gap-1.5 rounded-full px-4 text-base">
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
                      : "rounded-tl-md border border-border/20 bg-[var(--color-pastel-mint)] font-display text-[17px] text-ink",
                  )}
                >
                  <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                    {m.role === "assistant" && speakingIdx === i ? renderSpokenText(m.content, karaokeCount) : m.content}
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <p
                      className={cn(
                        "text-sm",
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
                        className="inline-flex min-h-14 items-center gap-1.5 rounded-lg border border-primary/25 bg-canvas px-4 py-2 text-sm font-semibold text-primary hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                        className="press inline-flex min-h-14 items-center rounded-2xl border border-border/35 bg-canvas px-4 py-3 text-start text-base font-medium text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                  <div className="flex items-center gap-2">
                    <span className="flex gap-1.5" aria-hidden="true">
                      <span className="h-3 w-3 animate-pulse rounded-full bg-primary" />
                      <span className="h-3 w-3 animate-pulse rounded-full bg-primary" style={{ animationDelay: "0.2s" }} />
                      <span className="h-3 w-3 animate-pulse rounded-full bg-primary" style={{ animationDelay: "0.4s" }} />
                    </span>
                    <span className="text-base font-medium">{isHindi ? "साँचो सोच रहा है…" : "Sancho is thinking…"}</span>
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
            <div role="alert" className="rounded-2xl border border-danger/35 bg-danger/10 px-4 py-3 text-base leading-relaxed text-danger">
              <p>{error}</p>
              <div className="mt-3 flex flex-wrap gap-3">
                {voiceError ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-14 text-base"
                    onClick={() => handleSpeak()}
                  >
                    {isHindi ? "फिर से बोलें" : "Try again"}
                  </Button>
                ) : null}
                {hasPendingSend && pendingSendRef.current?.threadId === activeThread.id ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={sending}
                    onClick={() => void resendPending()}
                    className="min-h-14 text-base"
                  >
                    {isHindi ? "फिर प्रयास करें" : "Retry"}
                  </Button>
                ) : null}
                <Button type="button" variant="outline" className="min-h-14 text-base" onClick={() => inputRef.current?.focus()}>
                  {voiceError ? (isHindi ? "लिखें" : "Type instead") : isHindi ? "फिर से लिखें या बोलें" : "Type or speak again"}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className="border-t border-border/20 bg-canvas/95 backdrop-blur-md">
          <div className="mx-auto max-w-2xl px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {listening || speakingIdx !== null || sending || voiceProcessing ? (
              <div className="mb-3 flex items-center justify-between gap-3">
                <Suspense fallback={null}><AcousticWave state={listening ? "listening" : speakingIdx !== null ? "speaking" : "processing"} level={listening ? voiceLevel : null} /></Suspense>
                {speakingIdx !== null ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-14 shrink-0 gap-2 rounded-full px-5 text-base"
                    onClick={() => {
                      stopSpeech();
                      setSpeakingIdx(null);
                    }}
                  >
                    <X size={18} weight="bold" aria-hidden="true" />
                    <span>{isHindi ? "रोकें" : "Interrupt"}</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                onClick={() => handleSpeak()}
                disabled={chatNotConfigured || sending || voiceProcessing}
                aria-pressed={listening}
                aria-label={listening ? (isHindi ? "बोलना बंद करें" : "Stop voice input") : isHindi ? "बोलकर लिखें" : "Voice input"}
                className="order-3 min-h-14 shrink-0 gap-2 rounded-full px-5 text-base sm:order-1"
              >
                <Microphone size={18} weight={listening ? "fill" : "duotone"} aria-hidden="true" />
                <span>{listening ? (isHindi ? "सुन रहे हैं… रोकें" : "Listening… tap to stop") : isHindi ? "बोलें" : "Tap to speak"}</span>
              </Button>
              <div className="order-1 flex min-w-0 flex-1 flex-col gap-1.5 sm:order-2">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  aria-label={isHindi ? "अपनी परेशानी लिखें" : "Type what is bothering you"}
                  placeholder={
                    chatNotConfigured
                      ? (isHindi ? "क्लिनिक चैट अभी चालू नहीं है…" : "Clinic chat is not configured…")
                      : (isHindi ? "अपनी परेशानी यहाँ बोलें या लिखें…" : "Speak or type what is bothering you…")
                  }
                  rows={1}
                  className="min-h-14 max-h-[120px] min-w-0 flex-1 resize-none rounded-2xl border border-input/40 bg-surface/60 px-4 py-3 text-[17px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={chatNotConfigured || sending}
                />
                <p aria-live="polite" className="text-base font-medium text-ink-muted">
                  {dockStatus}
                </p>
              </div>
              <Button
                type="button"
                onClick={() => void sendMessage(input)}
                disabled={chatNotConfigured || sending || !input.trim()}
                aria-label={sending ? (isHindi ? "भेज रहे हैं…" : "Sending…") : isHindi ? "भेजें" : "Send"}
                className="order-2 min-h-14 min-w-14 shrink-0 gap-1.5 rounded-full px-0 text-base sm:order-3 sm:px-5"
              >
                <PaperPlaneTilt size={18} weight="duotone" aria-hidden="true" />
                <span className="hidden sm:inline">{sending ? (isHindi ? "भेज रहे हैं…" : "Sending…") : (isHindi ? "भेजें" : "Send")}</span>
              </Button>
            </div>
          </div>
        </div>
      </main>

      {/* Desktop companion/summary rail (≥1024px): conversation stays left, summary right.
          Hidden below lg so the mobile layout is unchanged. Content is restated only. */}
      <aside
        aria-label={isHindi ? "सारांश" : "Visit summary"}
        className="hidden w-80 shrink-0 border-l border-border/20 lg:block"
      >
        <div className="scroll-slim flex h-full flex-col gap-5 overflow-y-auto bg-surface/50 p-5">
          <div className="grid gap-1.5">
            <p className="text-[11px] font-semibold text-primary">
              {isHindi ? "सारांश" : "Visit summary"}
            </p>
            <p className="font-display text-lg font-semibold leading-snug text-ink">
              {isHindi ? activeThread.titleHi : activeThread.titleEn}
            </p>
            <p className="text-sm text-ink-muted">
              {isHindi
                ? `इस बातचीत में संदेश: ${messages.length}`
                : `Messages in this chat: ${messages.length}`}
            </p>
            <p role="status" className="text-sm font-medium text-ink">
              {consultationSaved
                ? isHindi
                  ? "डॉक्टर के लिए सहेजा गया"
                  : "Saved for doctor"
                : isHindi
                  ? "अभी सहेजा नहीं गया"
                  : "Not saved yet"}
            </p>
          </div>

          <section className="grid gap-2.5">
            <h2 className="text-sm font-semibold text-ink">
              {isHindi ? "आपने जो बताया" : "What you shared"}
            </h2>
            {sharedPoints.length > 0 ? (
              <ul className="grid">
                {sharedPoints.map((point, i) => (
                  <li key={i} className="key-note flex gap-3 pt-3 text-sm leading-relaxed text-ink first:border-t-0 first:pt-0">
                    <span aria-hidden="true" className="shrink-0 text-primary">—</span>
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{point}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm leading-relaxed text-ink-muted">
                {isHindi
                  ? "आप जो बताएंगे, वह यहाँ दिखाई देगा।"
                  : "What you tell Sancho will appear here."}
              </p>
            )}
          </section>

          <p className="key-note mt-auto pt-3 text-xs leading-relaxed text-ink-muted">
            {isHindi
              ? "केवल जानकारी के लिए — गंभीर लक्षणों पर आपातकालीन सेवा को कॉल करें।"
              : "Guidance only — call emergency services for urgent symptoms."}
          </p>
        </div>
      </aside>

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
