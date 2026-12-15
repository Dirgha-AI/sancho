/**
 * Append-only deletion register for the web app.
 *
 * A request never removes data by itself: it appends one entry recording what was
 * asked for, when it is due, and later when deletion completed. Entries are never
 * dropped or reordered; every operation returns a new register and leaves the old
 * one untouched. `markDeleted` refuses an unknown or already-completed id instead
 * of silently doing nothing, so a deletion can only be recorded against an entry
 * that exists and is still open.
 *
 * The due clock reuses the server register's SLA (`DELETION_SLA_HOURS`, 72h
 * [OWNER-SET]) from `@sancho/core`, so web and server agree on "overdue".
 */

import { blake3 } from "@noble/hashes/blake3.js";
import { DELETION_SLA_HOURS, deletionDeadlineAtISO } from "@sancho/core";
import { isDataClass, type DataClass } from "./retentionPolicy";

export interface DeletionRegisterEntry {
  readonly id: string;
  readonly dataClass: DataClass;
  /** ISO 8601 instant the deletion was requested. */
  readonly requestedAt: string;
  /** ISO 8601 deadline: `requestedAt` plus the deletion SLA. */
  readonly dueAt: string;
  /** ISO 8601 instant deletion was recorded. Absent while the entry is open. */
  readonly completedAt?: string;
  /** BLAKE3 over this entry's fields in a fixed order; any change changes the hash. */
  readonly hash: string;
}

export type DeletionRegister = readonly DeletionRegisterEntry[];

export type RegisterRefusalReason =
  | "unknown_data_class"
  | "invalid_timestamp"
  | "invalid_id"
  | "duplicate_id"
  | "unknown_entry"
  | "already_completed";

export type RegisterOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: RegisterRefusalReason };

export interface RequestInput {
  /** Deliberately `string`: an unknown class is refused at runtime, not a type error. */
  readonly dataClass: string;
  readonly requestedAt: string;
  /** Defaults to a random UUID; pass one to make a register reproducible. */
  readonly id?: string;
}

const HASH_DOMAIN = "sancho.deletion-register.v1";
const encoder = new TextEncoder();

function parseInstant(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Digest binding one entry's fields in a fixed order. The JSON tuple keeps field
 * boundaries unambiguous (a newline inside an id cannot shift into the next field).
 */
export function entryHash(
  entry: Pick<DeletionRegisterEntry, "id" | "dataClass" | "requestedAt" | "dueAt" | "completedAt">,
): string {
  const canonical = JSON.stringify([
    HASH_DOMAIN,
    entry.id,
    entry.dataClass,
    entry.requestedAt,
    entry.dueAt,
    entry.completedAt ?? null,
  ]);
  return toHex(blake3(encoder.encode(canonical)));
}

/**
 * Append a deletion request. Timestamps are normalised to canonical ISO so the
 * hash is stable. Refuses an unknown data class, an unparsable timestamp, or an
 * id already in the register.
 */
export function request(
  register: DeletionRegister,
  input: RequestInput,
): RegisterOutcome<{ readonly register: DeletionRegister; readonly entry: DeletionRegisterEntry }> {
  if (!isDataClass(input.dataClass)) return { ok: false, reason: "unknown_data_class" };
  const requestedMs = parseInstant(input.requestedAt);
  if (requestedMs === undefined) return { ok: false, reason: "invalid_timestamp" };
  const id = input.id ?? crypto.randomUUID();
  if (id.trim() === "") return { ok: false, reason: "invalid_id" };
  if (register.some((entry) => entry.id === id)) return { ok: false, reason: "duplicate_id" };
  const requestedAt = new Date(requestedMs).toISOString();
  const dueAt = deletionDeadlineAtISO(requestedAt);
  const fields = { id, dataClass: input.dataClass, requestedAt, dueAt };
  const entry: DeletionRegisterEntry = { ...fields, hash: entryHash(fields) };
  return { ok: true, value: { register: [...register, entry], entry } };
}

/**
 * Open entries at or past their due instant, in register order. Never removes
 * anything; an unparsable `now` is refused instead of treated as "nothing due".
 */
export function due(register: DeletionRegister, now: string): RegisterOutcome<readonly DeletionRegisterEntry[]> {
  const nowMs = parseInstant(now);
  if (nowMs === undefined) return { ok: false, reason: "invalid_timestamp" };
  // A hand-built register with a corrupt dueAt would otherwise never come due: refuse it instead.
  if (register.some((entry) => parseInstant(entry.dueAt) === undefined)) return { ok: false, reason: "invalid_timestamp" };
  return {
    ok: true,
    value: register.filter((entry) => entry.completedAt === undefined && nowMs >= Date.parse(entry.dueAt)),
  };
}

/**
 * Record completion for one open entry. The entry stays in the register (nothing
 * is erased from it); only `completedAt` and its hash change. Refuses an unknown
 * id, a second completion, and a completion before the request or with a bad
 * timestamp. The old register is returned untouched, never spliced in place.
 */
export function markDeleted(
  register: DeletionRegister,
  id: string,
  completedAt: string,
): RegisterOutcome<{ readonly register: DeletionRegister; readonly entry: DeletionRegisterEntry }> {
  const index = register.findIndex((entry) => entry.id === id);
  if (index === -1) return { ok: false, reason: "unknown_entry" };
  const existing = register[index]!;
  if (existing.completedAt !== undefined) return { ok: false, reason: "already_completed" };
  const completedMs = parseInstant(completedAt);
  if (completedMs === undefined || completedMs < Date.parse(existing.requestedAt)) {
    return { ok: false, reason: "invalid_timestamp" };
  }
  const completed = new Date(completedMs).toISOString();
  const entry: DeletionRegisterEntry = { ...existing, completedAt: completed, hash: entryHash({ ...existing, completedAt: completed }) };
  return { ok: true, value: { register: register.map((current, at) => (at === index ? entry : current)), entry } };
}
