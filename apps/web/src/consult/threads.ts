export interface ChatThreadMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly timestamp: string;
  readonly isWelcome?: boolean;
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

export const CHAT_THREADS_STORAGE_KEY = "sancho.chat.threads.v1";
const SEED_LANGUAGE_KEY = "sancho.chat.seedlang.v1";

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

export function loadThreads(storage: Storage | null | undefined, isHindi: boolean): readonly ChatThread[] {
  const language = isHindi ? "hi" : "en";
  if (!storage) return seedThreads(isHindi);

  let stored: readonly ChatThread[] | undefined;
  try {
    const raw = storage.getItem(CHAT_THREADS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : undefined;
    if (Array.isArray(parsed) && parsed.length > 0) stored = parsed as readonly ChatThread[];
  } catch {
    // Fallback cleanly
  }

  const seeds = seedThreads(isHindi);
  const remember = () => {
    try {
      storage.setItem(SEED_LANGUAGE_KEY, language);
    } catch {
      // Ignore quota errors
    }
  };

  if (!stored) {
    saveThreads(storage, seeds);
    remember();
    return seeds;
  }
  if (storage.getItem(SEED_LANGUAGE_KEY) === language) return stored;

  // The demo history is fixture text, so it follows the active language. Threads the patient
  // extended with their own messages are kept exactly as they wrote them.
  const fresh = new Map(seeds.map((thread) => [thread.id, thread]));
  const merged = stored.map((thread) => {
    const replacement = fresh.get(thread.id);
    return replacement && thread.messages.length <= replacement.messages.length ? replacement : thread;
  });
  for (const seed of seeds) {
    if (!merged.some((thread) => thread.id === seed.id)) merged.push(seed);
  }
  saveThreads(storage, merged);
  remember();
  return merged;
}

export function saveThreads(storage: Storage | null | undefined, threads: readonly ChatThread[]): void {
  if (!storage) return;
  try {
    storage.setItem(CHAT_THREADS_STORAGE_KEY, JSON.stringify(threads));
  } catch {
    // Ignore quota errors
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

export function deriveThreadTitle(messages: readonly ChatThreadMessage[], fallback: string): string {
  const firstUser = messages.find((m) => m.role === "user")?.content.trim();
  if (!firstUser) return fallback;
  return firstUser.length > 34 ? `${firstUser.slice(0, 34).trim()}…` : firstUser;
}
