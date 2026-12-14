import { createDataKey, open, seal } from "@/store/crypto";
import { SanchoDb } from "@/store/db";
import {
  loadPendingChatSend,
  parseChatThreads,
  parsePendingChatSend,
  readLegacyChatThreads,
  readLegacySeedLanguage,
  reconcileChatThreads,
  scrubLegacyChatStorage,
  type ChatThread,
  type PendingChatSend,
} from "./threads";

/**
 * Encrypted chat-thread persistence in the SAME vault Dexie database the
 * cases use (`SanchoDb`, database `sancho`, shared `dek` data key, same
 * `seal`/`open` envelope) — X21. The whole chat payload (threads, the
 * failed-send pending marker, and the seed language) is sealed as one JSON
 * value in a single reserved row of the dedicated `chatThreads` table
 * (Dexie v5). No thread content is ever written to localStorage.
 *
 * `deleteEverything()` in `store/local.ts` clears `db.tables`, which
 * includes this table, and deletes the database, so delete-all covers
 * chat. Settings also scrubs the legacy plaintext keys on delete-all so a
 * never-migrated legacy copy cannot resurrect deleted threads.
 */

export const CHAT_THREADS_ROW_ID = "list";

export interface StoredChatData {
  readonly threads: readonly ChatThread[];
  readonly pending: PendingChatSend | null;
  readonly seedLanguage: "en" | "hi";
}

export interface ChatThreadVault {
  load(): Promise<StoredChatData | null>;
  saveAll(data: StoredChatData): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

export function createChatThreadVault(db: SanchoDb, key: CryptoKey): ChatThreadVault {
  return {
    async load() {
      const row = await db.chatThreads.get(CHAT_THREADS_ROW_ID);
      if (!row) return null;
      const value = (await open(key, row.env)) as {
        readonly threads?: unknown;
        readonly pending?: unknown;
        readonly seedLanguage?: unknown;
      } | null;
      if (typeof value !== "object" || value === null) return null;
      const threads = parseChatThreads(value.threads);
      if (!threads) return null;
      return {
        threads,
        pending: parsePendingChatSend(value.pending),
        seedLanguage: value.seedLanguage === "hi" ? "hi" : "en",
      };
    },
    async saveAll(data) {
      await db.chatThreads.put({
        id: CHAT_THREADS_ROW_ID,
        createdAt: new Date().toISOString(),
        env: await seal(key, {
          threads: [...data.threads],
          pending: data.pending,
          seedLanguage: data.seedLanguage,
        }),
      });
    },
    async clear() {
      await db.chatThreads.delete(CHAT_THREADS_ROW_ID);
    },
    close() {
      db.close();
    },
  };
}

/**
 * Opens the encrypted chat vault on the shared app database, creating the
 * shared `dek` data key on first use. Add-then-read (appointments-vault
 * pattern): `openLocalStore`/`openAppointmentVault` may create the same
 * key concurrently, and `add` lets exactly one writer win — the loser
 * re-reads the stored key instead of sealing with a key nobody else has.
 */
/**
 * Merge hydrated vault threads with whatever the UI already holds (legacy
 * preview, possibly extended by a message sent before the vault opened):
 * per thread id the version with more messages wins, in-memory order is
 * kept, vault-only threads are appended.
 */
export function mergeChatThreadsOnHydration(
  vaultThreads: readonly ChatThread[],
  currentThreads: readonly ChatThread[],
): readonly ChatThread[] {
  const storedById = new Map(vaultThreads.map((thread) => [thread.id, thread]));
  const merged = currentThreads.map((thread) => {
    const stored = storedById.get(thread.id);
    return stored && stored.messages.length > thread.messages.length ? stored : thread;
  });
  for (const thread of vaultThreads) {
    if (!merged.some((item) => item.id === thread.id)) merged.push(thread);
  }
  return merged;
}

export async function openChatThreadVault(db = new SanchoDb()): Promise<ChatThreadVault> {
  let row = await db.keys.get("dek");
  if (!row) {
    const key = await createDataKey();
    try {
      await db.keys.add({ id: "dek", key });
    } catch {
      // Lost the create race to another store opener; the stored key wins.
    }
    row = await db.keys.get("dek");
  }
  if (!row) throw new Error("chat thread vault: data key unavailable after create");
  return createChatThreadVault(db, row.key);
}

/**
 * One-time legacy migration: imports plaintext localStorage threads (and
 * the pending marker's text) into the sealed payload, reconciles the demo
 * seeds against the active language, and scrubs the plaintext keys ONLY
 * after the sealed save succeeds — a failed save keeps the only copy.
 * Idempotent: once the vault holds data it wins; a still-present legacy
 * pending marker is adopted only when the vault has none, then scrubbed.
 */
export async function migrateLegacyChatData(
  storage: Storage | null | undefined,
  vault: ChatThreadVault,
  isHindi: boolean,
): Promise<StoredChatData> {
  const current = await vault.load();
  const legacyPending = loadPendingChatSend(storage);
  if (current) {
    if (!legacyPending) {
      scrubLegacyChatStorage(storage);
      return current;
    }
    if (current.pending) {
      scrubLegacyChatStorage(storage);
      return current;
    }
    const adopted: StoredChatData = { ...current, pending: legacyPending };
    await vault.saveAll(adopted);
    scrubLegacyChatStorage(storage);
    return adopted;
  }
  const reconciled = reconcileChatThreads(
    readLegacyChatThreads(storage),
    readLegacySeedLanguage(storage),
    isHindi,
  );
  const data: StoredChatData = {
    threads: reconciled.threads,
    pending: legacyPending,
    seedLanguage: reconciled.seedLanguage,
  };
  await vault.saveAll(data);
  scrubLegacyChatStorage(storage);
  return data;
}
