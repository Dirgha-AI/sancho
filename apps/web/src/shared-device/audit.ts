import {
  createSharedDeviceAuditEvent,
  type SharedDeviceAuditAction,
  type SharedDeviceAuditEvent,
} from "@sancho/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export const SHARED_DEVICE_AUDIT_KEY = "sancho.sharedDevice.audit.v1";
export const AUDIT_GENESIS_HASH = "0".repeat(64);

export interface LocalDeviceAuditEntry {
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
  readonly event: SharedDeviceAuditEvent;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const encoder = new TextEncoder();

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

function hashEntry(entry: Omit<LocalDeviceAuditEntry, "hash">): string {
  return bytesToHex(sha256(encoder.encode(stableStringify(entry))));
}

function isEntry(value: unknown): value is LocalDeviceAuditEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.seq === "number" &&
    typeof record.prevHash === "string" &&
    typeof record.hash === "string" &&
    typeof record.event === "object" &&
    record.event !== null
  );
}

export function readSharedDeviceAudit(storage: StorageLike | undefined): readonly LocalDeviceAuditEntry[] {
  if (storage === undefined) return [];
  try {
    const raw = storage.getItem(SHARED_DEVICE_AUDIT_KEY);
    if (raw === null || raw.trim() === "") return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

export function appendSharedDeviceAudit(
  storage: StorageLike | undefined,
  input: {
    readonly action: SharedDeviceAuditAction;
    readonly actorRef: string;
    readonly atISO: string;
    readonly metadata?: Readonly<Record<string, number | boolean>>;
  },
): LocalDeviceAuditEntry {
  const entries = readSharedDeviceAudit(storage);
  const seq = (entries.at(-1)?.seq ?? 0) + 1;
  const prevHash = entries.at(-1)?.hash ?? AUDIT_GENESIS_HASH;
  const event = createSharedDeviceAuditEvent(input);
  const body = { seq, prevHash, event };
  const entry: LocalDeviceAuditEntry = { ...body, hash: hashEntry(body) };
  if (storage !== undefined) {
    try {
      storage.setItem(SHARED_DEVICE_AUDIT_KEY, JSON.stringify([...entries, entry]));
    } catch {
      // Audit write failure never leaks data; callers keep the returned entry in memory.
    }
  }
  return entry;
}

export function verifySharedDeviceAudit(entries: readonly LocalDeviceAuditEntry[]): {
  readonly ok: boolean;
  readonly reason?: "sequence" | "prev_hash" | "hash";
} {
  let prev = AUDIT_GENESIS_HASH;
  let expectedSeq = 1;
  for (const entry of entries) {
    if (entry.seq !== expectedSeq) return { ok: false, reason: "sequence" };
    if (entry.prevHash !== prev) return { ok: false, reason: "prev_hash" };
    const body = { seq: entry.seq, prevHash: entry.prevHash, event: entry.event };
    if (hashEntry(body) !== entry.hash) return { ok: false, reason: "hash" };
    prev = entry.hash;
    expectedSeq += 1;
  }
  return { ok: true };
}
