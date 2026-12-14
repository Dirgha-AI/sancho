import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DELETION_BACKUP_DAYS,
  DELETION_POLICY_VERSION,
  DELETION_SLA_HOURS,
  DeletionRequest,
  canTransitionDeletionRequest,
  createUuidV4,
  deletionBackupExpiresAtISO,
  deletionDeadlineAtISO,
  legalHoldReleaseClock,
  type DeletionPreHoldState,
  type DeletionReasonCode,
  type DeletionRequestState,
  type LegalHoldReasonCode,
} from "@sancho/core";
import { ApiError, issuePaths } from "../errors.js";
import {
  SignedDeletionCertificate,
  deletionCertificateDigest,
  verifyDeletionCertificate,
  type SignedDeletionCertificate as SignedDeletionCertificateType,
} from "./deletion-certificate.js";

/**
 * Deletion-request register (E5-T4 PR0): records and state transitions only.
 * Nothing here purges a case, touches `CaseStore`, or serves a route — the
 * `DELETE /v1/cases/:id` route drives this register (create/verify/purge, X13)
 * from the route layer. Route wiring is
 * PR1, the purge worker PR2, and signed-certificate storage PR3: a
 * certificate supplied to `completePurge` is validated against the record
 * and stored beside it (memory/JSON), retrievable per tenant. PR4 adds the
 * compare-and-swap seam (`DeletionRequestCasStore` below) that a Postgres
 * register must implement atomically in SQL; memory/JSON implement it here
 * as the reference semantics (single-process serial queue + the same
 * transition guards). No Postgres SQL lives in this PR — the exact schema
 * and statements are specified in the PR4 report as PR5 input.
 */

export interface CreateDeletionRequestInput {
  readonly organizationId: string;
  readonly caseId: string;
  /** Pseudonymised subject reference (`digest:sha256:…`); raw identifiers are refused. */
  readonly subjectRef: string;
  readonly reasonCode: DeletionReasonCode;
  readonly requestedAtISO?: string;
  readonly slaHours?: number;
  readonly backupDays?: number;
  readonly policyVersion?: string;
}

export interface TransitionDeletionRequestInput {
  /** Defaults to the store clock (`now` option), so tests can inject a fake clock. */
  readonly atISO?: string;
}

export interface VerifyDeletionRequestInput extends TransitionDeletionRequestInput {
  /** Pseudonymised verifier reference (`digest:sha256:…`); raw identifiers are refused. */
  readonly verifiedByRef: string;
}

export interface RejectDeletionRequestInput extends TransitionDeletionRequestInput {
  readonly reasonCode?: DeletionReasonCode;
}

export interface CompletePurgeInput extends TransitionDeletionRequestInput {
  /** Certificate digest; when a certificate is supplied and this is omitted it is derived from it. */
  readonly certificateDigest?: string;
  readonly manifestDigest?: string;
  /**
   * Signed deletion certificate issued for this purge (PR3). Validated against the
   * record (request id, org, purged-at, case digest, manifest digest, signature)
   * and stored in the register; a mismatched or tampered certificate is refused
   * and the transition does not happen.
   */
  readonly certificate?: SignedDeletionCertificateType;
}

export interface PlaceLegalHoldInput extends TransitionDeletionRequestInput {
  readonly reasonCode: LegalHoldReasonCode;
  readonly legalHoldId?: string;
}

/** Minimal register interface. Every read/write is tenant-scoped; cross-tenant acts as absent. */
export interface DeletionRequestStore {
  /** Idempotent per `(organizationId, caseId)`: a duplicate returns the first record unchanged. */
  create(input: CreateDeletionRequestInput): Promise<DeletionRequest>;
  get(organizationId: string, deletionId: string): Promise<DeletionRequest | undefined>;
  getForCase(organizationId: string, caseId: string): Promise<DeletionRequest | undefined>;
  /** The signed certificate stored for a purged entry, or undefined. Cross-tenant acts as absent. */
  getCertificate(
    organizationId: string,
    deletionId: string,
  ): Promise<SignedDeletionCertificateType | undefined>;
  /** Every certificate stored for one tenant, oldest purge first. Restore replay input. */
  listCertificates(organizationId: string): Promise<readonly SignedDeletionCertificateType[]>;
  listForTenant(
    organizationId: string,
    state?: DeletionRequestState,
  ): Promise<readonly DeletionRequest[]>;
  verify(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput,
  ): Promise<DeletionRequest>;
  reject(
    organizationId: string,
    deletionId: string,
    input?: RejectDeletionRequestInput,
  ): Promise<DeletionRequest>;
  beginPurging(
    organizationId: string,
    deletionId: string,
    input?: TransitionDeletionRequestInput,
  ): Promise<DeletionRequest>;
  completePurge(
    organizationId: string,
    deletionId: string,
    input?: CompletePurgeInput,
  ): Promise<DeletionRequest>;
  placeLegalHold(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput,
  ): Promise<DeletionRequest>;
  releaseLegalHold(
    organizationId: string,
    deletionId: string,
    input?: TransitionDeletionRequestInput,
  ): Promise<DeletionRequest>;
}

/**
 * Outcome of a compare-and-swap transition (PR4 PG seam). A state conflict is
 * a value, not an exception: the worker that loses a race re-reads and moves
 * on, exactly like the purge worker's conflict handling. Validation failures
 * (bad timestamp, certificate mismatch, raw identifiers) still throw
 * `ApiError("invalid_request")` — they are caller bugs, not races.
 * Cross-tenant and unknown ids are indistinguishable: `not_found` carries no
 * `currentState`.
 */
export type CasTransitionOutcome =
  | { readonly applied: true; readonly record: DeletionRequest }
  | {
      readonly applied: false;
      readonly reason: "conflict" | "not_found";
      readonly currentState?: DeletionRequestState;
    };

export interface CasExpectation {
  /** The transition applies only while the record is in one of these states. */
  readonly expectedStates: readonly DeletionRequestState[];
}

/**
 * Compare-and-swap additions a Postgres register must provide (PR4 seam,
 * PR5 implementation). The contract mirrors `DeletionRequestStore` method
 * for method, with two differences: every transition names its expected
 * source state(s) (the SQL `… WHERE id=$1 AND organization_id=$2 AND
 * state=$expected` guard), and conflicts resolve as `CasTransitionOutcome`
 * values instead of thrown `conflict` errors. `createIdempotent` reports
 * whether it inserted, and `claimDueForPurge` is the worker's due-row query
 * (in Postgres: `SELECT … WHERE state IN (…) ORDER BY requested_at, id
 * FOR UPDATE SKIP LOCKED` inside the claiming transaction — the memory/JSON
 * reference returns copies and changes no state; `beginPurgingCas` is the
 * transition that moves a claimed row).
 */
export interface DeletionRequestCasStore {
  /** Insert, or return the existing `(organizationId, caseId)` record with `created: false`. */
  createIdempotent(
    input: CreateDeletionRequestInput,
  ): Promise<{ readonly record: DeletionRequest; readonly created: boolean }>;
  verifyCas(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput & CasExpectation,
  ): Promise<CasTransitionOutcome>;
  rejectCas(
    organizationId: string,
    deletionId: string,
    input?: RejectDeletionRequestInput & CasExpectation,
  ): Promise<CasTransitionOutcome>;
  beginPurgingCas(
    organizationId: string,
    deletionId: string,
    input?: TransitionDeletionRequestInput & CasExpectation,
  ): Promise<CasTransitionOutcome>;
  /** Certificate (when supplied) is validated and stored atomically with the transition, as in `completePurge`. */
  completePurgeCas(
    organizationId: string,
    deletionId: string,
    input?: CompletePurgeInput & CasExpectation,
  ): Promise<CasTransitionOutcome>;
  placeLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput & CasExpectation,
  ): Promise<CasTransitionOutcome>;
  releaseLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input?: TransitionDeletionRequestInput &
      CasExpectation & { readonly expectedPreHoldState?: DeletionPreHoldState },
  ): Promise<CasTransitionOutcome>;
  /** Due purge rows across the given tenants, oldest request first, capped at `limit` (default 100). */
  claimDueForPurge(
    organizationIds: readonly string[],
    input?: {
      readonly limit?: number;
      /** States considered due; defaults to `["verified", "purging"]` (the worker's set). */
      readonly states?: readonly DeletionRequestState[];
    },
  ): Promise<readonly DeletionRequest[]>;
}

/**
 * Turns a raw subject identifier into the only form the register accepts, at the
 * boundary, so the raw value is never stored. Domain-separated so a subject
 * digest cannot be confused with a case digest.
 */
export function pseudonymisedSubjectRef(rawSubjectId: string): string {
  if (rawSubjectId.trim().length === 0) {
    throw new ApiError("invalid_request", ["subjectRef"]);
  }
  const digest = createHash("sha256").update(`sancho-deletion-subject-v1\n${rawSubjectId.trim()}`).digest("hex");
  return `digest:sha256:${digest}`;
}

/** Digest-only stand-in for a case id in certificates; records never expose the raw id there. */
export function deletionCaseIdDigest(organizationId: string, caseId: string): string {
  return createHash("sha256").update(`sancho-deletion-case-v1\n${organizationId}\n${caseId}`).digest("hex");
}

type DeletionMap = Map<string, DeletionRequest>;
/** Certificates keyed by deletion request id — at most one per request (single purged transition). */
type CertificateMap = Map<string, SignedDeletionCertificateType>;

function copy<T>(value: T): T {
  return structuredClone(value);
}

function parseRecord(value: unknown): DeletionRequest {
  const parsed = DeletionRequest.safeParse(value);
  if (!parsed.success) {
    throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
  }
  return parsed.data;
}

function instantMs(value: string, field: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new ApiError("invalid_request", [field]);
  }
  return ms;
}

function latestTimestampMs(record: DeletionRequest): number {
  const stamps = [
    record.requestedAtISO,
    record.verifiedAtISO,
    record.purgingStartedAtISO,
    record.purgedAtISO,
    record.rejectedAtISO,
    record.legalHoldPlacedAtISO,
    record.legalHoldReleasedAtISO,
  ].filter((stamp): stamp is string => stamp !== undefined);
  return Math.max(...stamps.map((stamp) => Date.parse(stamp)));
}

function assertTransition(record: DeletionRequest, to: DeletionRequestState): void {
  if (!canTransitionDeletionRequest(record.state, to)) {
    throw new ApiError("conflict", ["state"]);
  }
}

abstract class BaseDeletionRequestStore implements DeletionRequestStore, DeletionRequestCasStore {
  protected state: DeletionMap = new Map();
  protected certificates: CertificateMap = new Map();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;

  constructor(options: { readonly now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  /** Saves the whole state. Called before the new state replaces the old one, so a failed save changes nothing. */
  protected abstract persist(next: DeletionMap, certificates: CertificateMap): Promise<void>;

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private read<T>(select: (state: DeletionMap, certificates: CertificateMap) => T): Promise<T> {
    return this.serial(async () => select(this.state, this.certificates));
  }

  /** Runs `change` on copies of both maps. Only a successful change is saved and becomes the new state. */
  private mutate<T>(change: (draft: DeletionMap, certificates: CertificateMap) => T): Promise<T> {
    return this.serial(async () => {
      const draft: DeletionMap = new Map(this.state);
      const certificateDraft: CertificateMap = new Map(this.certificates);
      const result = change(draft, certificateDraft);
      await this.persist(draft, certificateDraft);
      this.state = draft;
      this.certificates = certificateDraft;
      return result;
    });
  }

  private at(input: TransitionDeletionRequestInput | undefined): string {
    return input?.atISO ?? this.now().toISOString();
  }

  private assertNotBefore(record: DeletionRequest, atISO: string, field = "atISO"): void {
    if (instantMs(atISO, field) < latestTimestampMs(record)) {
      throw new ApiError("invalid_request", [field]);
    }
  }

  private forTenant(
    state: DeletionMap,
    organizationId: string,
    deletionId: string,
  ): DeletionRequest {
    const record = state.get(deletionId);
    // Cross-tenant and unknown are indistinguishable, mirroring the case routes' 404 behaviour.
    if (record === undefined || record.organizationId !== organizationId) {
      throw new ApiError("not_found");
    }
    return record;
  }

  private mutateExisting(
    organizationId: string,
    deletionId: string,
    change: (record: DeletionRequest) => DeletionRequest,
  ): Promise<DeletionRequest> {
    return this.mutate((draft) => {
      const next = parseRecord(change(copy(this.forTenant(draft, organizationId, deletionId))));
      draft.set(deletionId, next);
      return copy(next);
    });
  }

  async create(input: CreateDeletionRequestInput): Promise<DeletionRequest> {
    return (await this.createWithOutcome(input)).record;
  }

  createIdempotent(
    input: CreateDeletionRequestInput,
  ): Promise<{ readonly record: DeletionRequest; readonly created: boolean }> {
    // Reference semantics for the PR5 Postgres insert (`ON CONFLICT … DO
    // NOTHING` + returning the winner). The serial queue makes the check
    // and insert one mutation, so `created` is exact in this process.
    return this.createWithOutcome(input);
  }

  /** `create` plus its insertion outcome, in a single serialized mutation. */
  private async createWithOutcome(
    input: CreateDeletionRequestInput,
  ): Promise<{ readonly record: DeletionRequest; readonly created: boolean }> {
    const requestedAtISO = input.requestedAtISO ?? this.now().toISOString();
    const slaHours = input.slaHours ?? DELETION_SLA_HOURS;
    const backupDays = input.backupDays ?? DELETION_BACKUP_DAYS;
    if (!Number.isInteger(slaHours) || slaHours <= 0) {
      throw new ApiError("invalid_request", ["slaHours"]);
    }
    if (!Number.isInteger(backupDays) || backupDays <= 0) {
      throw new ApiError("invalid_request", ["backupDays"]);
    }
    instantMs(requestedAtISO, "requestedAtISO");
    // Validate before the idempotency lookup, so a malformed duplicate is still refused.
    const candidate = parseRecord({
      id: createUuidV4(),
      organizationId: input.organizationId,
      caseId: input.caseId,
      subjectRef: input.subjectRef,
      state: "requested",
      requestedAtISO,
      reasonCode: input.reasonCode,
      deadlineAtISO: deletionDeadlineAtISO(requestedAtISO, slaHours),
      backupExpiresAtISO: deletionBackupExpiresAtISO(requestedAtISO, backupDays),
      legalHold: false,
      accumulatedHoldMs: 0,
      policyVersion: input.policyVersion ?? DELETION_POLICY_VERSION,
    });
    return this.mutate((draft) => {
      const existing = [...draft.values()].find(
        (record) => record.organizationId === candidate.organizationId && record.caseId === candidate.caseId,
      );
      if (existing !== undefined) {
        return { record: copy(existing), created: false };
      }
      draft.set(candidate.id, candidate);
      return { record: copy(candidate), created: true };
    });
  }

  get(organizationId: string, deletionId: string): Promise<DeletionRequest | undefined> {
    return this.read((state) => {
      const record = state.get(deletionId);
      return record === undefined || record.organizationId !== organizationId ? undefined : copy(record);
    });
  }

  getForCase(organizationId: string, caseId: string): Promise<DeletionRequest | undefined> {
    return this.read((state) => {
      const record = [...state.values()].find(
        (item) => item.organizationId === organizationId && item.caseId === caseId,
      );
      return record === undefined ? undefined : copy(record);
    });
  }

  getCertificate(
    organizationId: string,
    deletionId: string,
  ): Promise<SignedDeletionCertificateType | undefined> {
    return this.read((state, certificates) => {
      const record = state.get(deletionId);
      const certificate = certificates.get(deletionId);
      // Cross-tenant and unknown are indistinguishable, exactly like the register reads.
      if (record === undefined || record.organizationId !== organizationId || certificate === undefined) {
        return undefined;
      }
      return copy(certificate);
    });
  }

  listCertificates(organizationId: string): Promise<readonly SignedDeletionCertificateType[]> {
    return this.read((_state, certificates) =>
      [...certificates.values()]
        .filter((certificate) => certificate.orgId === organizationId)
        .sort((a, b) => a.purgedAt.localeCompare(b.purgedAt) || a.requestId.localeCompare(b.requestId))
        .map((certificate) => copy(certificate)),
    );
  }

  listForTenant(
    organizationId: string,
    stateFilter?: DeletionRequestState,
  ): Promise<readonly DeletionRequest[]> {
    return this.read((state) =>
      [...state.values()]
        .filter(
          (record) =>
            record.organizationId === organizationId && (stateFilter === undefined || record.state === stateFilter),
        )
        .sort((a, b) => a.requestedAtISO.localeCompare(b.requestedAtISO) || a.id.localeCompare(b.id))
        .map((record) => copy(record)),
    );
  }

  verify(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput,
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutateExisting(organizationId, deletionId, (record) => {
      assertTransition(record, "verified");
      this.assertNotBefore(record, atISO);
      return { ...record, state: "verified", verifiedAtISO: atISO, verifiedByRef: input.verifiedByRef };
    });
  }

  reject(
    organizationId: string,
    deletionId: string,
    input: RejectDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutateExisting(organizationId, deletionId, (record) => {
      assertTransition(record, "rejected");
      this.assertNotBefore(record, atISO);
      return {
        ...record,
        state: "rejected",
        rejectedAtISO: atISO,
        ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode }),
      };
    });
  }

  beginPurging(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutateExisting(organizationId, deletionId, (record) => {
      assertTransition(record, "purging");
      this.assertNotBefore(record, atISO);
      return { ...record, state: "purging", purgingStartedAtISO: atISO };
    });
  }

  completePurge(
    organizationId: string,
    deletionId: string,
    input: CompletePurgeInput = {},
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutate((draft, certificateDraft) => {
      const record = this.forTenant(draft, organizationId, deletionId);
      assertTransition(record, "purged");
      this.assertNotBefore(record, atISO);

      let certificateDigest = input.certificateDigest;
      let manifestDigest = input.manifestDigest;
      if (input.certificate !== undefined) {
        const parsed = SignedDeletionCertificate.safeParse(input.certificate);
        if (!parsed.success || !verifyDeletionCertificate(parsed.data)) {
          throw new ApiError("invalid_request", ["certificate"]);
        }
        const certificate = parsed.data;
        const derivedCertificateDigest = deletionCertificateDigest(certificate);
        if (
          certificate.requestId !== record.id ||
          certificate.orgId !== record.organizationId ||
          certificate.purgedAt !== atISO ||
          certificate.caseRefHash !== deletionCaseIdDigest(record.organizationId, record.caseId) ||
          (manifestDigest !== undefined && manifestDigest !== certificate.tombstoneDigest) ||
          (certificateDigest !== undefined && certificateDigest !== derivedCertificateDigest)
        ) {
          throw new ApiError("invalid_request", ["certificate"]);
        }
        manifestDigest = certificate.tombstoneDigest;
        certificateDigest = derivedCertificateDigest;
        certificateDraft.set(record.id, copy(certificate));
      }

      const next = parseRecord({
        ...record,
        state: "purged",
        purgedAtISO: atISO,
        caseIdDigest: record.caseIdDigest ?? deletionCaseIdDigest(record.organizationId, record.caseId),
        ...(certificateDigest === undefined ? {} : { certificateDigest }),
        ...(manifestDigest === undefined ? {} : { manifestDigest }),
      });
      draft.set(deletionId, next);
      return copy(next);
    });
  }

  placeLegalHold(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput,
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutateExisting(organizationId, deletionId, (record) => {
      assertTransition(record, "legal_hold_paused");
      this.assertNotBefore(record, atISO);
      const next: DeletionRequest = {
        ...record,
        state: "legal_hold_paused",
        legalHold: true,
        legalHoldReasonCode: input.reasonCode,
        legalHoldPlacedAtISO: atISO,
        preHoldState: record.state as DeletionPreHoldState,
        ...(input.legalHoldId === undefined ? {} : { legalHoldId: input.legalHoldId }),
      };
      delete next.legalHoldReleasedAtISO;
      return next;
    });
  }

  releaseLegalHold(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    const atISO = this.at(input);
    return this.mutateExisting(organizationId, deletionId, (record) => {
      const resumeState = record.preHoldState;
      if (record.state !== "legal_hold_paused" || resumeState === undefined) {
        throw new ApiError("conflict", ["state"]);
      }
      assertTransition(record, resumeState);
      this.assertNotBefore(record, atISO);
      const next: DeletionRequest = {
        ...record,
        state: resumeState,
        legalHold: false,
        legalHoldReleasedAtISO: atISO,
        ...legalHoldReleaseClock(record, atISO),
      };
      delete next.preHoldState;
      return next;
    });
  }

  /**
   * CAS driver over the existing transition methods. The pre-read pins the
   * expected state(s); the underlying mutator re-checks the legal transition
   * inside the serialized mutation, so a lost race surfaces as a thrown
   * `conflict` there and is mapped back to `applied: false` with the fresh
   * state. Validation errors (`invalid_request`: timestamps, certificates)
   * propagate unchanged.
   */
  private async casTransition(
    organizationId: string,
    deletionId: string,
    expectedStates: readonly DeletionRequestState[],
    act: () => Promise<DeletionRequest>,
    expectedPreHoldState?: DeletionPreHoldState,
  ): Promise<CasTransitionOutcome> {
    const current = await this.get(organizationId, deletionId);
    if (current === undefined) {
      return { applied: false, reason: "not_found" };
    }
    if (
      !expectedStates.includes(current.state) ||
      (expectedPreHoldState !== undefined && current.preHoldState !== expectedPreHoldState)
    ) {
      return { applied: false, reason: "conflict", currentState: current.state };
    }
    try {
      const record = await act();
      return { applied: true, record };
    } catch (error) {
      if (error instanceof ApiError && error.code === "conflict") {
        const fresh = await this.get(organizationId, deletionId);
        return fresh === undefined
          ? { applied: false, reason: "not_found" }
          : { applied: false, reason: "conflict", currentState: fresh.state };
      }
      throw error;
    }
  }

  verifyCas(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput & CasExpectation,
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, ...rest } = input;
    return this.casTransition(organizationId, deletionId, expectedStates, () =>
      this.verify(organizationId, deletionId, rest),
    );
  }

  rejectCas(
    organizationId: string,
    deletionId: string,
    input: RejectDeletionRequestInput & CasExpectation = { expectedStates: ["requested"] },
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, ...rest } = input;
    return this.casTransition(organizationId, deletionId, expectedStates, () =>
      this.reject(organizationId, deletionId, rest),
    );
  }

  beginPurgingCas(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput & CasExpectation = { expectedStates: ["verified"] },
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, ...rest } = input;
    return this.casTransition(organizationId, deletionId, expectedStates, () =>
      this.beginPurging(organizationId, deletionId, rest),
    );
  }

  completePurgeCas(
    organizationId: string,
    deletionId: string,
    input: CompletePurgeInput & CasExpectation = { expectedStates: ["purging"] },
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, ...rest } = input;
    return this.casTransition(organizationId, deletionId, expectedStates, () =>
      this.completePurge(organizationId, deletionId, rest),
    );
  }

  placeLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput & CasExpectation,
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, ...rest } = input;
    return this.casTransition(organizationId, deletionId, expectedStates, () =>
      this.placeLegalHold(organizationId, deletionId, rest),
    );
  }

  releaseLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput &
      CasExpectation & { readonly expectedPreHoldState?: DeletionPreHoldState } = {
      expectedStates: ["legal_hold_paused"],
    },
  ): Promise<CasTransitionOutcome> {
    const { expectedStates, expectedPreHoldState, ...rest } = input;
    return this.casTransition(
      organizationId,
      deletionId,
      expectedStates,
      () => this.releaseLegalHold(organizationId, deletionId, rest),
      expectedPreHoldState,
    );
  }

  async claimDueForPurge(
    organizationIds: readonly string[],
    input: {
      readonly limit?: number;
      readonly states?: readonly DeletionRequestState[];
    } = {},
  ): Promise<readonly DeletionRequest[]> {
    const limit = input.limit ?? 100;
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new ApiError("invalid_request", ["limit"]);
    }
    const states = input.states ?? (["verified", "purging"] as const);
    const due: DeletionRequest[] = [];
    for (const organizationId of organizationIds) {
      for (const record of await this.listForTenant(organizationId)) {
        if (states.includes(record.state)) {
          due.push(record);
        }
      }
    }
    due.sort((a, b) => a.requestedAtISO.localeCompare(b.requestedAtISO) || a.id.localeCompare(b.id));
    return due.slice(0, limit);
  }
}

/** Keeps deletion requests in memory. Used by tests and hosted demos. Nothing survives a restart. */
export class MemoryDeletionRequestStore extends BaseDeletionRequestStore {
  protected async persist(): Promise<void> {
    // Nothing to save.
  }
}

interface StoredFile {
  readonly version: 1;
  readonly requests: readonly unknown[];
  /** PR3: signed certificates beside their requests. Absent in PR0–PR2 files (loads as empty). */
  readonly certificates?: readonly unknown[];
}

function loadState(file: URL): { readonly state: DeletionMap; readonly certificates: CertificateMap } {
  const state: DeletionMap = new Map();
  const certificates: CertificateMap = new Map();
  const path = fileURLToPath(file);
  if (!existsSync(path)) {
    return { state, certificates };
  }
  // The message names the problem only. It never includes file contents.
  const unreadable = (): Error => new Error("deletion request store file is unreadable");
  let parsed: StoredFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as StoredFile;
  } catch {
    throw unreadable();
  }
  if (
    parsed.version !== 1 ||
    !Array.isArray(parsed.requests) ||
    (parsed.certificates !== undefined && !Array.isArray(parsed.certificates))
  ) {
    throw unreadable();
  }
  const cases = new Set<string>();
  for (const entry of parsed.requests) {
    const record = DeletionRequest.safeParse(entry);
    const caseKey = record.success ? `${record.data.organizationId}\n${record.data.caseId}` : "";
    if (!record.success || state.has(record.data.id) || cases.has(caseKey)) {
      throw unreadable();
    }
    cases.add(caseKey);
    state.set(record.data.id, record.data);
  }
  for (const entry of parsed.certificates ?? []) {
    const certificate = SignedDeletionCertificate.safeParse(entry);
    if (!certificate.success || !verifyDeletionCertificate(certificate.data)) {
      throw unreadable();
    }
    const value = certificate.data;
    const record = state.get(value.requestId);
    if (
      record === undefined ||
      record.state !== "purged" ||
      certificates.has(value.requestId) ||
      value.orgId !== record.organizationId ||
      value.purgedAt !== record.purgedAtISO ||
      value.caseRefHash !== deletionCaseIdDigest(record.organizationId, record.caseId) ||
      value.caseRefHash !== record.caseIdDigest ||
      (record.manifestDigest !== undefined && value.tombstoneDigest !== record.manifestDigest) ||
      (record.certificateDigest !== undefined &&
        value.requestId !== undefined &&
        record.certificateDigest !== deletionCertificateDigest(value))
    ) {
      throw unreadable();
    }
    certificates.set(value.requestId, value);
  }
  return { state, certificates };
}

/**
 * Keeps the register in one JSON file, beside (never inside) the case store.
 * Each save writes a temporary file and then renames it over the old one.
 */
export class JsonFileDeletionRequestStore extends BaseDeletionRequestStore {
  private readonly file: URL;

  constructor(file: URL, options: { readonly now?: () => Date } = {}) {
    super(options);
    this.file = file;
    const loaded = loadState(file);
    this.state = loaded.state;
    this.certificates = loaded.certificates;
  }

  protected async persist(next: DeletionMap, certificates: CertificateMap): Promise<void> {
    const path = fileURLToPath(this.file);
    const body: StoredFile = {
      version: 1,
      requests: [...next.values()],
      certificates: [...certificates.values()],
    };
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  }
}
