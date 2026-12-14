import {
  DELETION_BACKUP_DAYS,
  DELETION_POLICY_VERSION,
  DELETION_REQUEST_TRANSITIONS,
  DELETION_SLA_HOURS,
  DeletionRequest,
  canTransitionDeletionRequest,
  createUuidV4,
  deletionBackupExpiresAtISO,
  deletionDeadlineAtISO,
  legalHoldReleaseClock,
  type DeletionPreHoldState,
  type DeletionRequestState,
} from "@sancho/core";
import { ApiError, issuePaths } from "../errors.js";
import {
  SignedDeletionCertificate,
  deletionCertificateDigest,
  verifyDeletionCertificate,
  type SignedDeletionCertificate as SignedDeletionCertificateType,
} from "./deletion-certificate.js";
import {
  deletionCaseIdDigest,
  type CasTransitionOutcome,
  type CompletePurgeInput,
  type CreateDeletionRequestInput,
  type DeletionRequestCasStore,
  type DeletionRequestStore,
  type PlaceLegalHoldInput,
  type RejectDeletionRequestInput,
  type TransitionDeletionRequestInput,
  type VerifyDeletionRequestInput,
} from "./deletion-store.js";

/**
 * Postgres deletion-request register (E5-T4 PR5): the PR4 CAS seam implemented
 * against Postgres. Statements, schema and the tenant-GUC regime are exactly
 * the PR4 report's PR5 spec: FORCE row-level security keyed on the
 * transaction-local `app.tenant_id` GUC (`SELECT set_config('app.tenant_id',
 * $1, true)` inside `BEGIN … COMMIT`), single-statement CAS `UPDATE … WHERE
 * state = ANY($n::text[])` guards, and a `FOR UPDATE SKIP LOCKED` per-tenant
 * claim. The case store now shares this exact GUC regime (X14: unified from
 * its older `app.current_tenant_id` / policy-less regime, with FORCE RLS
 * policies shipped in `postgres-schema.sql`) — per the E2-T5 plan §2.2 the
 * GUC rename, FORCE and policies deploy atomically with this code, and
 * the operator applies `deploy/db/deletion-requests.sql` (mirrored verbatim
 * in `DELETION_REQUESTS_POSTGRES_SCHEMA` below) as one unit.
 *
 * No driver is imported: the pool seam is structural (`connect()` →
 * client `query(text, params)` + `release()`, plus `pool.query` for DDL),
 * matching the sovereignwork `PostgresPool`/`withTenant` pattern. The
 * constructor runs no DDL and opens no connection.
 *
 * Contract parity with the memory/JSON reference is preserved by a pre-read
 * inside the tenant transaction (the same shape as the reference CAS driver):
 * tenant-scoped existence, expected-state and legal-transition checks, the
 * not-before-timestamp rule, certificate binding validation, and a Zod parse
 * of the would-be next record all run before the guarded UPDATE, so
 * validation failures still throw `invalid_request` and conflicts still
 * resolve as `applied:false` values. The UPDATE remains the atomic
 * cross-process guard: a race lost between pre-read and UPDATE is detected
 * by `rowCount = 0` and mapped back through a follow-up state read. For
 * `completePurgeCas` with a certificate the order is pinned as
 * INSERT-certificate-then-UPDATE inside one transaction; a lost race throws
 * an internal sentinel so `withTenant` rolls the certificate insert back
 * before the conflict outcome is read in a fresh transaction.
 */

export interface DeletionPostgresQueryResult<R = Record<string, unknown>> {
  readonly rows: readonly R[];
  readonly rowCount: number;
}

export interface DeletionPostgresClient {
  query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<DeletionPostgresQueryResult<R>>;
  release(): void;
}

export interface DeletionPostgresPool {
  connect(): Promise<DeletionPostgresClient>;
  query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<DeletionPostgresQueryResult<R>>;
}

/**
 * Idempotent deletion-register DDL (PR5 spec). Mirrored verbatim in
 * `deploy/db/deletion-requests.sql`; a parity test pins the two copies.
 * `CREATE TABLE IF NOT EXISTS` only guards fresh installs like the existing
 * `postgres-schema.sql` convention — altering a pre-existing table shape is
 * operator migration work, not something this DDL silently rewrites.
 */
export const DELETION_REQUESTS_POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS deletion_requests (
  id                  UUID PRIMARY KEY,
  organization_id     TEXT NOT NULL CHECK (organization_id ~ '^[a-z0-9][a-z0-9_-]{2,127}$'),
  case_id             UUID NOT NULL,
  subject_ref         TEXT NOT NULL CHECK (subject_ref ~ '^digest:sha256:[0-9a-f]{64}$'),
  state               TEXT NOT NULL CHECK (state IN
                        ('requested','verified','purging','purged','legal_hold_paused','rejected')),
  requested_at        TIMESTAMPTZ NOT NULL,
  verified_at         TIMESTAMPTZ,
  verified_by_ref     TEXT CHECK (verified_by_ref IS NULL OR verified_by_ref ~ '^digest:sha256:[0-9a-f]{64}$'),
  reason_code         TEXT NOT NULL CHECK (reason_code IN
                        ('subject_request','consent_withdrawn','wrong_patient_record',
                         'duplicate_record','org_admin_on_behalf','retention_policy')),
  deadline_at         TIMESTAMPTZ NOT NULL,
  backup_expires_at   TIMESTAMPTZ NOT NULL,
  purging_started_at  TIMESTAMPTZ,
  purged_at           TIMESTAMPTZ,
  rejected_at         TIMESTAMPTZ,
  legal_hold          BOOLEAN NOT NULL DEFAULT FALSE,
  legal_hold_id       UUID,
  legal_hold_reason   TEXT CHECK (legal_hold_reason IS NULL OR legal_hold_reason IN
                        ('litigation','regulatory_request','safety_review','other')),
  legal_hold_placed_at   TIMESTAMPTZ,
  legal_hold_released_at TIMESTAMPTZ,
  pre_hold_state      TEXT CHECK (pre_hold_state IS NULL OR pre_hold_state IN
                        ('requested','verified','purging')),
  accumulated_hold_ms BIGINT NOT NULL DEFAULT 0 CHECK (accumulated_hold_ms >= 0),
  certificate_digest  TEXT CHECK (certificate_digest IS NULL OR certificate_digest ~ '^[0-9a-f]{64}$'),
  case_id_digest      TEXT CHECK (case_id_digest IS NULL OR case_id_digest ~ '^[0-9a-f]{64}$'),
  manifest_digest     TEXT CHECK (manifest_digest IS NULL OR manifest_digest ~ '^[0-9a-f]{64}$'),
  policy_version      TEXT NOT NULL,
  CHECK (state <> 'legal_hold_paused' OR (legal_hold AND legal_hold_placed_at IS NOT NULL AND pre_hold_state IS NOT NULL)),
  CHECK (state = 'purged' OR purged_at IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS deletion_requests_org_case_uidx
  ON deletion_requests (organization_id, case_id);
CREATE INDEX IF NOT EXISTS deletion_requests_due_idx
  ON deletion_requests (state, requested_at, id);
CREATE INDEX IF NOT EXISTS deletion_requests_org_state_idx
  ON deletion_requests (organization_id, state, requested_at, id);

CREATE TABLE IF NOT EXISTS deletion_certificates (
  request_id       UUID PRIMARY KEY,
  organization_id  TEXT NOT NULL,
  case_ref_hash    TEXT NOT NULL CHECK (case_ref_hash ~ '^[0-9a-f]{64}$'),
  purged_at        TIMESTAMPTZ NOT NULL,
  tombstone_digest TEXT NOT NULL CHECK (tombstone_digest ~ '^[0-9a-f]{64}$'),
  certificate_json JSONB NOT NULL,
  certificate_digest TEXT NOT NULL CHECK (certificate_digest ~ '^[0-9a-f]{64}$')
);
CREATE INDEX IF NOT EXISTS deletion_certificates_org_idx
  ON deletion_certificates (organization_id, purged_at, request_id);

CREATE OR REPLACE FUNCTION sancho_reject_append_only_update()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'append-only records cannot be updated';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS deletion_certificates_append_only ON deletion_certificates;
CREATE TRIGGER deletion_certificates_append_only
  BEFORE UPDATE OR DELETE ON deletion_certificates
  FOR EACH ROW EXECUTE FUNCTION sancho_reject_append_only_update();

DROP TRIGGER IF EXISTS deletion_requests_cert_append_only ON deletion_requests;
CREATE TRIGGER deletion_requests_cert_append_only
  BEFORE DELETE ON deletion_requests
  FOR EACH ROW EXECUTE FUNCTION sancho_reject_append_only_update();

ALTER TABLE deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE deletion_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_certificates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deletion_requests_tenant_isolation ON deletion_requests;
CREATE POLICY deletion_requests_tenant_isolation ON deletion_requests
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));
DROP POLICY IF EXISTS deletion_certificates_tenant_isolation ON deletion_certificates;
CREATE POLICY deletion_certificates_tenant_isolation ON deletion_certificates
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));
`.trim();

/** Applies the embedded PR5 DDL through a pool (operator/first-boot use; PR6 live tests). */
export async function applyDeletionRequestsPostgresSchema(pool: DeletionPostgresPool): Promise<void> {
  await pool.query(DELETION_REQUESTS_POSTGRES_SCHEMA);
}

type Row = Record<string, unknown>;

/** Fixed messages only — a corrupt row's values are never echoed into an error. */
function invalidRow(): Error {
  return new Error("deletion request row is invalid");
}

function invalidCertificateStore(): Error {
  return new Error("deletion certificate store is invalid");
}

/** Internal sentinel: rolls the tenant transaction back, then the caller re-reads the outcome. */
class RollbackCasConflict extends Error {}

function timestampISO(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw invalidRow();
    return value.toISOString();
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) throw invalidRow();
    return new Date(ms).toISOString();
  }
  throw invalidRow();
}

function countNumber(value: unknown): number {
  const number = typeof value === "bigint" ? Number(value) : typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 0) {
    throw invalidRow();
  }
  return number;
}

function requiredString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw invalidRow();
  return value;
}

function optionalString(row: Row, key: string): string | undefined {
  const value = row[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") throw invalidRow();
  return value;
}

/** Row → record through the same Zod parse the JSON loader uses, so a corrupt row fails closed. */
function rowToRecord(row: Row): DeletionRequest {
  if (row.legal_hold !== true && row.legal_hold !== false) throw invalidRow();
  const record: Record<string, unknown> = {
    id: requiredString(row, "id"),
    organizationId: requiredString(row, "organization_id"),
    caseId: requiredString(row, "case_id"),
    subjectRef: requiredString(row, "subject_ref"),
    state: requiredString(row, "state"),
    requestedAtISO: timestampISO(row.requested_at),
    reasonCode: requiredString(row, "reason_code"),
    deadlineAtISO: timestampISO(row.deadline_at),
    backupExpiresAtISO: timestampISO(row.backup_expires_at),
    legalHold: row.legal_hold,
    accumulatedHoldMs: countNumber(row.accumulated_hold_ms),
    policyVersion: requiredString(row, "policy_version"),
  };
  const optionals: ReadonlyArray<readonly [string, string]> = [
    ["verifiedAtISO", "verified_at"],
    ["verifiedByRef", "verified_by_ref"],
    ["purgingStartedAtISO", "purging_started_at"],
    ["purgedAtISO", "purged_at"],
    ["rejectedAtISO", "rejected_at"],
    ["legalHoldId", "legal_hold_id"],
    ["legalHoldReasonCode", "legal_hold_reason"],
    ["legalHoldPlacedAtISO", "legal_hold_placed_at"],
    ["legalHoldReleasedAtISO", "legal_hold_released_at"],
    ["preHoldState", "pre_hold_state"],
    ["certificateDigest", "certificate_digest"],
    ["caseIdDigest", "case_id_digest"],
    ["manifestDigest", "manifest_digest"],
  ];
  const timestampColumns = new Set([
    "verified_at",
    "purging_started_at",
    "purged_at",
    "rejected_at",
    "legal_hold_placed_at",
    "legal_hold_released_at",
  ]);
  for (const [field, column] of optionals) {
    const value = timestampColumns.has(column)
      ? (row[column] === null || row[column] === undefined ? undefined : timestampISO(row[column]))
      : optionalString(row, column);
    if (value !== undefined) record[field] = value;
  }
  const parsed = DeletionRequest.safeParse(record);
  if (!parsed.success) throw invalidRow();
  return parsed.data;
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

function legalPredecessors(target: DeletionRequestState): readonly DeletionRequestState[] {
  return (Object.entries(DELETION_REQUEST_TRANSITIONS) as ReadonlyArray<
    readonly [DeletionRequestState, readonly DeletionRequestState[]]
  >)
    .filter(([, tos]) => tos.includes(target))
    .map(([from]) => from);
}

const INSERT_CERTIFICATE_SQL =
  "INSERT INTO deletion_certificates (request_id, organization_id, case_ref_hash, purged_at, tombstone_digest, certificate_json, certificate_digest) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (request_id) DO NOTHING";

interface PreparedCompletePurge {
  readonly certificate?: SignedDeletionCertificateType;
  readonly certificateDigest?: string;
  readonly manifestDigest?: string;
  readonly caseIdDigest: string;
}

export class PostgresDeletionRequestStore implements DeletionRequestStore, DeletionRequestCasStore {
  private readonly pool: DeletionPostgresPool;
  private readonly now: () => Date;

  constructor(pool: DeletionPostgresPool, options: { readonly now?: () => Date } = {}) {
    this.pool = pool;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * One tenant transaction (PR5 GUC regime): `BEGIN` → transaction-local
   * `app.tenant_id` via `set_config(…, true)` → work → `COMMIT`. Any error
   * rolls back; the client is always released, so the GUC can never leak
   * across pooled connections. Every statement also carries its explicit
   * `organization_id` predicate (defence in depth under FORCE RLS).
   */
  private async withTenant<T>(
    organizationId: string,
    work: (client: DeletionPostgresClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private atInput(input: TransitionDeletionRequestInput | undefined): string {
    return input?.atISO ?? this.now().toISOString();
  }

  private assertNotBefore(record: DeletionRequest, atISO: string): void {
    if (instantMs(atISO, "atISO") < latestTimestampMs(record)) {
      throw new ApiError("invalid_request", ["atISO"]);
    }
  }

  private async selectRequest(
    client: DeletionPostgresClient,
    organizationId: string,
    deletionId: string,
  ): Promise<DeletionRequest | undefined> {
    const res = await client.query<Row>(
      "SELECT * FROM deletion_requests WHERE id = $1 AND organization_id = $2",
      [deletionId, organizationId],
    );
    const row = res.rows[0];
    return row === undefined ? undefined : rowToRecord(row);
  }

  private async selectState(
    client: DeletionPostgresClient,
    organizationId: string,
    deletionId: string,
  ): Promise<DeletionRequestState | undefined> {
    const res = await client.query<{ readonly state: string }>(
      "SELECT state FROM deletion_requests WHERE id = $1 AND organization_id = $2",
      [deletionId, organizationId],
    );
    const state = res.rows[0]?.state;
    if (state === undefined) return undefined;
    const parsed = DeletionRequestStateSafeParse(state);
    if (parsed === undefined) throw invalidRow();
    return parsed;
  }

  /**
   * Shared CAS driver: pre-read + contract checks + candidate validation,
   * then the caller's single guarded UPDATE. A `RollbackCasConflict` from
   * the executor (certificate path only) escapes the transaction so the
   * certificate insert rolls back, and the outcome is re-read fresh.
   */
  private async casTransition(args: {
    readonly organizationId: string;
    readonly deletionId: string;
    readonly expectedStates: readonly DeletionRequestState[];
    /** Legal-transition target; omitted only for legal-hold release (target is the recorded pre-hold state). */
    readonly targetState?: DeletionRequestState;
    readonly expectedPreHoldState?: DeletionPreHoldState;
    readonly atISO: string;
    readonly prepare?: (current: DeletionRequest) => unknown;
    readonly candidate: (current: DeletionRequest, prepared: unknown) => unknown;
    readonly execute: (
      client: DeletionPostgresClient,
      current: DeletionRequest,
      prepared: unknown,
    ) => Promise<DeletionPostgresQueryResult<Row>>;
  }): Promise<CasTransitionOutcome> {
    const { organizationId, deletionId } = args;
    try {
      return await this.withTenant(organizationId, async (client) => {
        const current = await this.selectRequest(client, organizationId, deletionId);
        if (current === undefined) {
          return { applied: false, reason: "not_found" } as const;
        }
        if (
          !args.expectedStates.includes(current.state) ||
          (args.expectedPreHoldState !== undefined && current.preHoldState !== args.expectedPreHoldState)
        ) {
          return { applied: false, reason: "conflict", currentState: current.state } as const;
        }
        if (args.targetState !== undefined) {
          if (!canTransitionDeletionRequest(current.state, args.targetState)) {
            return { applied: false, reason: "conflict", currentState: current.state } as const;
          }
        } else if (current.state !== "legal_hold_paused" || current.preHoldState === undefined) {
          return { applied: false, reason: "conflict", currentState: current.state } as const;
        }
        this.assertNotBefore(current, args.atISO);
        const prepared = args.prepare?.(current);
        parseRecord(args.candidate(current, prepared));
        const res = await args.execute(client, current, prepared);
        const row = res.rows[0];
        if (row !== undefined) {
          return { applied: true, record: rowToRecord(row) } as const;
        }
        if (res.rowCount === 0) {
          const state = await this.selectState(client, organizationId, deletionId);
          return state === undefined
            ? ({ applied: false, reason: "not_found" } as const)
            : ({ applied: false, reason: "conflict", currentState: state } as const);
        }
        throw invalidRow();
      });
    } catch (error) {
      if (error instanceof RollbackCasConflict) {
        const fresh = await this.get(organizationId, deletionId);
        return fresh === undefined
          ? { applied: false, reason: "not_found" }
          : { applied: false, reason: "conflict", currentState: fresh.state };
      }
      throw error;
    }
  }

  async createIdempotent(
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
    // Validate before any pool use, so a malformed duplicate is still refused (reference parity).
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
    return this.withTenant(candidate.organizationId, async (client) => {
      const res = await client.query<Row>(
        "INSERT INTO deletion_requests (id, organization_id, case_id, subject_ref, state, requested_at, reason_code, deadline_at, backup_expires_at, legal_hold, accumulated_hold_ms, policy_version) VALUES ($1, $2, $3, $4, 'requested', $5, $6, $7, $8, FALSE, 0, $9) ON CONFLICT (organization_id, case_id) DO NOTHING RETURNING *",
        [
          candidate.id,
          candidate.organizationId,
          candidate.caseId,
          candidate.subjectRef,
          candidate.requestedAtISO,
          candidate.reasonCode,
          candidate.deadlineAtISO,
          candidate.backupExpiresAtISO,
          candidate.policyVersion,
        ],
      );
      const row = res.rows[0];
      if (row !== undefined) {
        return { record: rowToRecord(row), created: true };
      }
      const winner = await client.query<Row>(
        "SELECT * FROM deletion_requests WHERE organization_id = $1 AND case_id = $2",
        [candidate.organizationId, candidate.caseId],
      );
      const winnerRow = winner.rows[0];
      if (winnerRow === undefined) {
        throw new Error("deletion request store is inconsistent");
      }
      return { record: rowToRecord(winnerRow), created: false };
    });
  }

  async create(input: CreateDeletionRequestInput): Promise<DeletionRequest> {
    return (await this.createIdempotent(input)).record;
  }

  verifyCas(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput & { readonly expectedStates: readonly DeletionRequestState[] },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      targetState: "verified",
      atISO,
      candidate: (current) => ({ ...current, state: "verified", verifiedAtISO: atISO, verifiedByRef: input.verifiedByRef }),
      execute: (client) =>
        client.query<Row>(
          "UPDATE deletion_requests SET state = 'verified', verified_at = $3, verified_by_ref = $4 WHERE id = $1 AND organization_id = $2 AND state = ANY($5::text[]) RETURNING *",
          [deletionId, organizationId, atISO, input.verifiedByRef, [...input.expectedStates]],
        ),
    });
  }

  rejectCas(
    organizationId: string,
    deletionId: string,
    input: RejectDeletionRequestInput & { readonly expectedStates: readonly DeletionRequestState[] } = {
      expectedStates: ["requested"],
    },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      targetState: "rejected",
      atISO,
      candidate: (current) => ({
        ...current,
        state: "rejected",
        rejectedAtISO: atISO,
        ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode }),
      }),
      execute: (client) =>
        input.reasonCode === undefined
          ? client.query<Row>(
              "UPDATE deletion_requests SET state = 'rejected', rejected_at = $3 WHERE id = $1 AND organization_id = $2 AND state = ANY($4::text[]) RETURNING *",
              [deletionId, organizationId, atISO, [...input.expectedStates]],
            )
          : client.query<Row>(
              "UPDATE deletion_requests SET state = 'rejected', rejected_at = $3, reason_code = $4 WHERE id = $1 AND organization_id = $2 AND state = ANY($5::text[]) RETURNING *",
              [deletionId, organizationId, atISO, input.reasonCode, [...input.expectedStates]],
            ),
    });
  }

  beginPurgingCas(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput & { readonly expectedStates: readonly DeletionRequestState[] } = {
      expectedStates: ["verified"],
    },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      targetState: "purging",
      atISO,
      candidate: (current) => ({ ...current, state: "purging", purgingStartedAtISO: atISO }),
      execute: (client) =>
        client.query<Row>(
          "UPDATE deletion_requests SET state = 'purging', purging_started_at = $3 WHERE id = $1 AND organization_id = $2 AND state = ANY($4::text[]) RETURNING *",
          [deletionId, organizationId, atISO, [...input.expectedStates]],
        ),
    });
  }

  completePurgeCas(
    organizationId: string,
    deletionId: string,
    input: CompletePurgeInput & { readonly expectedStates: readonly DeletionRequestState[] } = {
      expectedStates: ["purging"],
    },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      targetState: "purged",
      atISO,
      prepare: (current): PreparedCompletePurge => {
        const caseIdDigest = current.caseIdDigest ?? deletionCaseIdDigest(current.organizationId, current.caseId);
        if (input.certificate === undefined) {
          return {
            certificateDigest: input.certificateDigest ?? current.certificateDigest,
            manifestDigest: input.manifestDigest ?? current.manifestDigest,
            caseIdDigest,
          };
        }
        const parsed = SignedDeletionCertificate.safeParse(input.certificate);
        if (!parsed.success || !verifyDeletionCertificate(parsed.data)) {
          throw new ApiError("invalid_request", ["certificate"]);
        }
        const certificate = parsed.data;
        const derivedCertificateDigest = deletionCertificateDigest(certificate);
        if (
          certificate.requestId !== current.id ||
          certificate.orgId !== current.organizationId ||
          certificate.purgedAt !== atISO ||
          certificate.caseRefHash !== deletionCaseIdDigest(current.organizationId, current.caseId) ||
          (input.manifestDigest !== undefined && input.manifestDigest !== certificate.tombstoneDigest) ||
          (input.certificateDigest !== undefined && input.certificateDigest !== derivedCertificateDigest)
        ) {
          throw new ApiError("invalid_request", ["certificate"]);
        }
        return {
          certificate,
          certificateDigest: derivedCertificateDigest,
          manifestDigest: certificate.tombstoneDigest,
          caseIdDigest,
        };
      },
      candidate: (current, prepared) => {
        const plan = prepared as PreparedCompletePurge;
        return {
          ...current,
          state: "purged",
          purgedAtISO: atISO,
          caseIdDigest: plan.caseIdDigest,
          ...(plan.certificateDigest === undefined ? {} : { certificateDigest: plan.certificateDigest }),
          ...(plan.manifestDigest === undefined ? {} : { manifestDigest: plan.manifestDigest }),
        };
      },
      execute: async (client, _current, prepared) => {
        const plan = prepared as PreparedCompletePurge;
        let certificateDigest = plan.certificateDigest;
        if (plan.certificate !== undefined) {
          certificateDigest = deletionCertificateDigest(plan.certificate);
          await client.query(INSERT_CERTIFICATE_SQL, [
            plan.certificate.requestId,
            plan.certificate.orgId,
            plan.certificate.caseRefHash,
            plan.certificate.purgedAt,
            plan.certificate.tombstoneDigest,
            JSON.stringify(plan.certificate),
            certificateDigest,
          ]);
        }
        const res = await client.query<Row>(
          "UPDATE deletion_requests SET state = 'purged', purged_at = $3, case_id_digest = COALESCE(case_id_digest, $4), certificate_digest = $5, manifest_digest = $6 WHERE id = $1 AND organization_id = $2 AND state = ANY($7::text[]) RETURNING *",
          [
            deletionId,
            organizationId,
            atISO,
            plan.caseIdDigest,
            certificateDigest ?? null,
            plan.manifestDigest ?? null,
            [...input.expectedStates],
          ],
        );
        if (res.rows[0] === undefined && plan.certificate !== undefined) {
          // Lost race after the certificate insert: roll the whole transaction
          // back (never commit one side without the other), then re-read.
          throw new RollbackCasConflict();
        }
        return res;
      },
    });
  }

  placeLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput & { readonly expectedStates: readonly DeletionRequestState[] },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      targetState: "legal_hold_paused",
      atISO,
      candidate: (current) => {
        const next: DeletionRequest = {
          ...current,
          state: "legal_hold_paused",
          legalHold: true,
          legalHoldReasonCode: input.reasonCode,
          legalHoldPlacedAtISO: atISO,
          preHoldState: current.state as DeletionPreHoldState,
          ...(input.legalHoldId === undefined ? {} : { legalHoldId: input.legalHoldId }),
        };
        delete next.legalHoldReleasedAtISO;
        return next;
      },
      execute: (client) =>
        client.query<Row>(
          "UPDATE deletion_requests SET state = 'legal_hold_paused', legal_hold = TRUE, legal_hold_reason = $3, legal_hold_placed_at = $4, pre_hold_state = state, legal_hold_id = $5, legal_hold_released_at = NULL WHERE id = $1 AND organization_id = $2 AND state = ANY($6::text[]) RETURNING *",
          [deletionId, organizationId, input.reasonCode, atISO, input.legalHoldId ?? null, [...input.expectedStates]],
        ),
    });
  }

  releaseLegalHoldCas(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput &
      { readonly expectedStates: readonly DeletionRequestState[] } &
      { readonly expectedPreHoldState?: DeletionPreHoldState } = { expectedStates: ["legal_hold_paused"] },
  ): Promise<CasTransitionOutcome> {
    const atISO = this.atInput(input);
    return this.casTransition({
      organizationId,
      deletionId,
      expectedStates: input.expectedStates,
      expectedPreHoldState: input.expectedPreHoldState,
      atISO,
      candidate: (current) => {
        const resumeState = current.preHoldState as DeletionPreHoldState;
        const next: DeletionRequest = {
          ...current,
          state: resumeState,
          legalHold: false,
          legalHoldReleasedAtISO: atISO,
          ...legalHoldReleaseClock(current, atISO),
        };
        delete next.preHoldState;
        return next;
      },
      // Clock arithmetic in SQL (spec): deadline moves out by the held
      // duration and accumulated hold grows in the same single statement.
      // Expected states gate in the pre-read above; the SQL pins
      // `state='legal_hold_paused'` plus the $4 pre-hold column guard.
      execute: (client) =>
        client.query<Row>(
          "UPDATE deletion_requests SET state = pre_hold_state, legal_hold = FALSE, legal_hold_released_at = $3, deadline_at = deadline_at + ($3::timestamptz - legal_hold_placed_at), accumulated_hold_ms = accumulated_hold_ms + (EXTRACT(EPOCH FROM ($3::timestamptz - legal_hold_placed_at)) * 1000)::bigint, pre_hold_state = NULL, legal_hold_reason = NULL, legal_hold_placed_at = NULL, legal_hold_id = NULL WHERE id = $1 AND organization_id = $2 AND state = 'legal_hold_paused' AND ($4::text IS NULL OR pre_hold_state = $4) RETURNING *",
          [deletionId, organizationId, atISO, input.expectedPreHoldState ?? null],
        ),
    });
  }

  /**
   * Due-row claim (spec per-tenant form): one `FOR UPDATE SKIP LOCKED`
   * transaction per tenant, each capped at the global `limit` so the merged
   * oldest-first top-`limit` is exact. Locks release at COMMIT: the claim is
   * a snapshot, and `beginPurgingCas`'s guarded UPDATE is what decides a
   * race between two workers afterwards.
   */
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
    if (organizationIds.length === 0) {
      return [];
    }
    const states = input.states ?? (["verified", "purging"] as const);
    const due: DeletionRequest[] = [];
    for (const organizationId of organizationIds) {
      const claimed = await this.withTenant(organizationId, async (client) => {
        const res = await client.query<Row>(
          "SELECT * FROM deletion_requests WHERE organization_id = $1 AND state = ANY($2::text[]) ORDER BY requested_at ASC, id ASC LIMIT $3 FOR UPDATE SKIP LOCKED",
          [organizationId, [...states], limit],
        );
        return res.rows.map((row) => rowToRecord(row));
      });
      due.push(...claimed);
    }
    due.sort((a, b) => a.requestedAtISO.localeCompare(b.requestedAtISO) || a.id.localeCompare(b.id));
    return due.slice(0, limit);
  }

  async get(organizationId: string, deletionId: string): Promise<DeletionRequest | undefined> {
    return this.withTenant(organizationId, (client) => this.selectRequest(client, organizationId, deletionId));
  }

  async getForCase(organizationId: string, caseId: string): Promise<DeletionRequest | undefined> {
    return this.withTenant(organizationId, async (client) => {
      const res = await client.query<Row>(
        "SELECT * FROM deletion_requests WHERE organization_id = $1 AND case_id = $2",
        [organizationId, caseId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : rowToRecord(row);
    });
  }

  async listForTenant(
    organizationId: string,
    state?: DeletionRequestState,
  ): Promise<readonly DeletionRequest[]> {
    return this.withTenant(organizationId, async (client) => {
      const res =
        state === undefined
          ? await client.query<Row>(
              "SELECT * FROM deletion_requests WHERE organization_id = $1 ORDER BY requested_at ASC, id ASC",
              [organizationId],
            )
          : await client.query<Row>(
              "SELECT * FROM deletion_requests WHERE organization_id = $1 AND state = $2 ORDER BY requested_at ASC, id ASC",
              [organizationId, state],
            );
      return res.rows.map((row) => rowToRecord(row));
    });
  }

  async getCertificate(
    organizationId: string,
    deletionId: string,
  ): Promise<SignedDeletionCertificateType | undefined> {
    return this.withTenant(organizationId, async (client) => {
      const res = await client.query<Row>(
        "SELECT * FROM deletion_certificates WHERE request_id = $1 AND organization_id = $2",
        [deletionId, organizationId],
      );
      const row = res.rows[0];
      if (row === undefined) return undefined;
      const certificate = certificateFromRow(row);
      const record = await this.selectRequest(client, organizationId, deletionId);
      if (record === undefined) throw invalidCertificateStore();
      assertCertificateBinding(certificate, record);
      return certificate;
    });
  }

  async listCertificates(organizationId: string): Promise<readonly SignedDeletionCertificateType[]> {
    return this.withTenant(organizationId, async (client) => {
      const res = await client.query<Row>(
        "SELECT * FROM deletion_certificates WHERE organization_id = $1 ORDER BY purged_at ASC, request_id ASC",
        [organizationId],
      );
      const certificates = res.rows.map((row) => certificateFromRow(row));
      if (certificates.length === 0) return certificates;
      const recordsRes = await client.query<Row>(
        "SELECT * FROM deletion_requests WHERE organization_id = $1 AND id = ANY($2::text[])",
        [organizationId, certificates.map((certificate) => certificate.requestId)],
      );
      const byId = new Map(recordsRes.rows.map((row) => {
        const record = rowToRecord(row);
        return [record.id, record] as const;
      }));
      for (const certificate of certificates) {
        const record = byId.get(certificate.requestId);
        if (record === undefined) throw invalidCertificateStore();
        assertCertificateBinding(certificate, record);
      }
      return certificates;
    });
  }

  private unwrap(outcome: CasTransitionOutcome): DeletionRequest {
    if (outcome.applied) return outcome.record;
    if (outcome.reason === "conflict") {
      throw new ApiError("conflict", ["state"]);
    }
    throw new ApiError("not_found");
  }

  async verify(
    organizationId: string,
    deletionId: string,
    input: VerifyDeletionRequestInput,
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.verifyCas(organizationId, deletionId, {
        ...input,
        expectedStates: legalPredecessors("verified"),
      }),
    );
  }

  async reject(
    organizationId: string,
    deletionId: string,
    input: RejectDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.rejectCas(organizationId, deletionId, {
        ...input,
        expectedStates: legalPredecessors("rejected"),
      }),
    );
  }

  async beginPurging(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.beginPurgingCas(organizationId, deletionId, {
        ...input,
        expectedStates: legalPredecessors("purging"),
      }),
    );
  }

  async completePurge(
    organizationId: string,
    deletionId: string,
    input: CompletePurgeInput = {},
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.completePurgeCas(organizationId, deletionId, {
        ...input,
        expectedStates: legalPredecessors("purged"),
      }),
    );
  }

  async placeLegalHold(
    organizationId: string,
    deletionId: string,
    input: PlaceLegalHoldInput,
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.placeLegalHoldCas(organizationId, deletionId, {
        ...input,
        expectedStates: legalPredecessors("legal_hold_paused"),
      }),
    );
  }

  async releaseLegalHold(
    organizationId: string,
    deletionId: string,
    input: TransitionDeletionRequestInput = {},
  ): Promise<DeletionRequest> {
    return this.unwrap(
      await this.releaseLegalHoldCas(organizationId, deletionId, {
        ...input,
        expectedStates: ["legal_hold_paused"],
      }),
    );
  }
}

const DELETION_REQUEST_STATES: readonly string[] = [
  "requested",
  "verified",
  "purging",
  "purged",
  "legal_hold_paused",
  "rejected",
];

function DeletionRequestStateSafeParse(state: string): DeletionRequestState | undefined {
  return DELETION_REQUEST_STATES.includes(state) ? (state as DeletionRequestState) : undefined;
}

function certificateString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw invalidCertificateStore();
  return value;
}

function certificateTimestampISO(row: Row, key: string): string {
  const value = row[key];
  try {
    return timestampISO(value);
  } catch {
    throw invalidCertificateStore();
  }
}

/**
 * Certificate row → envelope, re-verified on load exactly as the JSON
 * register's `loadState` does: shape, embedded-key signature, and every
 * denormalised column must agree with the envelope (digest included). Any
 * disagreement fails closed with a fixed message.
 */
function certificateFromRow(row: Row): SignedDeletionCertificateType {
  const raw = row.certificate_json;
  let parsedJson: unknown;
  if (typeof raw === "string") {
    try {
      parsedJson = JSON.parse(raw) as unknown;
    } catch {
      throw invalidCertificateStore();
    }
  } else {
    parsedJson = raw;
  }
  const parsed = SignedDeletionCertificate.safeParse(parsedJson);
  if (!parsed.success || !verifyDeletionCertificate(parsed.data)) {
    throw invalidCertificateStore();
  }
  const certificate = parsed.data;
  if (
    certificateString(row, "request_id") !== certificate.requestId ||
    certificateString(row, "organization_id") !== certificate.orgId ||
    certificateString(row, "case_ref_hash") !== certificate.caseRefHash ||
    certificateTimestampISO(row, "purged_at") !== certificate.purgedAt ||
    certificateString(row, "tombstone_digest") !== certificate.tombstoneDigest ||
    certificateString(row, "certificate_digest") !== deletionCertificateDigest(certificate)
  ) {
    throw invalidCertificateStore();
  }
  return certificate;
}

/** Record binding, mirroring JSON `loadState` certificate checks one for one. */
function assertCertificateBinding(certificate: SignedDeletionCertificateType, record: DeletionRequest): void {
  if (
    record.state !== "purged" ||
    certificate.orgId !== record.organizationId ||
    certificate.purgedAt !== record.purgedAtISO ||
    certificate.caseRefHash !== deletionCaseIdDigest(record.organizationId, record.caseId) ||
    certificate.caseRefHash !== record.caseIdDigest ||
    (record.manifestDigest !== undefined && certificate.tombstoneDigest !== record.manifestDigest) ||
    (record.certificateDigest !== undefined &&
      record.certificateDigest !== deletionCertificateDigest(certificate))
  ) {
    throw invalidCertificateStore();
  }
}
