import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OrganizationId, type AuditEvent } from "@sancho/core";
import { digestOf } from "@sancho/governance";
import type { PlatformAuditEvent, PlatformAuditSink } from "./platform-audit.js";

/**
 * Per-tenant hash-chained audit ledger (E5 PR2; design §3.2/§3.5).
 *
 * This store is the durable successor to PR1's in-memory platform sink. One chain per
 * tenant (`organizationId` is the partition key); each entry carries `seq` (per tenant,
 * from 1), `prevHash` (the previous entry's hash, genesis for the first) and `hash` =
 * governance `digestOf` (BLAKE3 over canonical JSON) of the entry body including
 * `prevHash`. Reusing the governance digest/canonicalisation means receipts and the
 * ledger verify with the one toolkit the design prescribes.
 *
 * Entries are PHI-free structural records only: server-minted event id, server
 * timestamp, verified actor, action token, tenant, optional case id (the plain UUID,
 * per the existing `AuditEvent.caseId` convention — this ledger is not routed through
 * the telemetry allowlist) and number/boolean metadata. `before`/`after`/`factKey`
 * and all clinical content are excluded by construction: case-bound events enter only
 * as `{eventId, ...}` references via `caseAuditEventToLedgerDraft`.
 *
 * Backends: in-memory and JSON file (same shapes/persist pattern as the case stores).
 * A Postgres `audit_ledger_events` table with RLS/triggers is deferred — see the PR2
 * report; embedders needing it supply their own `AuditLedgerStore`.
 */

export const AUDIT_LEDGER_GENESIS_HASH = "0".repeat(64);

/**
 * Partition key for pre-auth failures (`authn_failed`), whose claims are untrusted so
 * no real tenant exists yet. Deliberately not a valid `OrganizationId` (leading
 * underscore), so it can never collide with a real tenant's chain.
 */
export const UNAUTHENTICATED_TENANT_ID = "__unauthenticated__";

const ACTION_PATTERN = /^[a-z_]{1,64}$/; // mirrors core AuditEvent.action
const METADATA_KEY_PATTERN = /^[a-z_]{1,32}$/; // mirrors core AuditEvent.metadata keys
const HASH_PATTERN = /^[0-9a-f]{64}$/;

export interface AuditLedgerEntry {
  /** Per-tenant position in the chain, from 1. */
  readonly seq: number;
  /** Partition key: the tenant chain this entry belongs to (sentinel for pre-auth rows). */
  readonly organizationId: string;
  /** Server-minted id of the event this entry records (platform event or case-bound `AuditEvent`). */
  readonly eventId: string;
  readonly prevHash: string;
  readonly hash: string;
  readonly actorType: "clinician" | "patient" | "system";
  /** Verified token subject only ("unauthenticated" for pre-auth failures). */
  readonly actorId: string;
  readonly action: string;
  /** Plain case UUID where a verified caller named the case; absent for pre-auth rows. */
  readonly caseId?: string;
  /** Sanitized `METHOD /v1/...` route template (platform events only). */
  readonly route?: string;
  /** Server-side timestamp, copied from the originating event's server clock. */
  readonly atISO: string;
  /** Number/boolean structural metadata only. */
  readonly metadata: Readonly<Record<string, number | boolean>>;
}

/** What a caller hands the ledger; `seq`/`prevHash`/`hash` are assigned by the store. */
export interface AuditLedgerDraft {
  readonly eventId: string;
  readonly atISO: string;
  readonly actorType: AuditLedgerEntry["actorType"];
  readonly actorId: string;
  readonly action: string;
  /** Verified tenant; undefined resolves to the pre-auth sentinel partition. */
  readonly organizationId?: string;
  readonly caseId?: string;
  readonly route?: string;
  readonly metadata?: Readonly<Record<string, number | boolean>>;
}

export type AuditLedgerFailureReason =
  | "hash_mismatch"
  | "prev_hash_mismatch"
  | "sequence_gap"
  | "duplicate_event_id"
  | "invalid_entry";

export type AuditLedgerVerification =
  | {
      readonly ok: true;
      readonly organizationId: string;
      readonly count: number;
      /** Hash of the last entry, or the genesis hash for an empty chain. */
      readonly headHash: string;
    }
  | {
      readonly ok: false;
      readonly organizationId: string;
      readonly count: number;
      readonly reason: AuditLedgerFailureReason;
      /** `seq` of the first offending entry (its stored seq when it has one). */
      readonly atSeq?: number;
      readonly eventId?: string;
    };

export interface AuditLedgerStore {
  /** Appends one entry to its tenant chain. Refuses invalid drafts, duplicate event ids, and broken chains. */
  append(draft: AuditLedgerDraft): Promise<AuditLedgerEntry>;
  /** Copies of one tenant's entries in `seq` order (the sentinel chain when passed `UNAUTHENTICATED_TENANT_ID`). */
  entriesFor(organizationId: string): Promise<readonly AuditLedgerEntry[]>;
  /** Walks one tenant's chain: linkage, sequence contiguity, duplicates and per-entry hashes. */
  verify(organizationId: string): Promise<AuditLedgerVerification>;
  /**
   * X3 readiness probe: prove the backend accepts writes without appending a
   * (polluting) entry — the file backend rewrites the current entries
   * atomically, the memory backend is a no-op. Optional for embedder stores;
   * readiness falls back to a sentinel-chain verify without it. Never throws.
   */
  probeWritable?(): Promise<boolean>;
}

/** Resolves the partition key: a verified tenant id, or the pre-auth sentinel. */
export function ledgerOrganizationId(organizationId: string | undefined): string {
  return organizationId ?? UNAUTHENTICATED_TENANT_ID;
}

/** The exact body the hash covers: every field except `hash` itself, absent optionals as `null`. */
export function hashAuditLedgerEntry(
  entry: Omit<AuditLedgerEntry, "hash">,
): string {
  return digestOf({
    seq: entry.seq,
    organizationId: entry.organizationId,
    eventId: entry.eventId,
    prevHash: entry.prevHash,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    caseId: entry.caseId ?? null,
    route: entry.route ?? null,
    atISO: entry.atISO,
    metadata: entry.metadata,
  });
}

function isValidMetadata(value: unknown): value is Record<string, number | boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(
    ([key, item]) =>
      METADATA_KEY_PATTERN.test(key) && (typeof item === "number" || typeof item === "boolean"),
  );
}

function failure(
  organizationId: string,
  count: number,
  reason: AuditLedgerFailureReason,
  entry: AuditLedgerEntry,
): AuditLedgerVerification {
  return {
    ok: false,
    organizationId,
    count,
    reason,
    atSeq: entry.seq,
    ...(typeof entry.eventId === "string" && entry.eventId.length > 0 ? { eventId: entry.eventId } : {}),
  };
}

/**
 * Pure chain walk over one tenant's entries (any order on input; sorted by `seq`).
 * Diagnoses without throwing: the first `sequence_gap` (a deleted/reordered row),
 * `duplicate_event_id` (checked before linkage so a spliced copy is named as such),
 * `prev_hash_mismatch` (a broken/replaced link), `hash_mismatch` (any field edited
 * after the fact) or `invalid_entry` (shape/partition violations).
 */
export function verifyAuditLedgerEntries(
  entries: readonly AuditLedgerEntry[],
  organizationId: string,
): AuditLedgerVerification {
  const sorted = [...entries].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const seenEventIds = new Set<string>();
  let prevHash = AUDIT_LEDGER_GENESIS_HASH;
  for (let index = 0; index < sorted.length; index += 1) {
    const entry = sorted[index] as AuditLedgerEntry;
    const fail = (reason: AuditLedgerFailureReason): AuditLedgerVerification =>
      failure(organizationId, sorted.length, reason, entry);
    if (
      entry.organizationId !== organizationId ||
      typeof entry.eventId !== "string" ||
      entry.eventId.length === 0 ||
      typeof entry.actorId !== "string" ||
      entry.actorId.length === 0 ||
      !ACTION_PATTERN.test(entry.action ?? "") ||
      typeof entry.atISO !== "string" ||
      Number.isNaN(Date.parse(entry.atISO)) ||
      !HASH_PATTERN.test(entry.hash ?? "") ||
      !HASH_PATTERN.test(entry.prevHash ?? "") ||
      (entry.caseId !== undefined && typeof entry.caseId !== "string") ||
      (entry.route !== undefined && typeof entry.route !== "string") ||
      !isValidMetadata(entry.metadata)
    ) {
      return fail("invalid_entry");
    }
    if (seenEventIds.has(entry.eventId)) return fail("duplicate_event_id");
    seenEventIds.add(entry.eventId);
    if (entry.seq !== index + 1) return fail("sequence_gap");
    if (entry.prevHash !== prevHash) return fail("prev_hash_mismatch");
    if (hashAuditLedgerEntry(entry) !== entry.hash) return fail("hash_mismatch");
    prevHash = entry.hash;
  }
  return { ok: true, organizationId, count: sorted.length, headHash: prevHash };
}

/** Service-level verify used by callers/tests: delegates to the store's chain walk. */
export async function verifyAuditLedger(
  store: AuditLedgerStore,
  organizationId: string,
): Promise<AuditLedgerVerification> {
  return store.verify(organizationId);
}

function invalidDraft(): Error {
  // Names the problem only; never echoes draft values.
  return new Error("audit ledger entry is invalid");
}

/** Exported for alternate backends (e.g. the Postgres store) to share the exact draft grammar. */
export function validateAuditLedgerDraft(draft: AuditLedgerDraft, organizationId: string): void {
  validateDraft(draft, organizationId);
}

function validateDraft(draft: AuditLedgerDraft, organizationId: string): void {
  if (
    typeof draft.eventId !== "string" ||
    draft.eventId.length === 0 ||
    typeof draft.actorId !== "string" ||
    draft.actorId.length === 0 ||
    !ACTION_PATTERN.test(draft.action ?? "") ||
    typeof draft.atISO !== "string" ||
    Number.isNaN(Date.parse(draft.atISO)) ||
    (draft.caseId !== undefined && (typeof draft.caseId !== "string" || draft.caseId.length === 0)) ||
    (draft.route !== undefined && typeof draft.route !== "string") ||
    (draft.metadata !== undefined && !isValidMetadata(draft.metadata)) ||
    (organizationId !== UNAUTHENTICATED_TENANT_ID && !OrganizationId.safeParse(organizationId).success)
  ) {
    throw invalidDraft();
  }
}

function copyEntry(entry: AuditLedgerEntry): AuditLedgerEntry {
  return structuredClone(entry);
}

abstract class BaseAuditLedgerStore implements AuditLedgerStore {
  protected entries: readonly AuditLedgerEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  /** Saves the whole next state before it replaces the current one (case-store pattern). */
  protected abstract persist(next: readonly AuditLedgerEntry[]): Promise<void>;

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private chainFor(organizationId: string): AuditLedgerEntry[] {
    return this.entries
      .filter((entry) => entry.organizationId === organizationId)
      .sort((a, b) => a.seq - b.seq);
  }

  append(draft: AuditLedgerDraft): Promise<AuditLedgerEntry> {
    return this.serial(async () => {
      const organizationId = ledgerOrganizationId(draft.organizationId);
      validateDraft(draft, organizationId);
      const chain = this.chainFor(organizationId);
      // Never extend a broken chain (design §3.5): a tampered tenant refuses new rows
      // until an operator restores/verifies it, instead of burying the evidence.
      if (!verifyAuditLedgerEntries(chain, organizationId).ok) {
        throw new Error("audit ledger chain is broken");
      }
      if (chain.some((entry) => entry.eventId === draft.eventId)) {
        throw invalidDraft();
      }
      const head = chain[chain.length - 1];
      const body: Omit<AuditLedgerEntry, "hash"> = {
        seq: chain.length + 1,
        organizationId,
        eventId: draft.eventId,
        prevHash: head?.hash ?? AUDIT_LEDGER_GENESIS_HASH,
        actorType: draft.actorType,
        actorId: draft.actorId,
        action: draft.action,
        ...(draft.caseId === undefined ? {} : { caseId: draft.caseId }),
        ...(draft.route === undefined ? {} : { route: draft.route }),
        atISO: draft.atISO,
        metadata: { ...draft.metadata },
      };
      const entry: AuditLedgerEntry = { ...body, hash: hashAuditLedgerEntry(body) };
      const next = [...this.entries, entry];
      await this.persist(next);
      this.entries = next;
      return copyEntry(entry);
    });
  }

  entriesFor(organizationId: string): Promise<readonly AuditLedgerEntry[]> {
    return this.serial(async () => this.chainFor(organizationId).map(copyEntry));
  }

  verify(organizationId: string): Promise<AuditLedgerVerification> {
    return this.serial(async () => verifyAuditLedgerEntries(this.chainFor(organizationId), organizationId));
  }

  /** Re-persists the current entries through this store's own `persist` (see {@link AuditLedgerStore.probeWritable}). */
  async probeWritable(): Promise<boolean> {
    try {
      await this.serial(async () => {
        await this.persist([...this.entries]);
      });
      return true;
    } catch {
      return false;
    }
  }
}

/** Keeps the ledger in memory. Used by tests and hosted demos. Nothing survives a restart. */
export class InMemoryAuditLedgerStore extends BaseAuditLedgerStore {
  protected async persist(): Promise<void> {
    // Nothing to save.
  }
}

interface StoredLedgerFile {
  readonly version: 1;
  readonly entries: readonly unknown[];
}

function isValidStoredEntry(value: unknown): value is AuditLedgerEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    Number.isInteger(entry.seq) &&
    (entry.seq as number) >= 1 &&
    typeof entry.organizationId === "string" &&
    entry.organizationId.length > 0 &&
    (entry.organizationId === UNAUTHENTICATED_TENANT_ID ||
      OrganizationId.safeParse(entry.organizationId).success) &&
    typeof entry.eventId === "string" &&
    entry.eventId.length > 0 &&
    typeof entry.prevHash === "string" &&
    HASH_PATTERN.test(entry.prevHash) &&
    typeof entry.hash === "string" &&
    HASH_PATTERN.test(entry.hash) &&
    (entry.actorType === "clinician" || entry.actorType === "patient" || entry.actorType === "system") &&
    typeof entry.actorId === "string" &&
    entry.actorId.length > 0 &&
    typeof entry.action === "string" &&
    ACTION_PATTERN.test(entry.action) &&
    (entry.caseId === undefined || typeof entry.caseId === "string") &&
    (entry.route === undefined || typeof entry.route === "string") &&
    typeof entry.atISO === "string" &&
    !Number.isNaN(Date.parse(entry.atISO)) &&
    isValidMetadata(entry.metadata)
  );
}

/**
 * Loads shapes only — deliberately not the chain. A field-flipped or row-deleted file
 * must still load so `verify()` can diagnose the tamper; a structurally unreadable
 * file fails closed at construction, naming the problem only (case-store pattern).
 */
function loadEntries(file: URL): AuditLedgerEntry[] {
  const path = fileURLToPath(file);
  if (!existsSync(path)) {
    return [];
  }
  const unreadable = (): Error => new Error("audit ledger file is unreadable");
  let parsed: StoredLedgerFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as StoredLedgerFile;
  } catch {
    throw unreadable();
  }
  if (parsed.version !== 1 || !Array.isArray(parsed.entries) || !parsed.entries.every(isValidStoredEntry)) {
    throw unreadable();
  }
  return parsed.entries.map(copyEntry);
}

/**
 * Keeps the ledger in one JSON file: temp file + rename, mode `0o600`, whole-file
 * rewrite per append — the same durability pattern as `JsonFileCaseStore`.
 */
export class JsonFileAuditLedgerStore extends BaseAuditLedgerStore {
  private readonly file: URL;

  constructor(file: URL) {
    super();
    this.file = file;
    this.entries = loadEntries(file);
  }

  /** The backing file URL; lets callers detect another writer targeting the same file. */
  get fileUrl(): URL {
    return this.file;
  }

  protected async persist(next: readonly AuditLedgerEntry[]): Promise<void> {
    const path = fileURLToPath(this.file);
    const body: StoredLedgerFile = { version: 1, entries: next };
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  }
}

/** Platform event (`authn_failed`, `case_deleted`) → ledger draft, by reference to its event id. */
export function platformEventToLedgerDraft(event: PlatformAuditEvent): AuditLedgerDraft {
  return {
    eventId: event.id,
    atISO: event.atISO,
    actorType: event.actorType,
    actorId: event.actorId,
    action: event.action,
    ...(event.organizationId === undefined ? {} : { organizationId: event.organizationId }),
    ...(event.caseId === undefined ? {} : { caseId: event.caseId }),
    ...(event.route === undefined ? {} : { route: event.route }),
    ...(event.metadata === undefined ? {} : { metadata: { ...event.metadata } }),
  };
}

/**
 * Case-bound `AuditEvent` → mirrored ledger draft, by reference (`eventId` only).
 * The clinical fields the core schema permits (`before`/`after`/`factKey`) are never
 * copied, even when present on the input. `organizationId` is the verified tenant of
 * the caller that produced the event — never read off the event or the case body.
 */
export function caseAuditEventToLedgerDraft(event: AuditEvent, organizationId: string): AuditLedgerDraft {
  return {
    eventId: event.id,
    atISO: event.atISO,
    actorType: event.actorType,
    actorId: event.actorId,
    action: event.action,
    organizationId,
    caseId: event.caseId,
    ...(event.metadata === undefined ? {} : { metadata: { ...event.metadata } }),
  };
}

/**
 * Sink composition used by the app: the ledger (system of record) is written first,
 * then the legacy PR1 sink (custom callback or the default in-memory collector) is
 * notified. A throw from either propagates, preserving PR1 fail-closed/fail-open
 * semantics at each call site; a row already written is the audit-before-action
 * record of the attempt (e.g. a deletion a legacy sink then aborted).
 */
export function createLedgerPlatformAuditSink(
  ledger: AuditLedgerStore,
  legacy?: PlatformAuditSink,
): PlatformAuditSink {
  return async (event: PlatformAuditEvent): Promise<void> => {
    await ledger.append(platformEventToLedgerDraft(event));
    await legacy?.(event);
  };
}
