import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CaseRecord,
  OrganizationId,
  type AuditEvent,
  type CaseStatus,
  type ConsentRecord,
  type Prescription,
} from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import {
  approvalReceiptValidFor,
  type ApprovalReceiptTrustOptions,
} from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";

/**
 * Optional store wiring (X15): `receiptTrust` pins approval-receipt
 * verification to an expected public key (or refuses embedded-key TOFU via
 * `requirePinnedKey`). Omitted keeps the historical embedded-key check.
 * The standalone server resolves it from the receipt key pair / pin env.
 */
export interface CaseStoreOptions {
  readonly receiptTrust?: ApprovalReceiptTrustOptions;
}

export interface CaseListFilter {
  readonly status?: CaseStatus;
  readonly cursor?: string;
  readonly limit: number;
  readonly organizationId?: string;
  readonly includeUnowned?: boolean;
  /** When set, only cases server-stamped with this subject are listed. Unbound cases never match. */
  readonly subjectId?: string;
}

export interface CaseListPage {
  readonly items: readonly CaseRecord[];
  readonly nextCursor?: string;
}

/**
 * Optional binding for a consent check (F-02). `caseId` pins the consent to the case it was recorded on;
 * `subjectId` pins it to the subject it was stamped for (a record without a stamped subject is a legacy or
 * demo-seeded record and is not subject-checked); `now` is the server clock in ms (defaults to `Date.now()`).
 */
export interface ConsentCheckOptions {
  readonly caseId?: string;
  readonly subjectId?: string;
  readonly now?: number;
}

/** True when one stored consent record satisfies kind, grant, withdrawal, expiry and subject binding at `now`. */
export function consentRecordMatches(
  consent: ConsentRecord,
  kind: "microphone" | "camera" | "cloud_processing",
  options: ConsentCheckOptions = {},
): boolean {
  if (consent.kind !== kind || !consent.granted) return false;
  if (consent.withdrawnAtISO !== undefined) return false;
  if (options.subjectId !== undefined && consent.subjectId !== undefined && consent.subjectId !== options.subjectId) {
    return false;
  }
  const now = options.now ?? Date.now();
  const recordedAt = Date.parse(consent.recordedAtISO);
  if (!Number.isFinite(recordedAt) || recordedAt > now) return false;
  if (consent.expiresAtISO !== undefined) {
    const expiresAt = Date.parse(consent.expiresAtISO);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return false;
  }
  return true;
}

/**
 * Minimal audit metadata retained on a tombstone (design §3.5): who/when/what in code form only.
 * `before`/`after` free text is PHI and is shredded with the record, never carried onto the stub.
 */
export interface CaseTombstoneAuditEntry {
  readonly action: "case_deleted";
  readonly atISO: string;
  readonly deletionId?: string;
  /** Pseudonymised actor reference (`digest:sha256:…`) from the deletion register, never a raw id. */
  readonly actorRef?: string;
}

/**
 * What replaces a purged case inside the store: routing key + organisation + deletion pointer only.
 * No facts, transcripts, OCR, answers, prescriptions, consents, provenance payloads, receipts or
 * audit free text survive — reads treat the case as absent while the id stays retired forever.
 */
export interface CaseTombstoneStub {
  readonly caseId: string;
  readonly organizationId?: string;
  readonly deletedAtISO: string;
  readonly deletionId?: string;
  readonly audit: readonly CaseTombstoneAuditEntry[];
}

export interface TombstoneCaseInput {
  readonly deletedAtISO: string;
  readonly deletionId?: string;
  /** Pseudonymised actor reference recorded on the stub's single `case_deleted` audit entry. */
  readonly actorRef?: string;
}

/** Counts of the references shredded with the record. Counts only — never content. */
export interface TombstoneShreddedCounts {
  readonly facts: number;
  readonly answers: number;
  readonly ocrCandidates: number;
  readonly prescriptions: number;
  readonly consents: number;
  readonly auditEvents: number;
  readonly provenanceEntries: number;
  /** Distinct media blob ids detached from the record (audio answers, evidence audio, OCR photos). */
  readonly mediaBlobs: number;
  readonly receiptPresent: boolean;
}

export interface TombstoneCaseResult {
  readonly stub: CaseTombstoneStub;
  /** True when the case was already a tombstone: nothing was re-shredded and no audit entry was added. */
  readonly alreadyTombstoned: boolean;
  readonly shredded: TombstoneShreddedCounts;
}

const ZERO_SHREDDED: TombstoneShreddedCounts = {
  facts: 0,
  answers: 0,
  ocrCandidates: 0,
  prescriptions: 0,
  consents: 0,
  auditEvents: 0,
  provenanceEntries: 0,
  mediaBlobs: 0,
  receiptPresent: false,
};

/**
 * Stores cases by ID. Prescriptions are append-only (dropping/changing one via upsert fails with `conflict`).
 * Audit events are server-owned and preserved across upserts (see `mergeCaseRecord`); editing a stored one
 * conflicts. The client-owned fields of a stored consent are likewise immutable (F-02); server-bound consent
 * fields are stamped by the live route, not by the client. Provenance is kept beside each case, because core's
 * `CaseRecord.provenance` holds only stage, provider and model.
 */
export interface CaseStore {
  get(id: string): Promise<CaseRecord | undefined>;
  list(filter: CaseListFilter): Promise<CaseListPage>;
  upsert(
    record: CaseRecord,
    organizationId?: string,
    subjectId?: string,
  ): Promise<{ readonly created: boolean }>;
  organizationFor(id: string): Promise<string | undefined>;
  /**
   * The subject server-stamped when the case was created, or undefined for a legacy/demo-seed case written without
   * a binding. The binding is set once at creation and never reassigned by a later upsert.
   */
  subjectFor(id: string): Promise<string | undefined>;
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
   * Replaces the stored case with a tombstone stub: the record, its provenance side rows and any
   * receipt are shredded (in memory, by rewriting the JSON file in a new generation, or by deleting
   * the SQLite/Postgres rows behind a stub side row), and one minimal `case_deleted` audit entry is
   * kept on the stub. Optional so embedder stores without tombstone support do not pretend: the
   * purge worker skips them fail-closed. Throws `not_found` when the case is unknown;
   * re-tombstoning is an idempotent no-op.
   */
  tombstoneCase?(id: string, input: TombstoneCaseInput): Promise<TombstoneCaseResult>;
  /** The tombstone stub for a purged case, or undefined when the case is live or unknown. */
  tombstoneFor?(id: string): Promise<CaseTombstoneStub | undefined>;
  /**
   * Distinct organisation ids holding a live case or a tombstone stub (unowned cases excluded),
   * sorted. The standalone server's deletion purge scheduler sweeps these tenants; embedder
   * stores without it are swept only for tenants the embedder names.
   */
  organizationIds?(): Promise<readonly string[]>;
  /**
   * True when `consentId` names a granted record of `kind` on a stored case. The voice lane uses this to refuse a
   * room token until the microphone and cloud-processing consents are both on record.
   */
  hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
    options?: ConsentCheckOptions,
  ): Promise<boolean>;
  hasCloudConsent(consentId: string, organizationId?: string, options?: ConsentCheckOptions): Promise<boolean>;
  /**
   * X3 readiness probe: prove the backend accepts writes without changing its
   * contents (rolled-back insert, or an atomic rewrite of the current state).
   * Optional: embedder stores without it fall back to a read probe in
   * `observability/readiness.ts`. Resolves false instead of throwing.
   */
  probeWritable?(): Promise<boolean>;
}

type StoredCase =
  | {
      readonly kind: "live";
      readonly record: CaseRecord;
      readonly provenance: readonly Provenance[];
      readonly organizationId?: string;
      /** Server-stamped creating subject, kept beside the record like `organizationId`. Never part of `CaseRecord`. */
      readonly subjectId?: string;
      readonly receipt?: SignedReceiptType;
    }
  | { readonly kind: "tombstone"; readonly stub: CaseTombstoneStub };

function liveRecord(stored: StoredCase | undefined): CaseRecord | undefined {
  return stored?.kind === "live" ? stored.record : undefined;
}

function liveProvenance(stored: StoredCase | undefined): readonly Provenance[] {
  return stored?.kind === "live" ? stored.provenance : [];
}

function liveOrganization(stored: StoredCase | undefined): string | undefined {
  if (stored === undefined) return undefined;
  return stored.kind === "live" ? stored.organizationId : stored.stub.organizationId;
}

function liveReceipt(stored: StoredCase | undefined): SignedReceiptType | undefined {
  return stored?.kind === "live" ? stored.receipt : undefined;
}

/** Distinct media blob ids a record references; detaching the record detaches every one of them. */
export function mediaBlobIds(record: CaseRecord): ReadonlySet<string> {
  const ids = new Set<string>();
  if (record.originalAudioBlobId !== undefined) ids.add(record.originalAudioBlobId);
  for (const answer of record.answers) {
    if (answer.audioBlobId !== undefined) ids.add(answer.audioBlobId);
  }
  for (const fact of record.facts) {
    if (fact.evidenceRef?.audioBlobId !== undefined) ids.add(fact.evidenceRef.audioBlobId);
  }
  for (const candidate of record.ocrCandidates) {
    ids.add(candidate.sourcePhotoBlobId);
  }
  return ids;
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
  // Audit events are server-owned (E5 PR1): the HTTP layer already rejects any
  // client-supplied event, and legitimate re-POSTs carry `auditEvents: []`. Stored
  // events are therefore preserved across an upsert instead of requiring the client to
  // echo them back (which would make every idempotent retry conflict once the server
  // emits). An incoming event that reuses a stored id with different content is still an
  // edit and conflicts; genuinely new events from internal callers are appended.
  // Prescription replay protection above is unchanged: dropping one still conflicts.
  const incomingExtra = incoming.auditEvents.filter((item) => {
    const stored = existing.auditEvents.find((candidate) => candidate.id === item.id);
    if (stored === undefined) {
      return true;
    }
    if (stable(stored) !== stable(item)) {
      throw new ApiError("conflict");
    }
    return false;
  });
  // Consents are append-only for their client-owned fields (F-02): a stored consent cannot be flipped or
  // edited by a later upsert. Server-bound fields (provider, subject, timestamps) are excluded here because the
  // live route stamps them server-side and a legitimate re-post may still carry the client's unstamped copy.
  // A stored consent that is absent from the incoming record is a withdrawal by disappearance (E5 audit
  // semantics: the route emits `consent_withdrawn`); it no longer satisfies any consent check, so dropping
  // one can only narrow access, never widen it.
  for (const stored of existing.consents) {
    const match = incoming.consents.find((item) => item.id === stored.id);
    if (match === undefined) continue;
    const clientOwned = (consent: ConsentRecord) => ({
      kind: consent.kind,
      granted: consent.granted,
      language: consent.language,
      textVersion: consent.textVersion,
    });
    if (stable(clientOwned(match)) !== stable(clientOwned(stored))) {
      throw new ApiError("conflict");
    }
  }
  return { ...incoming, auditEvents: [...existing.auditEvents, ...incomingExtra] };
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
  protected readonly receiptTrust: ApprovalReceiptTrustOptions;

  constructor(options: CaseStoreOptions = {}) {
    this.receiptTrust = options.receiptTrust ?? {};
  }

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
      const record = liveRecord(state.get(id));
      return record === undefined ? undefined : copy(record);
    });
  }

  list(filter: CaseListFilter): Promise<CaseListPage> {
    return this.read((state) => {
      const sorted = [...state.values()]
        .filter((stored): stored is Extract<StoredCase, { kind: "live" }> => stored.kind === "live")
        .filter(
          (stored) =>
            (filter.organizationId === undefined ||
              stored.organizationId === filter.organizationId ||
              (filter.includeUnowned === true && stored.organizationId === undefined)) &&
            (filter.subjectId === undefined || stored.subjectId === filter.subjectId) &&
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

  upsert(
    record: CaseRecord,
    organizationId?: string,
    subjectId?: string,
  ): Promise<{ readonly created: boolean }> {
    return this.mutate((draft) => {
      const existing = draft.get(record.id);
      // A tombstoned id is retired forever: re-upserting it can never resurrect the case.
      if (existing?.kind === "tombstone") {
        throw new ApiError("conflict");
      }
      const existingOrganization = liveOrganization(existing);
      if (
        organizationId !== undefined &&
        existingOrganization !== undefined &&
        existingOrganization !== organizationId
      ) {
        throw new ApiError("tenant_access_denied", ["tenant"]);
      }
      const merged = mergeCaseRecord(liveRecord(existing), copy(record));
      const receipt = liveReceipt(existing);
      // Subject binding is stamped in the same write that creates the case, and only then: a later upsert by
      // another caller (including a clinician) never rebinds it, and a legacy unbound case stays unbound.
      const boundSubjectId =
        existing === undefined ? subjectId : existing.kind === "live" ? existing.subjectId : undefined;
      draft.set(record.id, {
        kind: "live",
        record: merged,
        provenance: liveProvenance(existing),
        organizationId: organizationId ?? existingOrganization,
        ...(boundSubjectId === undefined ? {} : { subjectId: boundSubjectId }),
        ...(receipt === undefined ? {} : { receipt }),
      });
      return { created: existing === undefined };
    });
  }

  organizationFor(id: string): Promise<string | undefined> {
    // A tombstone still resolves its organisation so the deletion register can route by tenant;
    // every clinical read filters tombstones out before this matters (design §3.4.6).
    return this.read((state) => liveOrganization(state.get(id)));
  }

  subjectFor(id: string): Promise<string | undefined> {
    return this.read((state) => {
      const stored = state.get(id);
      return stored?.kind === "live" ? stored.subjectId : undefined;
    });
  }

  appendAudit(id: string, event: AuditEvent): Promise<void> {
    return this.mutate((draft) => {
      const existing = draft.get(id);
      const record = appendApprovalToRecord(liveRecord(existing), undefined, copy(event));
      const receipt = liveReceipt(existing);
      draft.set(id, {
        kind: "live",
        record,
        provenance: liveProvenance(existing),
        organizationId: liveOrganization(existing),
        ...(existing?.kind === "live" && existing.subjectId !== undefined
          ? { subjectId: existing.subjectId }
          : {}),
        ...(receipt === undefined ? {} : { receipt }),
      });
    });
  }

  approve(id: string, prescription: Prescription, event: AuditEvent, receipt?: SignedReceiptType): Promise<void> {
    return this.mutate((draft) => {
      if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription, this.receiptTrust)) {
        throw new ApiError("conflict", ["receipt"]);
      }
      const existing = draft.get(id);
      const record = appendApprovalToRecord(liveRecord(existing), copy(prescription), copy(event));
      const storedReceipt = receipt === undefined ? liveReceipt(existing) : copy(receipt);
      draft.set(id, {
        kind: "live",
        record,
        provenance: liveProvenance(existing),
        organizationId: liveOrganization(existing),
        ...(existing?.kind === "live" && existing.subjectId !== undefined
          ? { subjectId: existing.subjectId }
          : {}),
        ...(storedReceipt === undefined ? {} : { receipt: storedReceipt }),
      });
    });
  }

  receiptFor(id: string): Promise<SignedReceiptType | undefined> {
    return this.read((state) => {
      const receipt = liveReceipt(state.get(id));
      return receipt === undefined ? undefined : copy(receipt);
    });
  }

  appendProvenance(id: string, entry: Provenance): Promise<void> {
    return this.mutate((draft) => {
      const existing = draft.get(id);
      if (existing?.kind !== "live") {
        throw new ApiError("not_found");
      }
      draft.set(id, {
        kind: "live",
        record: existing.record,
        provenance: [...existing.provenance, { ...entry }],
        organizationId: existing.organizationId,
        ...(existing.subjectId === undefined ? {} : { subjectId: existing.subjectId }),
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

  tombstoneCase(id: string, input: TombstoneCaseInput): Promise<TombstoneCaseResult> {
    return this.mutate((draft) => {
      const existing = draft.get(id);
      if (existing === undefined) {
        throw new ApiError("not_found");
      }
      if (existing.kind === "tombstone") {
        // Idempotent: the stub (and its single case_deleted entry) is returned unchanged.
        return { stub: copy(existing.stub), alreadyTombstoned: true, shredded: { ...ZERO_SHREDDED } };
      }
      const { record } = existing;
      const shredded: TombstoneShreddedCounts = {
        facts: record.facts.length,
        answers: record.answers.length,
        ocrCandidates: record.ocrCandidates.length,
        prescriptions: record.prescriptions.length,
        consents: record.consents.length,
        auditEvents: record.auditEvents.length,
        provenanceEntries: existing.provenance.length,
        mediaBlobs: mediaBlobIds(record).size,
        receiptPresent: existing.receipt !== undefined,
      };
      const stub: CaseTombstoneStub = {
        caseId: id,
        ...(existing.organizationId === undefined ? {} : { organizationId: existing.organizationId }),
        deletedAtISO: input.deletedAtISO,
        ...(input.deletionId === undefined ? {} : { deletionId: input.deletionId }),
        audit: [
          {
            action: "case_deleted",
            atISO: input.deletedAtISO,
            ...(input.deletionId === undefined ? {} : { deletionId: input.deletionId }),
            ...(input.actorRef === undefined ? {} : { actorRef: input.actorRef }),
          },
        ],
      };
      // The whole live entry (record, provenance side rows, receipt) is dropped in one mutation,
      // so a JSON persist rewrites the file without any of the shredded content.
      draft.set(id, { kind: "tombstone", stub });
      return { stub: copy(stub), alreadyTombstoned: false, shredded };
    });
  }

  tombstoneFor(id: string): Promise<CaseTombstoneStub | undefined> {
    return this.read((state) => {
      const stored = state.get(id);
      return stored?.kind === "tombstone" ? copy(stored.stub) : undefined;
    });
  }

  organizationIds(): Promise<readonly string[]> {
    return this.read((state) => {
      const organizations = new Set<string>();
      for (const stored of state.values()) {
        const organizationId = liveOrganization(stored);
        if (organizationId !== undefined) organizations.add(organizationId);
      }
      return [...organizations].sort();
    });
  }

  provenanceFor(id: string): Promise<readonly Provenance[]> {
    return this.read((state) => {
      const stored = state.get(id);
      if (stored?.kind !== "live") {
        throw new ApiError("not_found");
      }
      return stored.provenance.map((entry) => ({ ...entry }));
    });
  }

  hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
    options: ConsentCheckOptions = {},
  ): Promise<boolean> {
    return this.read((state) =>
      [...state.values()].some(
        (stored) =>
          stored.kind === "live" &&
          (organizationId === undefined || stored.organizationId === organizationId) &&
          (options.caseId === undefined || stored.record.id === options.caseId) &&
          stored.record.consents.some(
            (consent) => consent.id === consentId && consentRecordMatches(consent, kind, options),
          ),
      ),
    );
  }

  hasCloudConsent(consentId: string, organizationId?: string, options: ConsentCheckOptions = {}): Promise<boolean> {
    return this.hasConsent(consentId, "cloud_processing", organizationId, options);
  }

  /**
   * Re-persists the current state through this store's own `persist` (a no-op
   * for memory, an atomic temp-file+rename rewrite for the JSON file), proving
   * writability without changing contents. Serialised like every other access.
   */
  async probeWritable(): Promise<boolean> {
    try {
      await this.serial(async () => {
        await this.persist(new Map(this.state));
      });
      return true;
    } catch {
      return false;
    }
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
    readonly record?: unknown;
    readonly provenance?: unknown;
    readonly organizationId?: unknown;
    readonly subjectId?: unknown;
    readonly receipt?: unknown;
    /** Tombstone stub replacing a shredded case; a tombstoned entry carries no record at all. */
    readonly tombstone?: unknown;
  }[];
}

const TOMBSTONE_STUB_KEYS: ReadonlySet<string> = new Set(["caseId", "organizationId", "deletedAtISO", "deletionId", "audit"]);
const TOMBSTONE_AUDIT_KEYS: ReadonlySet<string> = new Set(["action", "atISO", "deletionId", "actorRef"]);

/**
 * Validates a persisted stub strictly: known keys only, so no clinical free text can hide on one.
 * Shared by every durable store's tombstone side row (JSON entries, SQLite and Postgres alike).
 */
export function parseCaseTombstoneStub(value: unknown): CaseTombstoneStub | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const stub = value as Record<string, unknown>;
  if (Object.keys(stub).some((key) => !TOMBSTONE_STUB_KEYS.has(key))) return undefined;
  if (typeof stub.caseId !== "string" || typeof stub.deletedAtISO !== "string") return undefined;
  if (Number.isNaN(Date.parse(stub.deletedAtISO))) return undefined;
  if (stub.organizationId !== undefined && !OrganizationId.safeParse(stub.organizationId).success) return undefined;
  if (stub.deletionId !== undefined && typeof stub.deletionId !== "string") return undefined;
  if (!Array.isArray(stub.audit)) return undefined;
  const audit: CaseTombstoneAuditEntry[] = [];
  for (const entry of stub.audit as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
    const item = entry as Record<string, unknown>;
    if (Object.keys(item).some((key) => !TOMBSTONE_AUDIT_KEYS.has(key))) return undefined;
    if (item.action !== "case_deleted" || typeof item.atISO !== "string" || Number.isNaN(Date.parse(item.atISO))) {
      return undefined;
    }
    if (item.deletionId !== undefined && typeof item.deletionId !== "string") return undefined;
    if (item.actorRef !== undefined && typeof item.actorRef !== "string") return undefined;
    audit.push({
      action: "case_deleted",
      atISO: item.atISO,
      ...(item.deletionId === undefined ? {} : { deletionId: item.deletionId as string }),
      ...(item.actorRef === undefined ? {} : { actorRef: item.actorRef as string }),
    });
  }
  return {
    caseId: stub.caseId,
    ...(stub.organizationId === undefined ? {} : { organizationId: stub.organizationId as string }),
    deletedAtISO: stub.deletedAtISO,
    ...(stub.deletionId === undefined ? {} : { deletionId: stub.deletionId as string }),
    audit,
  };
}

function loadState(file: URL, receiptTrust: ApprovalReceiptTrustOptions = {}): CaseMap {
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
    if (entry.tombstone !== undefined) {
      // A tombstone entry replaces the case outright; any record/provenance beside it is refused.
      const stub = parseCaseTombstoneStub(entry.tombstone);
      if (
        stub === undefined ||
        entry.record !== undefined ||
        entry.provenance !== undefined ||
        entry.receipt !== undefined ||
        entry.subjectId !== undefined
      ) {
        throw unreadable();
      }
      state.set(stub.caseId, { kind: "tombstone", stub });
      continue;
    }
    const record = CaseRecord.safeParse(entry.record);
    if (
      !record.success ||
      !Array.isArray(entry.provenance) ||
      (entry.organizationId !== undefined && !OrganizationId.safeParse(entry.organizationId).success) ||
      (entry.subjectId !== undefined && (typeof entry.subjectId !== "string" || entry.subjectId.length === 0))
    ) {
      throw unreadable();
    }
    let receipt: SignedReceiptType | undefined;
    if (entry.receipt !== undefined) {
      const parsed = SignedReceipt.safeParse(entry.receipt);
      if (
        !parsed.success ||
        !record.data.prescriptions.some((item) =>
          approvalReceiptValidFor(parsed.data, record.data.id, item, receiptTrust),
        )
      ) {
        throw unreadable();
      }
      receipt = parsed.data;
    }
    state.set(record.data.id, {
      kind: "live",
      record: record.data,
      provenance: entry.provenance as Provenance[],
      organizationId: entry.organizationId as string | undefined,
      ...(typeof entry.subjectId === "string" ? { subjectId: entry.subjectId } : {}),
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

  constructor(file: URL, options: CaseStoreOptions = {}) {
    super(options);
    this.file = file;
    this.state = loadState(file, options.receiptTrust ?? {});
  }

  protected async persist(next: CaseMap): Promise<void> {
    const path = fileURLToPath(this.file);
    const body: StoredFile = {
      version: 1,
      cases: [...next.values()].map((stored) =>
        stored.kind === "tombstone"
          ? { tombstone: stored.stub }
          : {
              record: stored.record,
              provenance: stored.provenance,
              ...(stored.organizationId === undefined ? {} : { organizationId: stored.organizationId }),
              ...(stored.subjectId === undefined ? {} : { subjectId: stored.subjectId }),
              ...(stored.receipt === undefined ? {} : { receipt: stored.receipt }),
            },
      ),
    };
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  }
}
