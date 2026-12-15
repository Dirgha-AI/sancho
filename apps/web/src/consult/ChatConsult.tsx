import {
  CalendarBlank,
  ChatCircleText,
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
import { ASR_CONFIDENCE_FLOOR } from "@sancho/governance/guardrail";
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
import { estimateSpeechDurationMs, getTtsDiagnostics, primeSpeechUnlock, speakTextBilingual, stopSpeech } from "@/audio/tts";
import { browserStorage } from "@/i18n/prefs";
import { Button } from "@/ui/button";
import { AcousticWave } from "@/voice/AcousticWave";
import type { VoiceTransport, VoiceTransportErrorKind } from "@/voice/transport";
import { playChime } from "@/ui/sound";
import { cn } from "@/ui/utils";
import {
  chatMessageIdempotencyKey,
  consultationIdempotencyKey,
  deriveThreadTitle,
  loadPendingChatSend,
  pendingResendConversation,
  readLegacyChatThreads,
  readLegacySeedLanguage,
  reconcileChatThreads,
  welcomeMessage,
  type ChatThread,
  type ChatThreadMessage,
  type PendingChatSend,
} from "./threads";
import type { ChatThreadVault, StoredChatData } from "./thread-store";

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
}: {
  readonly languageTag: string;
  onClose: () => void;
}) {
  const storage = browserStorage();
  const isHindi = languageTag === "hi" || languageTag === "hi-Latn";
  const synthLang = isHindi ? "hi-IN" : languageTag === "ta" ? "ta-IN" : "en-IN";
  const [caseId] = useState(() => createCaseId());

  // X21: first paint shows the legacy plaintext threads read-only (or the
  // demo seeds); the sealed Dexie vault hydrates asynchronously below and
  // migrates+scrubs the legacy keys. Nothing writes localStorage anymore.
  const seedLanguage: "en" | "hi" = isHindi ? "hi" : "en";
  const [threads, setThreads] = useState<readonly ChatThread[]>(
    () => reconcileChatThreads(readLegacyChatThreads(storage), readLegacySeedLanguage(storage), isHindi).threads,
  );
  const [activeId, setActiveId] = useState<string>(() => threads[0]?.id ?? "thread-new");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const threadsRef = useRef(threads);
  const chatVaultRef = useRef<ChatThreadVault | null>(null);
  const chatVaultReadyRef = useRef(false);
  const chatSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingTouchedRef = useRef(false);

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
  const autoSpeak = true; // Replies are always spoken (Interrupt/Listen stop them); no toggle chrome.
  const [error, setError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<VoiceTransport | null>(null);
  const sendingRef = useRef(false);
  // X10: ASR confidence of a voice transcript landed in the composer for review; the next send carries it
  // to the server guard (tightening-only there). Consumed by the first sendMessage after it lands.
  const pendingVoiceConfidenceRef = useRef<number | null | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [voiceProcessing, setVoiceProcessing] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState<number | null>(null);
  const [voiceError, setVoiceError] = useState(false);
  // A user bubble whose delivery failed (offline send, or a provider error).
  // The bubble stays in the thread; this marker lets the Retry button and the
  // browser `online` event resend it exactly once — no duplicate bubble. The
  // marker is also persisted inside the sealed chat payload (X7 marker,
  // X21 storage) so a reload while the bubble is still unanswered resurrects
  // Retry instead of stranding it. The initializer below reads only the
  // legacy plaintext marker as a pre-hydration preview (loadPendingChatSend);
  // hydration replaces it with the sealed value.
  const [initialPendingSend] = useState<PendingChatSend | null>(() => loadPendingChatSend(storage));
  const pendingSendRef = useRef<PendingChatSend | null>(initialPendingSend);
  const [hasPendingSend, setHasPendingSend] = useState(initialPendingSend !== null);
  // Serialized sealed saves: never before hydration (that would clobber the
  // vault with the preview), never out of order.
  const persistChatData = (threadsOverride?: readonly ChatThread[]) => {
    const vault = chatVaultRef.current;
    if (!vault || !chatVaultReadyRef.current) return;
    const data: StoredChatData = {
      threads: threadsOverride ?? threadsRef.current,
      pending: pendingSendRef.current,
      seedLanguage,
    };
    chatSaveChainRef.current = chatSaveChainRef.current
      .then(() => vault.saveAll(data))
      .catch(() => undefined);
  };
  const markPendingSend = (threadId: string, text: string, idempotencyKey: string) => {
    pendingTouchedRef.current = true;
    const pending: PendingChatSend = { threadId, text, idempotencyKey };
    pendingSendRef.current = pending;
    persistChatData();
    setHasPendingSend(true);
  };
  const clearPendingSend = () => {
    pendingTouchedRef.current = true;
    pendingSendRef.current = null;
    persistChatData();
    setHasPendingSend(false);
  };

  // Patients never enter a service key: the clinic key lives on the clinic
  // server. In a live (non-demo) build, clinic chat is only available when the
  // clinic has configured it server-side; otherwise say so plainly.
  const debugVoice = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("debug");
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
    threadsRef.current = threads;
    persistChatData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads]);

  useEffect(() => {
    // Scroll only the message pane. scrollIntoView also scrolls the page,
    // which pushed the first bubble under the sticky header on mobile.
    const pane = messagesScrollRef.current;
    if (pane !== null) {
      pane.scrollTo?.({ top: pane.scrollHeight, behavior: "smooth" });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, activeId]);

  // Composer auto-grow: the field expands upward with the typed text up to the
  // 140px cap, then scrolls internally (scrollbar hidden). Resetting to "auto"
  // first lets it shrink back when the input is cleared or auto-sent. In jsdom
  // scrollHeight is 0, so this sets height 0px and the CSS min-h-16 floor holds.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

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

  // Auto-save: every completed exchange persists to the server store
  // (SQLite on the demo appliance) — no manual save step in the UI.
  // Silent by design: the thread is already saved locally, and the next
  // reply retries the server save if this one failed.
  const persistConsultation = async (
    msgs: readonly ChatThreadMessage[],
    threadId: string = activeThread.id,
  ): Promise<void> => {
    if (msgs.length <= 1) return;
    try {
      const body: ConsultationSave = {
        caseId,
        messages: msgs.map((m) => ({ role: m.role, content: m.content })),
        languageTag,
      };
      const response = await fetch(apiPath("/v1/cases/:id/consultation", { id: caseId }), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // X7: deterministic per snapshot, so a retry after a lost response
          // reuses the same key and the server merge stays idempotent.
          "Idempotency-Key": consultationIdempotencyKey(caseId, msgs),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) return;
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, savedForClinician: true } : t)),
      );
      if (threadId === activeThread.id) setConsultationSaved(true);
    } catch {
      // Local thread persistence already holds the conversation.
    }
  };

  // X7 reload recovery for the consultation save itself: a thread whose last
  // bubble was answered locally but whose POST never landed (offline after
  // the reply, killed tab) is re-saved once on mount. Answered + unsaved is
  // the only shape retried — an unanswered bubble belongs to the pending-send
  // path below, and an already-saved thread is never re-posted.
  const consultationRetryRef = useRef(false);
  const retryUnsavedConsultation = (candidates: readonly ChatThread[]) => {
    if (consultationRetryRef.current || chatNotConfigured) return;
    const thread = candidates.find(
      (t) =>
        !t.savedForClinician &&
        t.messages.length > 1 &&
        t.messages[t.messages.length - 1]?.role === "assistant",
    );
    if (!thread) return;
    consultationRetryRef.current = true;
    void persistConsultation(thread.messages, thread.id);
  };
  useEffect(() => {
    // Mount recovery against the legacy/seeds preview; the vault-hydrated
    // retry below covers threads that only exist in the sealed store.
    retryUnsavedConsultation(threadsRef.current);
    // Mount-only recovery; later saves flow through sendMessage/resendPending.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // X21: open the sealed chat vault once, migrate any legacy plaintext
  // threads/pending marker into it (scrubbing localStorage only after the
  // sealed save succeeds), then merge: per-thread the longer version wins
  // (a bubble sent before hydration is never clobbered), and a pending
  // marker the user has not touched yet is adopted from the vault.
  useEffect(() => {
    let alive = true;
    void import("./thread-store")
      .then(async ({ mergeChatThreadsOnHydration, migrateLegacyChatData, openChatThreadVault }) => {
        const vault = await openChatThreadVault();
        if (!alive) {
          vault.close();
          return;
        }
        chatVaultRef.current = vault;
        const data = await migrateLegacyChatData(storage ?? null, vault, isHindi);
        if (!alive) return;
        const merged = mergeChatThreadsOnHydration(data.threads, threadsRef.current);
        threadsRef.current = merged;
        if (!pendingTouchedRef.current) {
          pendingSendRef.current = data.pending;
          setHasPendingSend(data.pending !== null);
        }
        chatVaultReadyRef.current = true;
        setThreads(merged);
        retryUnsavedConsultation(merged);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      chatVaultRef.current?.close();
      chatVaultRef.current = null;
      chatVaultReadyRef.current = false;
    };
    // Mount-only hydration; later saves flow through persistChatData.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendMessage = async (text: string, asrConfidence?: number | null) => {
    // Synchronous ref guard: React state alone lets Enter+tap (or SR
    // auto-send + tap) pass twice before re-render — duplicate replies.
    if (!text.trim() || sendingRef.current) return;
    if (chatNotConfigured) {
      setError(notConfiguredText);
      return;
    }
    sendingRef.current = true;
    playChime("tap");
    // X10: an explicit confidence (voice auto-send) wins; otherwise consume any composer-landed voice
    // confidence once. Typed sends carry no field and keep the pre-X10 server behaviour.
    const voiceConfidence = asrConfidence !== undefined ? asrConfidence : pendingVoiceConfidenceRef.current;
    pendingVoiceConfidenceRef.current = undefined;
    const userMsg: ChatThreadMessage = {
      role: "user",
      content: text.trim(),
      timestamp: formatTime(),
      id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : undefined,
    };
    const idempotencyKey = chatMessageIdempotencyKey(activeThread.id, userMsg);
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
        ...(voiceConfidence === undefined ? {} : { asrConfidence: voiceConfidence }),
      };

      const response = await fetch(apiPath("/v1/chat", {}), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        // Keep the bubble deliverable: Retry (or reconnect) resends it once.
        markPendingSend(activeThread.id, text.trim(), idempotencyKey);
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
      void persistConsultation([...nextConversation, assistantMsg]);
      playChime("calm");
      if (autoSpeak) {
        void speakTextBilingual({
          text: data.result.text,
          languageTag,
          consentId: caseId,
          caseId,
          onStart: () => setSpeakingIdx(spokenIdx),
          onEnd: () => setSpeakingIdx((curr) => (curr === spokenIdx ? null : curr)),
        });
      }
    } catch {
      // Offline (or dropped) send: the bubble stays in the thread and is
      // marked pending so reconnect/Retry can deliver it exactly once.
      markPendingSend(activeThread.id, text.trim(), idempotencyKey);
      setError(isHindi ? "नेटवर्क त्रुटि। कृपया अपना इंटरनेट जांचें।" : "Network error. Please check your connection and try again.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  /** Resend the pending failed bubble once, without adding a duplicate. */
  const resendPending = async (): Promise<void> => {
    const pending = pendingSendRef.current;
    if (!pending || sendingRef.current || chatNotConfigured) return;
    const thread = threads.find((t) => t.id === pending.threadId);
    const conversation = thread ? pendingResendConversation(thread.messages, pending.text) : null;
    if (!thread || !conversation) {
      clearPendingSend();
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      const response = await fetch(apiPath("/v1/chat", {}), {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": pending.idempotencyKey },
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
      void persistConsultation([...conversation, assistantMsg], pending.threadId);
      playChime("calm");
      if (autoSpeak) {
        void speakTextBilingual({
          text: data.result.text,
          languageTag,
          consentId: caseId,
          caseId,
          onStart: () => setSpeakingIdx(spokenIdx),
          onEnd: () => setSpeakingIdx((curr) => (curr === spokenIdx ? null : curr)),
        });
      }
    } catch {
      setError(isHindi ? "नेटवर्क त्रुटि। कृपया अपना इंटरनेट जांचें।" : "Network error. Please check your connection and try again.");
    } finally {
      sendingRef.current = false;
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

  // First tap anywhere unlocks speech (AudioContext resume + silent
  // utterance) so later auto-spoken replies are allowed by Chrome.
  useEffect(() => {
    const prime = () => primeSpeechUnlock();
    window.addEventListener("pointerdown", prime, { once: true });
    return () => window.removeEventListener("pointerdown", prime);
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
    // Mic tap while Sancho is speaking only stops playback — never start
    // recognition over the reply (it would transcribe Sancho's own voice).
    if (speakingIdx !== null) {
      stopSpeech();
      setSpeakingIdx(null);
      return;
    }
    if (listening) {
      void transportRef.current?.stop();
      return;
    }
    setError("");
    setVoiceError(false);
    playChime("tap");
    let createVoiceTransport: typeof import("@/voice/transport").createVoiceTransport;
    try {
      ({ createVoiceTransport } = await import("@/voice/transport"));
    } catch {
      setVoiceError(true);
      setError(voiceErrorText("failed"));
      return;
    }
    const transport = createVoiceTransport(
      { languageTag: synthLang, consentId: caseId, caseId },
      {
        onTranscript: (text, tier, autoSend, asrConfidence) => {
          setListening(false);
          setVoiceProcessing(false);
          setVoiceLevel(null);
          setVoiceError(false);
          transportRef.current = null;
          // Voice-to-voice turn: a finished on-device (browser SR) transcript
          // sends immediately and the reply is spoken back (autoSpeak).
          // Recorder/ASR transcripts land in the composer for review first.
          // X10: a numeric confidence below the guard floor also lands in the composer for review
          // instead of auto-sending — low hearing must not speak an unreviewed send.
          const lowConfidence = asrConfidence !== null && asrConfidence !== undefined && asrConfidence < ASR_CONFIDENCE_FLOOR;
          if ((tier === "sr" || autoSend) && text.trim() && !lowConfidence) {
            setInput("");
            void sendMessage(text, asrConfidence);
          } else {
            setInput(text);
            pendingVoiceConfidenceRef.current = asrConfidence;
          }
        },
        // Live words while speaking (SR interim): the composer fills as the
        // user talks, so a working mic is visible immediately.
        onInterim: (text) => {
          if (text) setInput(text);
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

  // Photo attach: OCR the image server-side and land the recognised text in
  // the composer for review (never auto-sent — a medicine strip must be
  // checked by the patient before it becomes part of the message).
  const handleAttach = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || attaching) return;
    setAttaching(true);
    setError("");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
      }
      const response = await fetch(apiPath("/v1/ocr", {}), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ consentId: caseId, languageTag, imageBase64: btoa(binary) }),
      });
      if (!response.ok) throw new Error("ocr_failed");
      const data = (await response.json()) as { result?: { candidates?: string[] } };
      const text = (data.result?.candidates ?? []).join(" ").trim();
      if (!text) throw new Error("ocr_empty");
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
    } catch {
      setError(isHindi ? "फोटो पढ़ी नहीं जा सकी। फिर से कोशिश करें या लिखें।" : "Could not read that photo. Please try again or type.");
    } finally {
      setAttaching(false);
    }
  };

  // v5: no orb in the chat dock — the mic icon (below) carries the same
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
        : "";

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

  // X7: a pending marker restored after reload has no error text beside it,
  // so the notice (and its Retry button) must render on the marker alone.
  const pendingForActive = hasPendingSend && pendingSendRef.current?.threadId === activeThread.id;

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
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-2 px-3 py-2 sm:px-4">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {/* No back button: the bottom tab bar is the way home. */}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  playChime("tap");
                  setDrawerOpen(true);
                }}
                className="min-h-14 min-w-14 shrink-0 rounded-full px-0 md:hidden"
                aria-label={isHindi ? "बातचीत — पिछली बातचीत" : "Chats — chat history"}
              >
                <SidebarSimple size={18} weight="duotone" aria-hidden="true" />
              </Button>
              <h1 className="min-w-0 flex-1 truncate text-center font-display text-[15px] font-semibold text-ink">{isHindi ? activeThread.titleHi : activeThread.titleEn}</h1>
            </div>

            {/* No save button: consultations auto-save after every reply. */}
          </div>
        </header>

        {chatNotConfigured && (
          <div className="mx-auto w-full max-w-2xl px-4 pt-4">
            <div role="status" className="rounded-2xl border border-border/40 bg-surface px-4 py-3 text-sm text-ink">
              {notConfiguredText}
            </div>
          </div>
        )}

        <div ref={messagesScrollRef} className="flex-1 overflow-y-auto px-4 py-6">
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
                      : "rounded-tl-md border border-border/20 bg-[var(--color-pastel-mint)] font-display text-base text-ink",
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
                            consentId: caseId,
                            caseId,
                            onStart: () => setSpeakingIdx(i),
                            onEnd: () => setSpeakingIdx((curr) => (curr === i ? null : curr)),
                          });
                        }}
                        aria-label={speakingIdx === i ? (isHindi ? "बोलना बंद करें" : "Stop message") : isHindi ? "संदेश सुनें" : "Listen to message"}
                        className="inline-flex min-h-[57px] min-w-[57px] items-center justify-center rounded-full border border-primary/25 bg-canvas px-0 py-2 text-primary hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <SpeakerHigh size={18} weight="duotone" aria-hidden="true" />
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

        {(error || pendingForActive) && (
          <div className="mx-auto mb-4 w-full max-w-2xl px-4">
            <div role={error ? "alert" : "status"} className="rounded-2xl border border-danger/35 bg-danger/10 px-4 py-3 text-base leading-relaxed text-danger">
              <p>{error || (isHindi ? "आपका आखिरी संदेश अभी भेजा नहीं गया है।" : "Your last message has not been sent yet.")}</p>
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
                {pendingForActive ? (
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
            <div className="flex flex-col gap-2">
              {debugVoice ? (
                <pre data-testid="voice-debug" className="max-h-28 overflow-auto rounded-xl border border-border/40 bg-surface px-3 py-2 text-left text-[11px] leading-snug text-ink-muted">
                  {getTtsDiagnostics().join("\n") || "voice debug: no speech yet"}
                </pre>
              ) : null}
              <div className="flex items-end gap-2 sm:gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileRef.current?.click()}
                  disabled={attaching || chatNotConfigured}
                  aria-label={isHindi ? "दवाई या पर्चे की फोटो लगाएं" : "Attach photo of medicine or prescription"}
                  className="min-h-14 min-w-14 shrink-0 rounded-full px-0"
                >
                  <Plus size={20} weight="bold" aria-hidden="true" />
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => void handleAttach(e)}
                />
                <div className="relative min-w-0 flex-1">
                  <textarea
                    ref={inputRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    aria-label={isHindi ? "अपनी परेशानी लिखें" : "Type what is bothering you"}
                    placeholder={
                      chatNotConfigured
                        ? (isHindi ? "क्लिनिक चैट अभी चालू नहीं है…" : "Clinic chat is not configured…")
                        : (isHindi ? "बोलें या लिखें…" : "Speak or type…")
                    }
                    rows={1}
                    className="block min-h-16 max-h-[140px] w-full resize-none rounded-[2rem] border border-input/40 bg-surface/60 py-3.5 pl-5 pr-[8.75rem] text-[17px] outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-scrollbar]:hidden"
                    disabled={chatNotConfigured || sending}
                  />
                  <div className="absolute right-2 bottom-2 flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleSpeak()}
                      disabled={chatNotConfigured || sending || voiceProcessing}
                      aria-pressed={listening}
                      aria-label={speakingIdx !== null ? (isHindi ? "बोलना बंद करें" : "Stop speaking") : listening ? (isHindi ? "बोलना बंद करें" : "Stop voice input") : isHindi ? "बोलकर लिखें" : "Voice input"}
                      className={`min-h-14 min-w-14 shrink-0 rounded-full px-0 text-base${listening ? " ring-4 ring-primary/30 motion-safe:animate-pulse" : ""}`}
                    >
                      <Microphone size={18} weight={listening ? "fill" : "duotone"} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      onClick={() => void sendMessage(input)}
                      disabled={chatNotConfigured || sending || !input.trim()}
                      aria-label={sending ? (isHindi ? "भेज रहे हैं…" : "Sending…") : isHindi ? "भेजें" : "Send"}
                      className="min-h-14 min-w-14 shrink-0 rounded-full px-0 text-base"
                    >
                      <PaperPlaneTilt size={18} weight="duotone" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
              {dockStatus ? (
                <p aria-live="polite" className="text-sm font-medium text-ink-muted">
                  {dockStatus}
                </p>
              ) : null}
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
