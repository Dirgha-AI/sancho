import { CallRecord, transitionCall, type CallEvent } from "@sancho/core";
import { ApiError } from "../errors.js";

/**
 * Durable call records, keyed by call ID and scoped by organization.
 *
 * A stored call changes only through `appendEvent`, which applies the transport-neutral `transitionCall` contract.
 * A create is an insert: replaying the same record returns the stored one, while a record that disagrees with what is
 * already stored fails with `conflict`, so a raw record can never rewrite call history.
 */
export interface CallStore {
  /**
   * Inserts a call. A replay of the identical record returns the stored copy; a different record with the same ID
   * fails with `conflict`. A record whose tenant differs from the stored call fails with `tenant_access_denied`.
   */
  create(record: CallRecord): Promise<CallRecord>;
  /**
   * Returns a copy of the call, or undefined when the ID is unknown. When `organizationId` is given the call must
   * belong to that organization, otherwise the read fails with `tenant_access_denied`.
   */
  get(id: string, organizationId?: string): Promise<CallRecord | undefined>;
  /**
   * Applies one validated event at `now` and stores the resulting record. An event the state machine rejects —
   * including any event on a closed or failed call — throws `VoiceCallTransitionError` and leaves the stored call
   * unchanged.
   */
  appendEvent(id: string, event: CallEvent, now: string, organizationId?: string): Promise<CallRecord>;
  /**
   * Lists the organization's calls, newest first. Omit `limit` to read every stored call for the organization;
   * a limit that is not a positive integer fails with `invalid_request`.
   */
  listByOrganization(organizationId: string, limit?: number): Promise<readonly CallRecord[]>;
  /** Removes the call. Throws `not_found` when the ID is unknown. */
  delete(id: string, organizationId?: string): Promise<void>;
}

/** JSON with sorted keys, so two equal values always produce the same text. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
    }
    return item;
  });
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

/**
 * Validates an incoming record against the strict call schema. Strict parsing rejects keys the contract does not
 * name, so a transcript, patient field, or other free text cannot be stored beside the call state.
 */
function asRecord(record: CallRecord): CallRecord {
  const parsed = CallRecord.safeParse(record);
  if (!parsed.success) {
    throw new ApiError("invalid_request", ["record"]);
  }
  return parsed.data;
}

/** In-memory call store. Used by tests and hosted demos; nothing survives a restart. */
export class MemoryCallStore implements CallStore {
  private readonly calls: Map<string, CallRecord> = new Map();

  // Each method reads and writes the map without awaiting, so a single call is atomic even when two are in flight.
  async create(record: CallRecord): Promise<CallRecord> {
    const incoming = asRecord(record);
    const existing = this.calls.get(incoming.id);
    if (existing === undefined) {
      const stored = copy(incoming);
      this.calls.set(stored.id, stored);
      return copy(stored);
    }
    this.ensureTenant(existing, incoming.tenantOrganizationId);
    if (stable(existing) !== stable(incoming)) {
      throw new ApiError("conflict");
    }
    return copy(existing);
  }

  async get(id: string, organizationId?: string): Promise<CallRecord | undefined> {
    const stored = this.calls.get(id);
    if (stored === undefined) {
      return undefined;
    }
    this.ensureTenant(stored, organizationId);
    return copy(stored);
  }

  async appendEvent(id: string, event: CallEvent, now: string, organizationId?: string): Promise<CallRecord> {
    const stored = this.calls.get(id);
    if (stored === undefined) {
      throw new ApiError("not_found");
    }
    this.ensureTenant(stored, organizationId);
    // The transition is computed before anything is written, so a rejected event cannot leave a partial call behind.
    const next = transitionCall(copy(stored), copy(event), now);
    this.calls.set(id, copy(next));
    return copy(next);
  }

  async listByOrganization(organizationId: string, limit?: number): Promise<readonly CallRecord[]> {
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new ApiError("invalid_request", ["limit"]);
    }
    const scoped = [...this.calls.values()]
      .filter((record) => record.tenantOrganizationId === organizationId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const selected = limit === undefined ? scoped : scoped.slice(0, limit);
    return selected.map((record) => copy(record));
  }

  async delete(id: string, organizationId?: string): Promise<void> {
    const stored = this.calls.get(id);
    if (stored === undefined) {
      throw new ApiError("not_found");
    }
    this.ensureTenant(stored, organizationId);
    this.calls.delete(id);
  }

  private ensureTenant(record: CallRecord, organizationId: string | undefined): void {
    if (organizationId !== undefined && record.tenantOrganizationId !== organizationId) {
      throw new ApiError("tenant_access_denied", ["tenant"]);
    }
  }
}
