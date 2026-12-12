import {
  APPOINTMENT_ACTIVE_STATUSES,
  AppointmentRecordV1,
  type AppointmentRecordV1 as AppointmentRecordV1Document,
  type AppointmentStatus,
} from "@sancho/core";
import { ApiError } from "../errors.js";

/**
 * Tenant-scoped appointment storage.
 *
 * Every read the routes make is scoped by `tenantId`; `tenantFor` is the one unscoped lookup
 * and exists only so the routes can tell an unknown id (404) from another tenant's id (403),
 * mirroring `CaseStore.organizationFor`. Subject binding (patient own, clinician assigned) is
 * the routes' decision, not the store's: the store returns tenant rows and the route filters.
 *
 * Honest slot semantics live in the store, so every implementation shares them: an active
 * (`scheduled`/`confirmed`) record may not overlap another active record in the same tenant
 * for the same patient, nor for the same assigned clinician. Overlap is half-open
 * (`[startsAt, endsAt)`), so back-to-back appointments are allowed. A conflicting create or
 * reschedule fails with `conflict` on `startsAt`/`endsAt` and stores nothing; the requested
 * time is never silently moved ("snapped") to a nearby free slot. Terminal records
 * (`cancelled`/`completed`/`no_show`) never block a slot, and cancelling frees it.
 *
 * This port slice ships only the in-memory implementation. Persistent stores need seams that
 * do not exist in this tree yet (an AAD-bound payload codec for SQLite; the Postgres RLS
 * pool/schema helpers and `pg` dependency for Postgres), so they follow as separate work
 * behind this same interface rather than being simulated here.
 */
export interface AppointmentListFilter {
  readonly tenantId: string;
  readonly from?: string;
  readonly to?: string;
  readonly status?: AppointmentStatus;
}

export interface AppointmentStore {
  /**
   * Stores a new record. Throws `conflict` when the id already exists (ids are
   * server-generated) or when the slot is honestly taken (see the module header).
   */
  create(record: AppointmentRecordV1Document): Promise<AppointmentRecordV1Document>;
  /** The record with this id in this tenant, or undefined (unknown id or another tenant). */
  get(id: string, tenantId: string): Promise<AppointmentRecordV1Document | undefined>;
  /** The owning tenant of an id regardless of caller, or undefined when unknown. Routes use it only for 404-vs-403. */
  tenantFor(id: string): Promise<string | undefined>;
  /** Tenant rows matching the filter, ordered by `startsAt` then `id`. */
  list(filter: AppointmentListFilter): Promise<readonly AppointmentRecordV1Document[]>;
  /**
   * Replaces the stored record (reschedule/cancel). The record's tenant must match the stored
   * tenant. Throws `not_found` for an unknown id, `tenant_access_denied` on a tenant mismatch,
   * and `conflict` when the new slot is honestly taken by another active appointment.
   */
  update(record: AppointmentRecordV1Document): Promise<AppointmentRecordV1Document>;
}

function copy(record: AppointmentRecordV1Document): AppointmentRecordV1Document {
  return structuredClone(record);
}

function inWindow(record: AppointmentRecordV1Document, filter: AppointmentListFilter): boolean {
  if (filter.status !== undefined && record.status !== filter.status) return false;
  if (filter.from !== undefined && Date.parse(record.endsAt) <= Date.parse(filter.from)) return false;
  if (filter.to !== undefined && Date.parse(record.startsAt) >= Date.parse(filter.to)) return false;
  return true;
}

function byStartThenId(a: AppointmentRecordV1Document, b: AppointmentRecordV1Document): number {
  return a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id);
}

function isActive(record: AppointmentRecordV1Document): boolean {
  return APPOINTMENT_ACTIVE_STATUSES.includes(record.status);
}

/** Half-open overlap: an appointment ending exactly when another starts does not conflict. */
function overlaps(a: AppointmentRecordV1Document, b: AppointmentRecordV1Document): boolean {
  return Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
}

/**
 * True when `existing` honestly holds the slot `candidate` asks for: same tenant, both
 * active, overlapping windows, and the same patient or the same assigned clinician.
 * An unassigned clinician blocks nobody on the clinician axis (the pool is unclaimed).
 */
function blocksSlot(existing: AppointmentRecordV1Document, candidate: AppointmentRecordV1Document): boolean {
  if (existing.id === candidate.id) return false;
  if (existing.tenantId !== candidate.tenantId) return false;
  if (!isActive(existing)) return false;
  if (!overlaps(existing, candidate)) return false;
  if (existing.patientSubjectId === candidate.patientSubjectId) return true;
  return existing.clinicianSubjectId !== undefined && existing.clinicianSubjectId === candidate.clinicianSubjectId;
}

function assertSlotFree(
  records: Iterable<AppointmentRecordV1Document>,
  candidate: AppointmentRecordV1Document,
): void {
  if (!isActive(candidate)) return;
  for (const existing of records) {
    if (blocksSlot(existing, candidate)) throw new ApiError("conflict", ["startsAt", "endsAt"]);
  }
}

/**
 * In-memory appointments. Used by tests and the demo harness. Nothing survives a restart and
 * records are held in plaintext in process memory only; a persistent deployment needs an
 * encrypted store behind this interface, which is not part of this slice.
 */
export class MemoryAppointmentStore implements AppointmentStore {
  private readonly records = new Map<string, AppointmentRecordV1Document>();
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(work: () => T): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  create(record: AppointmentRecordV1Document): Promise<AppointmentRecordV1Document> {
    const parsed = AppointmentRecordV1.parse(record);
    return this.serial(() => {
      if (this.records.has(parsed.id)) throw new ApiError("conflict", ["id"]);
      assertSlotFree(this.records.values(), parsed);
      this.records.set(parsed.id, copy(parsed));
      return copy(parsed);
    });
  }

  get(id: string, tenantId: string): Promise<AppointmentRecordV1Document | undefined> {
    return this.serial(() => {
      const stored = this.records.get(id);
      return stored === undefined || stored.tenantId !== tenantId ? undefined : copy(stored);
    });
  }

  tenantFor(id: string): Promise<string | undefined> {
    return this.serial(() => this.records.get(id)?.tenantId);
  }

  list(filter: AppointmentListFilter): Promise<readonly AppointmentRecordV1Document[]> {
    return this.serial(() =>
      [...this.records.values()]
        .filter((record) => record.tenantId === filter.tenantId && inWindow(record, filter))
        .sort(byStartThenId)
        .map(copy),
    );
  }

  update(record: AppointmentRecordV1Document): Promise<AppointmentRecordV1Document> {
    const parsed = AppointmentRecordV1.parse(record);
    return this.serial(() => {
      const stored = this.records.get(parsed.id);
      if (stored === undefined) throw new ApiError("not_found");
      if (stored.tenantId !== parsed.tenantId) throw new ApiError("tenant_access_denied", ["tenant"]);
      assertSlotFree(this.records.values(), parsed);
      this.records.set(parsed.id, copy(parsed));
      return copy(parsed);
    });
  }
}
