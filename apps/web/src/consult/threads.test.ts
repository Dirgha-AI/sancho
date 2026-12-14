import { describe, expect, it } from "vitest";
import { chatMessageIdempotencyKey, clearPendingChatSend, consultationIdempotencyKey, deriveThreadTitle, loadPendingChatSend, loadThreads, pendingResendConversation, savePendingChatSend, saveThreads, seedThreads, type ChatThread, type ChatThreadMessage } from "./threads";

const msg = (role: ChatThreadMessage["role"], content: string): ChatThreadMessage => ({ role, content, timestamp: "12:00" });

describe("chat thread history store", () => {
  it("seeds realistic patient-clinic history threads in EN and HI", () => {
    const threads = seedThreads(false);
    expect(threads.length).toBeGreaterThanOrEqual(3);
    expect(threads[1]?.savedForClinician).toBe(true);
    expect(threads[1]?.titleEn).toContain("Kamla Devi");
  });

  it("persists and reloads custom threads from storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    } as unknown as Storage;

    const custom = [
      ...seedThreads(true),
      {
        id: "thread-bp",
        titleEn: "BP check",
        titleHi: "बीपी जाँच",
        dateLabelEn: "Today",
        dateLabelHi: "आज",
        messages: [{ role: "user" as const, content: "BP tablet check", timestamp: "09:00 AM" }],
      },
    ];
    saveThreads(storage, custom);
    const loaded = loadThreads(storage, true);
    expect(loaded).toHaveLength(4);
    expect(loaded[3]?.id).toBe("thread-bp");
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

  it("offline resend marker persists across a reload and is consumed exactly once (X7)", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
    } as unknown as Storage;

    const messages = [msg("assistant", "Hello. I'm Sancho."), { ...msg("user", "Offline bubble ZXQ42"), id: "bubble-1" }];
    const thread: ChatThread = { id: "thread-x", titleEn: "New", titleHi: "Naya", dateLabelEn: "Today", dateLabelHi: "Aaj", messages };
    saveThreads(storage, [thread]);
    savePendingChatSend(storage, { threadId: "thread-x", text: "Offline bubble ZXQ42", idempotencyKey: chatMessageIdempotencyKey("thread-x", messages[1]!) });

    // Simulated remount: threads + marker reloaded from storage alone.
    const reloaded = loadThreads(storage, false);
    const pending = loadPendingChatSend(storage);
    expect(pending).toEqual({ threadId: "thread-x", text: "Offline bubble ZXQ42", idempotencyKey: "bubble-1" });
    const conversation = pendingResendConversation(reloaded[0]!.messages, pending!.text);
    expect(conversation).toEqual(messages);

    // Once the assistant bubble lands, the same marker can never resend again.
    const answered = [...messages, msg("assistant", "Reply ZXQ42")];
    expect(pendingResendConversation(answered, pending!.text)).toBeNull();
    clearPendingChatSend(storage);
    expect(loadPendingChatSend(storage)).toBeNull();
  });

  it("pending-send loader refuses corrupt or oversized markers instead of trusting them", () => {
    const map = new Map<string, string>([["sancho.chat.pending-send.v1", JSON.stringify({ threadId: "t", text: "hi" })]]);
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
    } as unknown as Storage;
    expect(loadPendingChatSend(storage)).toBeNull();
    map.set("sancho.chat.pending-send.v1", JSON.stringify({ threadId: "t", text: "hi", idempotencyKey: "k".repeat(300) }));
    expect(loadPendingChatSend(storage)).toBeNull();
    map.set("sancho.chat.pending-send.v1", "not json at all");
    expect(loadPendingChatSend(storage)).toBeNull();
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
