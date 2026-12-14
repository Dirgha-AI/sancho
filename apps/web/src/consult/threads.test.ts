import { describe, expect, it } from "vitest";
import {
  CHAT_THREADS_STORAGE_KEY,
  PENDING_SEND_STORAGE_KEY,
  SEED_LANGUAGE_KEY,
  chatMessageIdempotencyKey,
  consultationIdempotencyKey,
  deriveThreadTitle,
  parseChatThreads,
  parsePendingChatSend,
  pendingResendConversation,
  readLegacyChatThreads,
  reconcileChatThreads,
  scrubLegacyChatStorage,
  seedThreads,
  type ChatThread,
  type ChatThreadMessage,
} from "./threads";

const msg = (role: ChatThreadMessage["role"], content: string): ChatThreadMessage => ({ role, content, timestamp: "12:00" });

function fakeStorage(initial: ReadonlyMap<string, string> = new Map()) {
  const map = new Map(initial);
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  } as unknown as Storage;
  return { map, storage };
}

describe("chat thread history store", () => {
  it("seeds realistic patient-clinic history threads in EN and HI", () => {
    const threads = seedThreads(false);
    expect(threads.length).toBeGreaterThanOrEqual(3);
    expect(threads[1]?.savedForClinician).toBe(true);
    expect(threads[1]?.titleEn).toContain("Kamla Devi");
  });

  it("reconcile: no stored threads yields seeds for the active language", () => {
    const en = reconcileChatThreads(undefined, null, false);
    expect(en.seedLanguage).toBe("en");
    expect(en.threads.map((t) => t.id)).toEqual(seedThreads(false).map((t) => t.id));
    const hi = reconcileChatThreads(undefined, undefined, true);
    expect(hi.seedLanguage).toBe("hi");
    expect(hi.threads[0]?.messages[0]?.content).toContain("साँचो");
  });

  it("reconcile: same seed language keeps stored custom threads exactly (reload shape)", () => {
    const custom: ChatThread[] = [
      ...seedThreads(true),
      {
        id: "thread-bp",
        titleEn: "BP check",
        titleHi: "बीपी जाँच",
        dateLabelEn: "Today",
        dateLabelHi: "आज",
        messages: [{ role: "user", content: "BP tablet check", timestamp: "09:00 AM" }],
      },
    ];
    const loaded = reconcileChatThreads(custom, "hi", true);
    expect(loaded.threads).toHaveLength(4);
    expect(loaded.threads[3]?.id).toBe("thread-bp");
    expect(loaded.seedLanguage).toBe("hi");
  });

  it("reconcile: language switch refreshes unextended demo seeds but keeps patient-extended threads", () => {
    const enSeeds = seedThreads(false);
    const extended: ChatThread = {
      ...enSeeds[0]!,
      messages: [...enSeeds[0]!.messages, msg("user", "My own words ZXQ42")],
    };
    const stored = [extended, ...enSeeds.slice(1)];
    const loaded = reconcileChatThreads(stored, "en", true);
    expect(loaded.seedLanguage).toBe("hi");
    // Extended thread kept verbatim (patient words never replaced).
    expect(loaded.threads[0]?.messages.some((m) => m.content.includes("ZXQ42"))).toBe(true);
    // Unextended demo thread follows the active language.
    expect(loaded.threads[1]?.messages[0]?.content).toContain("चक्कर");
  });

  it("parseChatThreads drops invalid threads/messages and refuses garbage", () => {
    expect(parseChatThreads(undefined)).toBeUndefined();
    expect(parseChatThreads("threads")).toBeUndefined();
    expect(parseChatThreads([])).toBeUndefined();
    expect(parseChatThreads([{ id: 1 }])).toBeUndefined();
    const parsed = parseChatThreads([
      {
        id: "thread-ok",
        titleEn: "Ok",
        titleHi: "ठीक",
        dateLabelEn: "Today",
        dateLabelHi: "आज",
        savedForClinician: true,
        messages: [
          { role: "user", content: "hello", timestamp: "1pm", id: "b1" },
          { role: "system", content: "bad role", timestamp: "1pm" },
          { role: "assistant", content: 42, timestamp: "1pm" },
        ],
      },
      { id: "", titleEn: "x", titleHi: "x", dateLabelEn: "x", dateLabelHi: "x", messages: [] },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed![0]).toMatchObject({ id: "thread-ok", savedForClinician: true });
    expect(parsed![0]!.messages).toEqual([{ role: "user", content: "hello", timestamp: "1pm", id: "b1" }]);
  });

  it("legacy readers parse the old plaintext keys read-only; scrub removes all three keys (X21)", () => {
    const legacyThread: ChatThread = {
      id: "thread-legacy",
      titleEn: "Legacy",
      titleHi: "पुराना",
      dateLabelEn: "Today",
      dateLabelHi: "आज",
      messages: [msg("user", "Legacy words ZXQ42")],
    };
    const { map, storage } = fakeStorage(new Map([
      [CHAT_THREADS_STORAGE_KEY, JSON.stringify([legacyThread])],
      [SEED_LANGUAGE_KEY, "en"],
      [PENDING_SEND_STORAGE_KEY, JSON.stringify({ threadId: "thread-legacy", text: "Legacy words ZXQ42", idempotencyKey: "k1" })],
    ]));
    expect(readLegacyChatThreads(storage)?.[0]?.id).toBe("thread-legacy");
    // Reading never writes.
    expect(map.get(CHAT_THREADS_STORAGE_KEY)).toContain("ZXQ42");

    scrubLegacyChatStorage(storage);
    expect(map.has(CHAT_THREADS_STORAGE_KEY)).toBe(false);
    expect(map.has(SEED_LANGUAGE_KEY)).toBe(false);
    expect(map.has(PENDING_SEND_STORAGE_KEY)).toBe(false);
    expect(readLegacyChatThreads(storage)).toBeUndefined();
  });

  it("offline resend: unanswered last user bubble is the conversation to send", () => {
    const messages = [msg("assistant", "Hello. I'm Sancho."), msg("user", "Hello offline ZXQ42")];
    expect(pendingResendConversation(messages, "Hello offline ZXQ42")).toEqual(messages);
    // Surrounding whitespace in the stored pending text does not matter.
    expect(pendingResendConversation(messages, "  Hello offline ZXQ42  ")).toEqual(messages);
  });

  it("offline resend: already-answered or superseded bubbles are never resent", () => {
    const answered = [msg("user", "Hello"), msg("assistant", "Hello! How can I help?")];
    expect(pendingResendConversation(answered, "Hello")).toBeNull();

    const superseded = [msg("user", "first failed"), msg("user", "second message")];
    expect(pendingResendConversation(superseded, "first failed")).toBeNull();
    expect(pendingResendConversation(superseded, "second message")).toEqual(superseded);

    expect(pendingResendConversation([], "Hello")).toBeNull();
    expect(pendingResendConversation([msg("assistant", "hi")], "Hello")).toBeNull();
    expect(pendingResendConversation([msg("user", "Hello")], "   ")).toBeNull();
  });

  it("parsePendingChatSend accepts only well-formed markers (X21 sealed-payload shape)", () => {
    const messages = [msg("assistant", "Hello. I'm Sancho."), { ...msg("user", "Offline bubble ZXQ42"), id: "bubble-1" }];
    const marker = { threadId: "thread-x", text: "Offline bubble ZXQ42", idempotencyKey: chatMessageIdempotencyKey("thread-x", messages[1]!) };
    expect(parsePendingChatSend(marker)).toEqual({ ...marker, idempotencyKey: "bubble-1" });
    expect(parsePendingChatSend({ threadId: "t", text: "hi" })).toBeNull();
    expect(parsePendingChatSend({ threadId: "t", text: "hi", idempotencyKey: "k".repeat(300) })).toBeNull();
    expect(parsePendingChatSend({ threadId: " ", text: "hi", idempotencyKey: "k" })).toBeNull();
    expect(parsePendingChatSend("not json at all")).toBeNull();
    expect(parsePendingChatSend(null)).toBeNull();
  });

  it("idempotency keys are stable per bubble and per snapshot, and change with content (X7)", () => {
    const bubble = { ...msg("user", "Same words"), id: "bubble-9" };
    expect(chatMessageIdempotencyKey("thread-a", bubble)).toBe("bubble-9");
    const legacy = msg("user", "Same words");
    expect(chatMessageIdempotencyKey("thread-a", legacy)).toBe(chatMessageIdempotencyKey("thread-a", { ...legacy }));
    expect(chatMessageIdempotencyKey("thread-a", legacy)).not.toBe(chatMessageIdempotencyKey("thread-b", legacy));

    const snapshot = [msg("user", "one"), msg("assistant", "two")];
    const key = consultationIdempotencyKey("case-1", snapshot);
    expect(key).toBe(consultationIdempotencyKey("case-1", snapshot.map((m) => ({ ...m }))));
    expect(key).not.toBe(consultationIdempotencyKey("case-1", [...snapshot, msg("user", "three")]));
    expect(key).not.toBe(consultationIdempotencyKey("case-2", snapshot));
  });

  it("derives concise single-line thread titles from first user message", () => {
    const title = deriveThreadTitle(
      [{ role: "user", content: "Kal raat se chakkar aa raha hai aur halka bukhar bhi hai", timestamp: "10:00" }],
      "New chat",
    );
    expect(title.length).toBeLessThanOrEqual(36);
    expect(title).toBe("Fever & Dizziness");
  });

  it("skips greeting-only first messages and summarises symptoms instead", () => {
    const title = deriveThreadTitle(
      [
        { role: "user", content: "hi can you hear me", timestamp: "10:00" },
        { role: "user", content: "I have a cold and mild fever since yesterday", timestamp: "10:01" },
      ],
      "New chat",
    );
    expect(title).toBe("Fever & Cold");
  });

  it("falls back to the first substantive message when no symptom is named", () => {
    const title = deriveThreadTitle(
      [
        { role: "user", content: "Hello", timestamp: "10:00" },
        { role: "user", content: "when did this happen", timestamp: "10:01" },
      ],
      "New chat",
    );
    expect(title).toBe("When did this happen");
  });
});
