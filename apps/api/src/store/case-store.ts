import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CaseRecord, OrganizationId, type AuditEvent, type CaseStatus, type Prescription } from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import { approvalReceiptValidFor } from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";

export interface CaseListFilter {
  readonly status?: CaseStatus;
  readonly cursor?: string;
  readonly limit: number;
  readonly organizationId?: string;
  readonly includeUnowned?: boolean;
}

export interface CaseListPage {
  readonly items: readonly CaseRecord[];
  readonly nextCursor?: string;
}

/**
 * Stores cases by ID. Prescriptions and audit events are append-only: an upsert that drops or changes one fails with
 * `conflict`. Provenance is kept beside each case, because core's `CaseRecord.provenance` holds only stage, provider
 * and model.
 */
export interface CaseStore {
  get(id: string): Promise<CaseRecord | undefined>;
  list(filter: CaseListFilter): Promise<CaseListPage>;
  upsert(record: CaseRecord, organizationId?: string): Promise<{ readonly created: boolean }>;
  organizationFor(id: string): Promise<string | undefined>;
  appendAudit(id: string, event: AuditEvent): Promise<void>;
  /**
   * Stores an approved prescription and its audit event in one step. When a receipt is given it is stored in the
   * same step and must validate against exactly this prescription; an approval without one leaves any stored
   * receipt unchanged.
   */
  approve(id: string, prescription: Prescription, event: AuditEvent, receipt?: SignedReceiptType): Promise<void>;
  /** The receipt from the latest approval that carried one, or undefined when no approval issued a receipt. */
  receiptFor(id: string): Promise<SignedReceiptType | undefined>;
  appendProvenance(id: string, entry: Provenance): Promise<void>;
  provenanceFor(id: string): Promise<readonly Provenance[]>;
  /** Removes the case and its provenance. Throws `not_found` when the case is unknown. */
  delete(id: string): Promise<void>;
  /**
   * True when `consentId` names a granted record of `kind` on a stored case. The voice lane uses this to refuse a
   * room token until the microphone and cloud-processing consents are both on record.
   */
  hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
  ): Promise<boolean>;
  hasCloudConsent(consentId: string, organizationId?: string): Promise<boolean>;
}

interface StoredCase {
  readonly record: CaseRecord;
  readonly provenance: readonly Provenance[];
  readonly organizationId?: string;
  readonly receipt?: SignedReceiptType;
}

type CaseMap = Map<string, StoredCase>;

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

/** Keeps every prescription and audit event that is already stored. Throws `conflict` when a post drops or edits one. */
export function mergeCaseRecord(existing: CaseRecord | undefined, incoming: CaseRecord): CaseRecord {
  if (existing === undefined) {
    return incoming;
  }
  for (const stored of existing.prescriptions) {
    const match = incoming.prescriptions.find((item) => item.id === stored.id);
    if (match === undefined || stable(match) !== stable(stored)) {
      throw new ApiError("conflict");
    }
  }
  for (const stored of existing.auditEvents) {
    const match = incoming.auditEvents.find((item) => item.id === stored.id);
    if (match === undefined || stable(match) !== stable(stored)) {
      throw new ApiError("conflict");
    }
  }
  return incoming;
}

export function appendApprovalToRecord(
  existing: CaseRecord | undefined,
  prescription: Prescription | undefined,
  event: AuditEvent,
): CaseRecord {
  if (existing === undefined) {
    throw new ApiError("not_found");
  }
  let prescriptions = existing.prescriptions;
  if (prescription !== undefined) {
    const stored = prescriptions.find((item) => item.id === prescription.id);
    if (stored === undefined) {
      prescriptions = [...prescriptions, prescription];
    } else if (stable(stored) !== stable(prescription)) {
      throw new ApiError("conflict");
    }
  }
  if (existing.auditEvents.some((item) => item.id === event.id)) {
    throw new ApiError("conflict");
  }
  return { ...existing, clinicianStatus: prescription !== undefined ? "approved" : existing.clinicianStatus, prescriptions, auditEvents: [...existing.auditEvents, event] };
}

abstract class BaseCaseStore implements CaseStore {
  protected state: CaseMap = new Map();
  private queue: Promise<unknown> = Promise.resolve();

  /** Saves the whole state. Called before the new state replaces the old one, so a failed save changes nothing. */
  protected abstract persist(next: CaseMap): Promise<void>;

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private read<T>(select: (state: CaseMap) => T): Promise<T> {
    return this.serial(async () => select(this.state));
  }

  /** Runs `change` on a copy of the state. Only a successful change is saved and becomes the new state. */
  private mutate<T>(change: (draft: CaseMap) => T): Promise<T> {
    return this.serial(async () => {
      const draft: CaseMap = new Map(this.state);
      const result = change(draft);
      await this.persist(draft);
      this.state = draft;
      return result;
    });
  }

  get(id: string): Promise<CaseRecord | undefined> {
    return this.read((state) => {
      const stored = state.get(id);
      return stored === undefined ? undefined : copy(stored.record);
    });
  }

  list(filter: CaseListFilter): Promise<CaseListPage> {
    return this.read((state) => {
      const sorted = [...state.values()]
        .filter(
          (stored) =>
            (filter.organizationId === undefined ||
              stored.organizationId === filter.organizationId ||
              (filter.includeUnowned === true && stored.organizationId === undefined)) &&
            (filter.status === undefined || stored.record.clinicianStatus === filter.status),
        )
        .map((stored) => stored.record)
        .sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO) || b.id.localeCompare(a.id));

      let start = 0;
      if (filter.cursor !== undefined) {
        const index = sorted.findIndex((record) => record.id === filter.cursor);
        if (index < 0) {
          throw new ApiError("invalid_request", ["cursor"]);
        }
        start = index + 1;
      }

      const items = sorted.slice(start, start + filter.limit).map((record) => copy(record));
      const hasMore = start + filter.limit < sorted.length;
      const last = items[items.length - 1];
      return hasMore && last !== undefined ? { items, nextCursor: last.id } : { items };
    });
  }

  upsert(record: CaseRecord, organizationId?: string): Promise<{ readonly created: boolean }> {
    return this.mutate((draft) => {
      const existing = draft.get(record.id);
      if (
        organizationId !== undefined &&
        existing?.organizationId !== undefined &&
        existing.organizationId !== organizationId
      ) {
        throw new ApiError("tenant_access_denied", ["tenant"]);
      }
      const merged = mergeCaseRecord(existing?.record, copy(record));
      draft.set(record.id, {
        record: merged,
        provenance: existing?.provenance ?? [],
        organizationId: organizationId ?? existing?.organizationId,
        ...(existing?.receipt === undefined ? {} : { receipt: existing.receipt }),
      });
      return { created: existing === undefined };
    });
  }

  organizationFor(id: string): Promise<string | undefined> {
    return this.read((state) => state.get(id)?.organizationId);
  }

  appendAudit(id: string, event: AuditEvent): Promise<void> {
    return this.mutate((draft) => {
      const existing = draft.get(id);
      const record = appendApprovalToRecord(existing?.record, undefined, copy(event));
      draft.set(id, {
        record,
        provenance: existing?.provenance ?? [],
        organizationId: existing?.organizationId,
        ...(existing?.receipt === undefined ? {} : { receipt: existing.receipt }),
      });
    });
  }

  approve(id: string, prescription: Prescription, event: AuditEvent, receipt?: SignedReceiptType): Promise<void> {
    return this.mutate((draft) => {
      if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription)) {
        throw new ApiError("conflict", ["receipt"]);
      }
      const existing = draft.get(id);
      const record = appendApprovalToRecord(existing?.record, copy(prescription), copy(event));
      const storedReceipt = receipt === undefined ? existing?.receipt : copy(receipt);
      draft.set(id, {
        record,
        provenance: existing?.provenance ?? [],
        organizationId: existing?.organizationId,
        ...(storedReceipt === undefined ? {} : { receipt: storedReceipt }),
      });
    });
  }

  receiptFor(id: string): Promise<SignedReceiptType | undefined> {
    return this.read((state) => {
      const receipt = state.get(id)?.receipt;
      return receipt === undefined ? undefined : copy(receipt);
    });
  }

  appendProvenance(id: string, entry: Provenance): Promise<void> {
    return this.mutate((draft) => {
      const existing = draft.get(id);
      if (existing === undefined) {
        throw new ApiError("not_found");
      }
      draft.set(id, {
        record: existing.record,
        provenance: [...existing.provenance, { ...entry }],
        organizationId: existing.organizationId,
        ...(existing.receipt === undefined ? {} : { receipt: existing.receipt }),
      });
    });
  }

  delete(id: string): Promise<void> {
    return this.mutate((draft) => {
      if (!draft.delete(id)) {
        throw new ApiError("not_found");
      }
    });
  }

  provenanceFor(id: string): Promise<readonly Provenance[]> {
    return this.read((state) => {
      const stored = state.get(id);
      if (stored === undefined) {
        throw new ApiError("not_found");
      }
      return stored.provenance.map((entry) => ({ ...entry }));
    });
  }

  hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
  ): Promise<boolean> {
    return this.read((state) =>
      [...state.values()].some(
        (stored) =>
          (organizationId === undefined || stored.organizationId === organizationId) &&
          stored.record.consents.some(
            (consent) => consent.id === consentId && consent.kind === kind && consent.granted,
          ),
      ),
    );
  }

  hasCloudConsent(consentId: string, organizationId?: string): Promise<boolean> {
    return this.hasConsent(consentId, "cloud_processing", organizationId);
  }
}

/** Keeps cases in memory. Used by tests and hosted demos. Nothing survives a restart. */
export class MemoryCaseStore extends BaseCaseStore {
  protected async persist(): Promise<void> {
    // Nothing to save.
  }
}

interface StoredFile {
  readonly version: 1;
  readonly cases: readonly {
    readonly record: unknown;
    readonly provenance: unknown;
    readonly organizationId?: unknown;
    readonly receipt?: unknown;
  }[];
}

function loadState(file: URL): CaseMap {
  const state: CaseMap = new Map();
  const path = fileURLToPath(file);
  if (!existsSync(path)) {
    return state;
  }
  // The message names the problem only. It never includes file contents.
  const unreadable = (): Error => new Error("case store file is unreadable");
  let parsed: StoredFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as StoredFile;
  } catch {
    throw unreadable();
  }
  if (parsed.version !== 1 || !Array.isArray(parsed.cases)) {
    throw unreadable();
  }
  for (const entry of parsed.cases) {
    const record = CaseRecord.safeParse(entry.record);
    if (
      !record.success ||
      !Array.isArray(entry.provenance) ||
      (entry.organizationId !== undefined && !OrganizationId.safeParse(entry.organizationId).success)
    ) {
      throw unreadable();
    }
    let receipt: SignedReceiptType | undefined;
    if (entry.receipt !== undefined) {
      const parsed = SignedReceipt.safeParse(entry.receipt);
      if (
        !parsed.success ||
        !record.data.prescriptions.some((item) => approvalReceiptValidFor(parsed.data, record.data.id, item))
      ) {
        throw unreadable();
      }
      receipt = parsed.data;
    }
    state.set(record.data.id, {
      record: record.data,
      provenance: entry.provenance as Provenance[],
      organizationId: entry.organizationId as string | undefined,
      ...(receipt === undefined ? {} : { receipt }),
    });
  }
  return state;
}

/**
 * Keeps cases in one JSON file. Each save writes a temporary file and then renames it over the old one, so a crash
 * leaves either the old file or the new one.
 */
export class JsonFileCaseStore extends BaseCaseStore {
  private readonly file: URL;

  constructor(file: URL) {
    super();
    this.file = file;
    this.state = loadState(file);
  }

  protected async persist(next: CaseMap): Promise<void> {
    const path = fileURLToPath(this.file);
    const body: StoredFile = { version: 1, cases: [...next.values()] };
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  }
}
