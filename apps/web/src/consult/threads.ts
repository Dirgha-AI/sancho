export interface ChatThreadMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly timestamp: string;
  readonly isWelcome?: boolean;
  /** Stable local id for bubbles created by this client; legacy bubbles have none. */
  readonly id?: string;
}

export interface ChatThread {
  readonly id: string;
  readonly titleEn: string;
  readonly titleHi: string;
  readonly dateLabelEn: string;
  readonly dateLabelHi: string;
  readonly savedForClinician?: boolean;
  readonly messages: readonly ChatThreadMessage[];
}

/**
 * Legacy plaintext keys (X21): read ONLY to migrate existing threads into
 * the sealed Dexie store (`./thread-store.ts`), then scrubbed. Nothing may
 * write thread content to localStorage anymore.
 */
export const CHAT_THREADS_STORAGE_KEY = "sancho.chat.threads.v1";
export const SEED_LANGUAGE_KEY = "sancho.chat.seedlang.v1";

export function welcomeMessage(isHindi: boolean, timestamp: string): ChatThreadMessage {
  return {
    role: "assistant",
    content: isHindi
      ? "नमस्ते। मैं साँचो हूँ। अपनी परेशानी बोलें या लिखें — मैं डॉक्टर के लिए साफ़ सारांश बना दूँगा। मैं दवाई नहीं लिखता।"
      : "Hello. I'm Sancho. Speak or type how you feel and I'll prepare a clear summary for your doctor. I never diagnose or prescribe.",
    timestamp,
    isWelcome: true,
  };
}

export function seedThreads(isHindi: boolean): readonly ChatThread[] {
  return [
    {
      id: "thread-new",
      titleEn: "New health chat",
      titleHi: "नई स्वास्थ्य बातचीत",
      dateLabelEn: "Today",
      dateLabelHi: "आज",
      messages: [welcomeMessage(isHindi, "Now")],
    },
    {
      id: "thread-kamla-fever",
      titleEn: "Fever & dizziness · Kamla Devi",
      titleHi: "बुखार और चक्कर · कमला देवी",
      dateLabelEn: "Yesterday",
      dateLabelHi: "कल",
      savedForClinician: true,
      messages: [
        {
          role: "user",
          content: isHindi
            ? "कल रात से चक्कर आ रहा है, हल्का बुखार और खाँसी भी है।"
            : "Since last night I feel dizzy, with a mild fever and a cough.",
          timestamp: "07:45 PM",
        },
        {
          role: "assistant",
          content: isHindi
            ? "मैंने आपकी बात दर्ज कर ली है। क्या अभी आपको साँस लेने में तकलीफ़ या सीने में दर्द है? साथ ही बताएं आपने कौन सी गोली ली है।"
            : "I noted your fever and dizziness since last night. Are you having any trouble breathing or chest pain right now? Also let me know which tablet you took.",
          timestamp: "07:45 PM",
        },
        {
          role: "user",
          content: isHindi
            ? "नहीं, सीने में दर्द नहीं है। रात में Paracetamol 500 mg ली थी।"
            : "No, there is no chest pain. I took Paracetamol 500 mg last night.",
          timestamp: "07:46 PM",
        },
        {
          role: "assistant",
          content: isHindi
            ? "धन्यवाद। आपका 15-सेकंड का सारांश डॉ. मीरा वर्मा की समीक्षा कतार में सहेज दिया गया है।"
            : "Thank you. Your 15-second summary is saved in Dr. Meera Verma's review queue.",
          timestamp: "07:46 PM",
        },
      ],
    },
    {
      id: "thread-ors-stomach",
      titleEn: "Stomach upset & ORS guide",
      titleHi: "पेट दर्द व ORS सलाह",
      dateLabelEn: "Nov 25",
      dateLabelHi: "25 नव.",
      savedForClinician: true,
      messages: [
        {
          role: "user",
          content: isHindi
            ? "सुबह से 3 बार पतले दस्त और कमज़ोरी लग रही है।"
            : "Three loose motions since morning and I feel weak.",
          timestamp: "10:15 AM",
        },
        {
          role: "assistant",
          content: isHindi
            ? "1 पूरा ORS पैकेट 1 लीटर उबालकर ठंडे किए पानी में घोलें और थोड़ा-थोड़ा चम्मच से पिएँ। डॉक्टर से बात होने तक हल्का खाना लें।"
            : "Mix 1 full ORS packet in 1 litre boiled-and-cooled water and sip slowly with a spoon while waiting for clinician review.",
          timestamp: "10:15 AM",
        },
      ],
    },
  ];
}

function parseChatThreadMessage(value: unknown): ChatThreadMessage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.role !== "user" && record.role !== "assistant") return null;
  if (typeof record.content !== "string" || typeof record.timestamp !== "string") return null;
  return {
    role: record.role,
    content: record.content,
    timestamp: record.timestamp,
    ...(typeof record.id === "string" && record.id.length > 0 ? { id: record.id } : {}),
    ...(record.isWelcome === true ? { isWelcome: true } : {}),
  };
}

function parseChatThread(value: unknown): ChatThread | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.trim().length === 0) return null;
  if (
    typeof record.titleEn !== "string" || typeof record.titleHi !== "string" ||
    typeof record.dateLabelEn !== "string" || typeof record.dateLabelHi !== "string" ||
    !Array.isArray(record.messages)
  ) return null;
  const messages = record.messages.map(parseChatThreadMessage).filter((m): m is ChatThreadMessage => m !== null);
  return {
    id: record.id,
    titleEn: record.titleEn,
    titleHi: record.titleHi,
    dateLabelEn: record.dateLabelEn,
    dateLabelHi: record.dateLabelHi,
    ...(record.savedForClinician === true ? { savedForClinician: true } : {}),
    messages,
  };
}

/**
 * Validate an untrusted thread list (sealed payload or legacy plaintext):
 * invalid threads/messages are dropped rather than trusted or crashed on.
 * Returns undefined when nothing usable remains.
 */
export function parseChatThreads(value: unknown): readonly ChatThread[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const threads = value.map(parseChatThread).filter((t): t is ChatThread => t !== null);
  return threads.length > 0 ? threads : undefined;
}

/**
 * Pure seed/language reconciliation (formerly inside the plaintext loader):
 * no stored threads => seeds; same seed language => stored as-is; language
 * switch => fixture demo threads follow the active language unless the
 * patient extended them, missing seeds are appended.
 */
export function reconcileChatThreads(
  stored: readonly ChatThread[] | undefined,
  seedLanguage: string | null | undefined,
  isHindi: boolean,
): { readonly threads: readonly ChatThread[]; readonly seedLanguage: "en" | "hi" } {
  const language: "en" | "hi" = isHindi ? "hi" : "en";
  const seeds = seedThreads(isHindi);
  if (!stored) return { threads: seeds, seedLanguage: language };
  if (seedLanguage === language) return { threads: stored, seedLanguage: language };

  const fresh = new Map(seeds.map((thread) => [thread.id, thread]));
  const merged = stored.map((thread) => {
    const replacement = fresh.get(thread.id);
    return replacement && thread.messages.length <= replacement.messages.length ? replacement : thread;
  });
  for (const seed of seeds) {
    if (!merged.some((thread) => thread.id === seed.id)) merged.push(seed);
  }
  return { threads: merged, seedLanguage: language };
}

/** Read-only legacy preview/migration source. Never writes. */
export function readLegacyChatThreads(storage: Storage | null | undefined): readonly ChatThread[] | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(CHAT_THREADS_STORAGE_KEY);
    return parseChatThreads(raw ? (JSON.parse(raw) as unknown) : undefined);
  } catch {
    return undefined;
  }
}

/** Read-only legacy seed-language marker. Never writes. */
export function readLegacySeedLanguage(storage: Storage | null | undefined): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(SEED_LANGUAGE_KEY);
  } catch {
    return null;
  }
}

/** Remove every legacy plaintext chat key. Call only after the sealed save succeeds (or on delete-all). */
export function scrubLegacyChatStorage(storage: Storage | null | undefined): void {
  if (!storage) return;
  for (const key of [CHAT_THREADS_STORAGE_KEY, SEED_LANGUAGE_KEY, PENDING_SEND_STORAGE_KEY]) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors; a later mount retries the scrub.
    }
  }
}

/** Small deterministic FNV-1a digest used only to build snapshot keys (not security). */
export function stableSnapshotHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Stable key for one outgoing chat bubble. A bubble id minted at send time
 * wins; legacy bubbles without an id fall back to thread + timestamp + text
 * digests, which stay identical across a resend of the same stored bubble.
 */
export function chatMessageIdempotencyKey(threadId: string, message: ChatThreadMessage): string {
  return message.id ?? `${threadId}:${stableSnapshotHash(`${message.timestamp}\n${message.content}`)}`;
}

/**
 * Stable key for a whole consultation snapshot. The same case + message list
 * always yields the same key (so a retry after a lost response reuses it);
 * any content change yields a different key.
 */
export function consultationIdempotencyKey(
  caseId: string,
  messages: readonly ChatThreadMessage[],
): string {
  const body = messages.map((m) => `${m.role}:${m.content}`).join("\n");
  return `consult:${caseId}:${messages.length}:${stableSnapshotHash(body)}`;
}

export const PENDING_SEND_STORAGE_KEY = "sancho.chat.pending-send.v1";

export interface PendingChatSend {
  readonly threadId: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

/** Validate an untrusted pending marker (sealed payload or legacy plaintext). */
export function parsePendingChatSend(value: unknown): PendingChatSend | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.threadId !== "string" || record.threadId.trim().length === 0 ||
    typeof record.text !== "string" || record.text.trim().length === 0 ||
    typeof record.idempotencyKey !== "string" || record.idempotencyKey.trim().length === 0 ||
    record.idempotencyKey.length > 256
  ) return null;
  return { threadId: record.threadId, text: record.text, idempotencyKey: record.idempotencyKey };
}

/**
 * Read-only legacy pending-marker reader, kept ONLY as the X21 migration
 * source and the pre-hydration preview. The marker itself now lives inside
 * the sealed chat payload (`./thread-store.ts`); corrupt or partial legacy
 * values are treated as absent rather than trusted.
 */
export function loadPendingChatSend(storage: Storage | null | undefined): PendingChatSend | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PENDING_SEND_STORAGE_KEY);
    if (!raw) return null;
    return parsePendingChatSend(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/**
 * Conversation to (re)send for a message whose delivery failed (e.g. the
 * send happened while offline). Returns the messages up to and including the
 * failed user bubble when that bubble is still the latest user message and
 * no assistant reply follows it; otherwise null — the bubble was already
 * answered, superseded by a newer user message, or never landed, so a retry
 * must not send (or duplicate) anything.
 */
export function pendingResendConversation(
  messages: readonly ChatThreadMessage[],
  pendingText: string,
): readonly ChatThreadMessage[] | null {
  const text = pendingText.trim();
  if (text.length === 0) return null;
  let userIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "user") {
      userIndex = i;
      break;
    }
  }
  if (userIndex < 0 || messages[userIndex]!.content.trim() !== text) return null;
  if (messages.slice(userIndex + 1).some((m) => m.role === "assistant")) return null;
  return messages.slice(0, userIndex + 1);
}

const GREETING_ONLY =
  /^(hi+|hii+|hello|hey|namaste|namaskar|good (morning|afternoon|evening)|can you hear me|are you there|test(ing)?|one two( three)?|ok|okay|yes|no|नमस्ते|हेलो|हाय)[\s.!?]*$/i;

const SYMPTOM_TITLES: readonly { readonly pattern: RegExp; readonly en: string; readonly hi: string }[] = [
  { pattern: /chest pain|सीने में दर्द|seene me dard/i, en: "Chest pain", hi: "सीने में दर्द" },
  { pattern: /stomach pain|पेट दर्द|pet dard/i, en: "Stomach pain", hi: "पेट दर्द" },
  { pattern: /headache|सिरदर्द|sir dard/i, en: "Headache", hi: "सिरदर्द" },
  { pattern: /body ache|बदन दर्द|badan dard/i, en: "Body ache", hi: "बदन दर्द" },
  { pattern: /fever|बुखार|bukhar/i, en: "Fever", hi: "बुखार" },
  { pattern: /cough|खाँसी|खांसी|khansi/i, en: "Cough", hi: "खाँसी" },
  { pattern: /cold|जुकाम|सर्दी|jukam|sardi/i, en: "Cold", hi: "जुकाम" },
  { pattern: /dizz|चक्कर|chakkar/i, en: "Dizziness", hi: "चक्कर" },
  { pattern: /breathless|shortness of breath|साँस|saans/i, en: "Breathlessness", hi: "साँस की तकलीफ़" },
  { pattern: /vomit|उल्टी|ulti/i, en: "Vomiting", hi: "उल्टी" },
  { pattern: /weakness|कमजोरी|kamzori/i, en: "Weakness", hi: "कमजोरी" },
  { pattern: /pain|दर्द|dard/i, en: "Pain", hi: "दर्द" },
];

/**
 * One-line thread headline. Greeting/test first messages ("hi can you hear
 * me") never become the title — the headline summarises the presenting
 * symptoms when any are mentioned, else the first substantive user message.
 */
export function deriveThreadTitle(messages: readonly ChatThreadMessage[], fallback: string): string {
  const userTexts = messages.filter((m) => m.role === "user").map((m) => m.content.trim()).filter(Boolean);
  if (userTexts.length === 0) return fallback;

  const labels: string[] = [];
  let labelLang: "en" | "hi" = "en";
  for (const text of userTexts) {
    for (const symptom of SYMPTOM_TITLES) {
      if (labels.length >= 2) break;
      if (!symptom.pattern.test(text)) continue;
      const label = symptom.en;
      if (labels.includes(label)) continue;
      if (labels.length === 0 && /[\u0900-\u097F]/.test(text) && !/[a-zA-Z]/.test(text.replace(/[\u0900-\u097F]/g, ""))) {
        labelLang = "hi";
      }
      labels.push(labelLang === "hi" ? symptom.hi : symptom.en);
    }
    if (labels.length >= 2) break;
  }
  if (labels.length > 0) return labels.join(labelLang === "hi" ? " और " : " & ");

  const substantive = userTexts.find((t) => !GREETING_ONLY.test(t)) ?? userTexts[0]!;
  const capitalised = substantive.charAt(0).toUpperCase() + substantive.slice(1);
  return capitalised.length > 34 ? `${capitalised.slice(0, 34).trim()}…` : capitalised;
}
