import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDataKey, seal } from "@/store/crypto";
import type { SanchoDb } from "@/store/db";
import {
  CHAT_THREADS_STORAGE_KEY,
  PENDING_SEND_STORAGE_KEY,
  SEED_LANGUAGE_KEY,
  chatMessageIdempotencyKey,
  pendingResendConversation,
  seedThreads,
  type ChatThread,
} from "./threads";
import {
  CHAT_THREADS_ROW_ID,
  createChatThreadVault,
  mergeChatThreadsOnHydration,
  migrateLegacyChatData,
  openChatThreadVault,
  type ChatThreadVault,
  type StoredChatData,
} from "./thread-store";

interface FakeRow {
  id: string;
  createdAt: string;
  env: { v: 1; iv: Uint8Array; ct: ArrayBuffer };
}

/** In-memory stand-in for the vault's Dexie `chatThreads` + `keys` tables (appointments/vault.test.ts pattern). */
function fakeDb() {
  const chatThreadsRows = new Map<string, FakeRow>();
  const keys = new Map<string, { id: string; key: CryptoKey }>();
  const chatThreads = {
    get: async (id: string) => chatThreadsRows.get(id),
    put: async (row: FakeRow) => {
      chatThreadsRows.set(row.id, row);
    },
    delete: async (id: string) => {
      chatThreadsRows.delete(id);
    },
    clear: async () => {
      chatThreadsRows.clear();
    },
  };
  const db = {
    chatThreads,
    keys: {
      get: async (id: string) => keys.get(id),
      put: async (row: { id: string; key: CryptoKey }) => {
        keys.set(row.id, row);
      },
      add: async (row: { id: string; key: CryptoKey }) => {
        if (keys.has(row.id)) throw new Error("ConstraintError");
        keys.set(row.id, row);
      },
    },
  } as unknown as SanchoDb;
  return { db, chatThreadsRows, keys, chatThreads };
}

function fakeStorage(initial: ReadonlyMap<string, string> = new Map()) {
  const map = new Map(initial);
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  } as unknown as Storage;
  return { map, storage };
}

const SECRET_TEXT = "Sealed thread words ZXQ42";
const thread = (id: string, content: string): ChatThread => ({
  id,
  titleEn: `Title ${id}`,
  titleHi: `शीर्षक ${id}`,
  dateLabelEn: "Today",
  dateLabelHi: "आज",
  messages: [{ role: "user", content, timestamp: "12:00", id: `${id}-b1` }],
});

const sampleData = (): StoredChatData => ({
  threads: [thread("thread-x", SECRET_TEXT)],
  pending: { threadId: "thread-x", text: SECRET_TEXT, idempotencyKey: "bubble-1" },
  seedLanguage: "en",
});

describe("encrypted chat thread vault (X21)", () => {
  it("persists threads + pending across vault instances over the same db+key (reload)", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const data = sampleData();
    await createChatThreadVault(db, key).saveAll(data);

    const loaded = await createChatThreadVault(db, key).load();
    expect(loaded).toEqual(data);

    // The X7 reload shape still holds on sealed data: unanswered bubble resends once, answered never.
    const messages = loaded!.threads[0]!.messages;
    expect(pendingResendConversation(messages, loaded!.pending!.text)).toEqual(messages);
    const answered = [...messages, { role: "assistant" as const, content: "Reply", timestamp: "12:01" }];
    expect(pendingResendConversation(answered, loaded!.pending!.text)).toBeNull();
  });

  it("seals at rest: stored ciphertext contains no thread or pending plaintext", async () => {
    const { db, chatThreadsRows } = fakeDb();
    const key = await createDataKey();
    await createChatThreadVault(db, key).saveAll(sampleData());

    const row = chatThreadsRows.get(CHAT_THREADS_ROW_ID);
    expect(row).toBeDefined();
    const plaintext = new TextDecoder().decode(row!.env.ct);
    expect(plaintext).not.toContain(SECRET_TEXT);
    expect(plaintext).not.toContain("thread-x");
    expect(plaintext).not.toContain("bubble-1");
  });

  it("migrates legacy plaintext threads + pending into the vault and scrubs localStorage", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createChatThreadVault(db, key);
    const legacyThreads = [thread("thread-legacy", SECRET_TEXT)];
    const { map, storage } = fakeStorage(new Map([
      [CHAT_THREADS_STORAGE_KEY, JSON.stringify(legacyThreads)],
      [SEED_LANGUAGE_KEY, "en"],
      [PENDING_SEND_STORAGE_KEY, JSON.stringify({ threadId: "thread-legacy", text: SECRET_TEXT, idempotencyKey: "bubble-1" })],
      ["vc.lang", "en"],
    ]));
    expect(map.get(CHAT_THREADS_STORAGE_KEY)).toContain(SECRET_TEXT);

    const migrated = await migrateLegacyChatData(storage, vault, false);

    expect(migrated.threads.map((t) => t.id)).toEqual(["thread-legacy"]);
    expect(migrated.pending).toEqual({ threadId: "thread-legacy", text: SECRET_TEXT, idempotencyKey: "bubble-1" });
    // Thread content never remains in localStorage; unrelated prefs untouched.
    expect(map.has(CHAT_THREADS_STORAGE_KEY)).toBe(false);
    expect(map.has(SEED_LANGUAGE_KEY)).toBe(false);
    expect(map.has(PENDING_SEND_STORAGE_KEY)).toBe(false);
    expect(map.get("vc.lang")).toBe("en");
    for (const value of map.values()) expect(value).not.toContain(SECRET_TEXT);
    // Reload from the sealed vault alone returns the migrated threads.
    expect((await createChatThreadVault(db, key).load())?.threads[0]?.id).toBe("thread-legacy");

    // Idempotent: a second run changes nothing and creates no duplicate.
    const again = await migrateLegacyChatData(storage, vault, false);
    expect(again.threads).toHaveLength(1);
  });

  it("migration with no legacy data seeds the vault; a failed save keeps the legacy keys", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const { map, storage } = fakeStorage();
    const seeded = await migrateLegacyChatData(storage, createChatThreadVault(db, key), false);
    expect(seeded.threads.map((t) => t.id)).toEqual(seedThreads(false).map((t) => t.id));
    expect(seeded.pending).toBeNull();

    const legacy = fakeStorage(new Map([
      [CHAT_THREADS_STORAGE_KEY, JSON.stringify([thread("thread-legacy", SECRET_TEXT)])],
    ]));
    const failingVault: ChatThreadVault = {
      load: async () => null,
      saveAll: async () => {
        throw new Error("quota");
      },
      clear: async () => undefined,
      close: () => undefined,
    };
    await expect(migrateLegacyChatData(legacy.storage, failingVault, false)).rejects.toThrow("quota");
    expect(legacy.map.get(CHAT_THREADS_STORAGE_KEY)).toContain(SECRET_TEXT);
  });

  it("migration adopts a legacy pending marker only when the vault has none", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createChatThreadVault(db, key);
    await vault.saveAll({ threads: [thread("thread-x", SECRET_TEXT)], pending: null, seedLanguage: "en" });

    const legacy = fakeStorage(new Map([
      [PENDING_SEND_STORAGE_KEY, JSON.stringify({ threadId: "thread-x", text: SECRET_TEXT, idempotencyKey: "bubble-9" })],
    ]));
    const adopted = await migrateLegacyChatData(legacy.storage, vault, false);
    expect(adopted.pending?.idempotencyKey).toBe("bubble-9");
    expect(legacy.map.has(PENDING_SEND_STORAGE_KEY)).toBe(false);

    // Vault pending wins over a leftover legacy marker; legacy still scrubbed.
    await vault.saveAll({ threads: adopted.threads, pending: { threadId: "thread-x", text: SECRET_TEXT, idempotencyKey: "vault-key" }, seedLanguage: "en" });
    const leftover = fakeStorage(new Map([
      [PENDING_SEND_STORAGE_KEY, JSON.stringify({ threadId: "thread-x", text: SECRET_TEXT, idempotencyKey: "bubble-9" })],
    ]));
    const kept = await migrateLegacyChatData(leftover.storage, vault, false);
    expect(kept.pending?.idempotencyKey).toBe("vault-key");
    expect(leftover.map.has(PENDING_SEND_STORAGE_KEY)).toBe(false);
  });

  it("delete-all removes the thread: clearing every vault table (deleteEverything shape) empties the vault", async () => {
    const { db, chatThreads } = fakeDb();
    const key = await createDataKey();
    const vault = createChatThreadVault(db, key);
    await vault.saveAll(sampleData());
    expect(await vault.load()).not.toBeNull();

    // store/local.ts deleteEverything clears db.tables within a transaction
    // (chatThreads is a registered SanchoDb table, pinned below) and then
    // deletes the database; clearing the table is the load-bearing step here.
    await chatThreads.clear();
    expect(await createChatThreadVault(db, key).load()).toBeNull();

    // The vault's own clear() removes the row too.
    await vault.saveAll(sampleData());
    await vault.clear();
    expect(await vault.load()).toBeNull();
  });

  it("SanchoDb v5 registers the chatThreads table so deleteEverything covers chat", () => {
    const source = readFileSync(new URL("../store/db.ts", import.meta.url), "utf8");
    expect(source).toContain("chatThreads!: Table<ChatThreadsRow, string>");
    expect(source).toContain('this.version(5).stores(');
    expect(source).toMatch(/chatThreads: "id, createdAt"/);
    // Every version that restates the schema keeps the table once added.
    const v5 = source.slice(source.indexOf("this.version(5)"));
    expect(v5).toContain('cases: "id, createdAt, queueState"');
    expect(v5).toContain('keys: "id"');
  });

  it("mergeChatThreadsOnHydration keeps the longer version per thread and appends vault-only threads", () => {
    const current = [thread("thread-a", "short"), thread("thread-b", "mine")];
    const vaultThreads = [
      { ...thread("thread-a", "vault longer"), messages: [thread("thread-a", "one").messages[0]!, thread("thread-a", "two").messages[0]!] },
      thread("thread-c", "vault only"),
    ];
    const merged = mergeChatThreadsOnHydration(vaultThreads, current);
    expect(merged.map((t) => t.id)).toEqual(["thread-a", "thread-b", "thread-c"]);
    expect(merged[0]!.messages).toHaveLength(2);
    expect(merged[1]!.messages[0]!.content).toBe("mine");
  });

  it("openChatThreadVault creates the shared dek once and reopens with a working key", async () => {
    const { db, keys } = fakeDb();
    const first = await openChatThreadVault(db);
    await first.saveAll(sampleData());
    const second = await openChatThreadVault(db);
    expect(keys.size).toBe(1);
    expect((await second.load())?.threads[0]?.id).toBe("thread-x");
  });

  it("load refuses tampered or malformed sealed payloads instead of trusting them", async () => {
    const { db, chatThreadsRows } = fakeDb();
    const key = await createDataKey();
    const vault = createChatThreadVault(db, key);
    await vault.saveAll(sampleData());
    const row = chatThreadsRows.get(CHAT_THREADS_ROW_ID)!;
    const tampered = new Uint8Array(row.env.ct);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    chatThreadsRows.set(row.id, { ...row, env: { ...row.env, ct: tampered.buffer } });
    await expect(vault.load()).rejects.toThrow();

    chatThreadsRows.set(CHAT_THREADS_ROW_ID, {
      id: CHAT_THREADS_ROW_ID,
      createdAt: new Date().toISOString(),
      env: await seal(key, { threads: [{ id: 1 }], pending: { bad: true }, seedLanguage: "fr" }),
    });
    expect(await vault.load()).toBeNull();
  });

  it("pending marker round-trips with its X7 idempotency key and clears sealed", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createChatThreadVault(db, key);
    const data = sampleData();
    const withKey: StoredChatData = {
      ...data,
      pending: {
        threadId: "thread-x",
        text: SECRET_TEXT,
        idempotencyKey: chatMessageIdempotencyKey("thread-x", data.threads[0]!.messages[0]!),
      },
    };
    await vault.saveAll(withKey);
    expect((await vault.load())?.pending?.idempotencyKey).toBe("thread-x-b1");
    await vault.saveAll({ ...withKey, pending: null });
    expect((await vault.load())?.pending).toBeNull();
  });
});
