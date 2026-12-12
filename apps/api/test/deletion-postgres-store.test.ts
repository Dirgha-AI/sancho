import { readFileSync } from "node:fs";
import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { resolveDeletionRequestStore } from "../src/app.js";
import { ApiError } from "../src/errors.js";
import {
  deletionCertificateDigest,
  issueDeletionCertificate,
  type DeletionCertificateCounts,
  type SignedDeletionCertificate,
} from "../src/store/deletion-certificate.js";
import {
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type CasTransitionOutcome,
  type DeletionRequestCasStore,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";
import {
  PostgresDeletionRequestStore,
  applyDeletionRequestsPostgresSchema,
  DELETION_REQUESTS_POSTGRES_SCHEMA,
  type DeletionPostgresPool,
  type DeletionPostgresQueryResult,
} from "../src/store/postgres-deletion-request-store.js";
import type { PostgresPool } from "../src/store/postgres-rls-store.js";

// Mocked-pool assertion suite (E5-T4 PR5): no live Postgres, no containers.
// Every test scripts the exact query results the store should consume and
// asserts the SQL shapes, parameter binding order and transaction framing.
// Live-PG behaviour is PR6 work (see report plan).
const ORG_A = "org-a";
const ORG_B = "org-b";
const ID = "11111111-1111-4111-8111-111111111111";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const ID_B = "33333333-3333-4333-8333-333333333333";
const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const T3 = "2026-12-12T03:00:00.000Z";
const DEADLINE_AT = "2026-12-15T00:00:00.000Z";
const BACKUP_AT = "2027-01-11T00:00:00.000Z";
const SUBJECT_REF = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const VERIFIED_BY = pseudonymisedSubjectRef("synthetic-verifier-id");
const MANIFEST = "a".repeat(64);
const PINNED_KEYS = generateSigningKeyPair();

const ZERO_COUNTS: DeletionCertificateCounts = {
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

type Scripted = DeletionPostgresQueryResult<Record<string, unknown>> | Error;

function ok(rows: readonly Record<string, unknown>[]): Scripted {
  return { rows, rowCount: rows.length };
}

const NO_ROWS: Scripted = { rows: [], rowCount: 0 };

interface RecordedQuery {
  readonly client: number;
  readonly sql: string;
  readonly params?: readonly unknown[];
}

/** Records every query; BEGIN/set_config/COMMIT/ROLLBACK auto-succeed, work queries consume the script. */
class FakePool implements DeletionPostgresPool {
  readonly script: Scripted[] = [];
  readonly queries: RecordedQuery[] = [];
  clients = 0;
  releases = 0;

  enqueue(...items: Scripted[]): void {
    this.script.push(...items);
  }

  async connect(): Promise<{ query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<DeletionPostgresQueryResult<R>>; release(): void }> {
    const clientId = ++this.clients;
    return {
      query: async <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<DeletionPostgresQueryResult<R>> => {
        this.queries.push({ client: clientId, sql, params });
        if (
          sql === "BEGIN" ||
          sql === "COMMIT" ||
          sql === "ROLLBACK" ||
          sql.startsWith("SELECT set_config")
        ) {
          return { rows: [], rowCount: 0 };
        }
        const next = this.script.shift();
        if (next === undefined) throw new Error(`unexpected query: ${sql}`);
        if (next instanceof Error) throw next;
        return next as DeletionPostgresQueryResult<R>;
      },
      release: (): void => {
        this.releases += 1;
      },
    };
  }

  async query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<DeletionPostgresQueryResult<R>> {
    this.queries.push({ client: 0, sql, params });
    return { rows: [], rowCount: 0 };
  }

  workQueries(): RecordedQuery[] {
    return this.queries.filter(
      (q) =>
        q.sql !== "BEGIN" &&
        q.sql !== "COMMIT" &&
        q.sql !== "ROLLBACK" &&
        !q.sql.startsWith("SELECT set_config"),
    );
  }
}

function requestRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    organization_id: ORG_A,
    case_id: CASE_ID,
    subject_ref: SUBJECT_REF,
    state: "requested",
    requested_at: T0,
    verified_at: null,
    verified_by_ref: null,
    reason_code: "subject_request",
    deadline_at: DEADLINE_AT,
    backup_expires_at: BACKUP_AT,
    purging_started_at: null,
    purged_at: null,
    rejected_at: null,
    legal_hold: false,
    legal_hold_id: null,
    legal_hold_reason: null,
    legal_hold_placed_at: null,
    legal_hold_released_at: null,
    pre_hold_state: null,
    accumulated_hold_ms: 0,
    certificate_digest: null,
    case_id_digest: null,
    manifest_digest: null,
    policy_version: "deletion-sla-v1-proposed",
    ...overrides,
  };
}

function purgedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return requestRow({
    state: "purged",
    purging_started_at: T1,
    purged_at: T2,
    case_id_digest: deletionCaseIdDigest(ORG_A, CASE_ID),
    manifest_digest: MANIFEST,
    ...overrides,
  });
}

function issueTestCertificate(overrides: Partial<Parameters<typeof issueDeletionCertificate>[0]> = {}): SignedDeletionCertificate {
  return issueDeletionCertificate(
    {
      requestId: ID,
      caseRefHash: deletionCaseIdDigest(ORG_A, CASE_ID),
      orgId: ORG_A,
      purgedAt: T2,
      tombstoneDigest: MANIFEST,
      counts: ZERO_COUNTS,
      ...overrides,
    },
    PINNED_KEYS,
    "test-pinned",
  );
}

function certificateRow(certificate: SignedDeletionCertificate, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request_id: certificate.requestId,
    organization_id: certificate.orgId,
    case_ref_hash: certificate.caseRefHash,
    purged_at: certificate.purgedAt,
    tombstone_digest: certificate.tombstoneDigest,
    certificate_json: certificate,
    certificate_digest: deletionCertificateDigest(certificate),
    ...overrides,
  };
}

function newStore(pool: FakePool): PostgresDeletionRequestStore & DeletionRequestStore & DeletionRequestCasStore {
  return new PostgresDeletionRequestStore(pool, { now: () => new Date(T0) });
}

describe("PostgresDeletionRequestStore tenant framing", () => {
  it("get runs BEGIN → set_config app.tenant_id → SELECT → COMMIT on one released client", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow()]));
    const store = newStore(pool);

    const record = await store.get(ORG_A, ID);

    expect(record?.id).toBe(ID);
    expect(record?.state).toBe("requested");
    expect(pool.clients).toBe(1);
    expect(pool.releases).toBe(1);
    expect(pool.queries.map((q) => q.sql)).toEqual([
      "BEGIN",
      "SELECT set_config('app.tenant_id', $1, true)",
      "SELECT * FROM deletion_requests WHERE id = $1 AND organization_id = $2",
      "COMMIT",
    ]);
    expect(pool.queries[1]?.params).toEqual([ORG_A]);
    expect(pool.queries[2]?.params).toEqual([ID, ORG_A]);
  });

  it("get returns undefined for an absent (or cross-tenant) row", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS);
    await expect(newStore(pool).get(ORG_B, ID)).resolves.toBeUndefined();
  });

  it("normalises Date timestamps and string BIGINT counts from rows", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow({ requested_at: new Date(T0), accumulated_hold_ms: "3600000" })]));
    const record = await newStore(pool).get(ORG_A, ID);
    expect(record?.requestedAtISO).toBe(T0);
    expect(record?.accumulatedHoldMs).toBe(3600000);
  });

  it("rolls back and releases when a work query fails", async () => {
    const pool = new FakePool();
    pool.enqueue(new Error("boom"));
    await expect(newStore(pool).get(ORG_A, ID)).rejects.toThrow("boom");
    expect(pool.queries.map((q) => q.sql)).toContain("ROLLBACK");
    expect(pool.queries.map((q) => q.sql)).not.toContain("COMMIT");
    expect(pool.releases).toBe(1);
  });

  it("fails closed on a corrupt row without echoing row values", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow({ state: "bogus-state" })]));
    const error = await newStore(pool).get(ORG_A, ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("deletion request row is invalid");
    expect((error as Error).message).not.toContain("bogus-state");
  });

  it("getForCase and listForTenant bind tenant first and order by requested_at, id", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow()]), ok([requestRow()]), ok([requestRow()]));
    const store = newStore(pool);
    await store.getForCase(ORG_A, CASE_ID);
    await store.listForTenant(ORG_A);
    await store.listForTenant(ORG_A, "verified");
    const [byCase, all, filtered] = pool.workQueries();
    expect(byCase?.sql).toBe("SELECT * FROM deletion_requests WHERE organization_id = $1 AND case_id = $2");
    expect(byCase?.params).toEqual([ORG_A, CASE_ID]);
    expect(all?.sql).toBe(
      "SELECT * FROM deletion_requests WHERE organization_id = $1 ORDER BY requested_at ASC, id ASC",
    );
    expect(all?.params).toEqual([ORG_A]);
    expect(filtered?.sql).toBe(
      "SELECT * FROM deletion_requests WHERE organization_id = $1 AND state = $2 ORDER BY requested_at ASC, id ASC",
    );
    expect(filtered?.params).toEqual([ORG_A, "verified"]);
  });
});

describe("PostgresDeletionRequestStore createIdempotent", () => {
  it("inserts with ON CONFLICT DO NOTHING RETURNING and reports created:true (params in spec order)", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow()]));
    const store = newStore(pool);

    const { record, created } = await store.createIdempotent({
      organizationId: ORG_A,
      caseId: CASE_ID,
      subjectRef: SUBJECT_REF,
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });

    expect(created).toBe(true);
    expect(record.state).toBe("requested");
    const insert = pool.workQueries()[0];
    expect(insert?.sql).toContain("INSERT INTO deletion_requests");
    expect(insert?.sql).toContain("ON CONFLICT (organization_id, case_id) DO NOTHING RETURNING *");
    expect(insert?.params?.[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(insert?.params?.slice(1)).toEqual([
      ORG_A,
      CASE_ID,
      SUBJECT_REF,
      T0,
      "subject_request",
      DEADLINE_AT,
      BACKUP_AT,
      "deletion-sla-v1-proposed",
    ]);
  });

  it("returns the existing winner with created:false when the insert conflicts", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS, ok([requestRow({ state: "verified", verified_at: T1 })]));
    const store = newStore(pool);

    const { record, created } = await store.createIdempotent({
      organizationId: ORG_A,
      caseId: CASE_ID,
      subjectRef: SUBJECT_REF,
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });

    expect(created).toBe(false);
    expect(record.state).toBe("verified");
    const winner = pool.workQueries()[1];
    expect(winner?.sql).toBe("SELECT * FROM deletion_requests WHERE organization_id = $1 AND case_id = $2");
    expect(winner?.params).toEqual([ORG_A, CASE_ID]);
  });

  it("refuses malformed input before touching the pool", async () => {
    const pool = new FakePool();
    const store = newStore(pool);
    await expect(
      store.createIdempotent({
        organizationId: ORG_A,
        caseId: CASE_ID,
        subjectRef: "raw-identifier",
        reasonCode: "subject_request",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      store.createIdempotent({
        organizationId: ORG_A,
        caseId: CASE_ID,
        subjectRef: SUBJECT_REF,
        reasonCode: "subject_request",
        slaHours: 0,
      }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["slaHours"] });
    expect(pool.clients).toBe(0);
  });
});

describe("PostgresDeletionRequestStore CAS transitions", () => {
  it("verifyCas applies through the spec UPDATE with params [id, org, at, ref, expected]", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow()]), ok([requestRow({ state: "verified", verified_at: T1, verified_by_ref: VERIFIED_BY })]));
    const store = newStore(pool);

    const outcome = await store.verifyCas(ORG_A, ID, {
      verifiedByRef: VERIFIED_BY,
      atISO: T1,
      expectedStates: ["requested"],
    });

    expect(outcome).toMatchObject({ applied: true, record: { state: "verified", verifiedAtISO: T1 } });
    const update = pool.workQueries()[1];
    expect(update?.sql).toBe(
      "UPDATE deletion_requests SET state = 'verified', verified_at = $3, verified_by_ref = $4 WHERE id = $1 AND organization_id = $2 AND state = ANY($5::text[]) RETURNING *",
    );
    expect(update?.params).toEqual([ID, ORG_A, T1, VERIFIED_BY, ["requested"]]);
  });

  it("verifyCas conflicts without issuing UPDATE when the state is outside expectedStates", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow({ state: "verified", verified_at: T1 })]));
    const outcome: CasTransitionOutcome = await newStore(pool).verifyCas(ORG_A, ID, {
      verifiedByRef: VERIFIED_BY,
      atISO: T2,
      expectedStates: ["requested"],
    });
    expect(outcome).toEqual({ applied: false, reason: "conflict", currentState: "verified" });
    expect(pool.workQueries()).toHaveLength(1);
  });

  it("verifyCas maps a lost UPDATE race to conflict via the follow-up state read", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow()]), NO_ROWS, ok([{ state: "verified" }]));
    const outcome = await newStore(pool).verifyCas(ORG_A, ID, {
      verifiedByRef: VERIFIED_BY,
      atISO: T1,
      expectedStates: ["requested"],
    });
    expect(outcome).toEqual({ applied: false, reason: "conflict", currentState: "verified" });
    const followUp = pool.workQueries()[2];
    expect(followUp?.sql).toBe("SELECT state FROM deletion_requests WHERE id = $1 AND organization_id = $2");
    expect(followUp?.params).toEqual([ID, ORG_A]);
  });

  it("verifyCas returns bare not_found (no state leak) for absent/cross-tenant rows", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS);
    const outcome = await newStore(pool).verifyCas(ORG_A, ID, {
      verifiedByRef: VERIFIED_BY,
      atISO: T1,
      expectedStates: ["requested"],
    });
    expect(outcome).toEqual({ applied: false, reason: "not_found" });
    expect(outcome).not.toHaveProperty("currentState");
    expect(pool.workQueries()).toHaveLength(1);
  });

  it("verifyCas refuses an illegal predecessor even when expectedStates contains it", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([purgedRow()]));
    const outcome = await newStore(pool).verifyCas(ORG_A, ID, {
      verifiedByRef: VERIFIED_BY,
      atISO: T3,
      expectedStates: ["purged"],
    });
    expect(outcome).toEqual({ applied: false, reason: "conflict", currentState: "purged" });
    expect(pool.workQueries()).toHaveLength(1);
  });

  it("beginPurgingCas throws invalid_request for an atISO before the latest record timestamp (rolled back)", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([requestRow({ state: "verified", verified_at: T2 })]));
    await expect(
      newStore(pool).beginPurgingCas(ORG_A, ID, { atISO: T1, expectedStates: ["verified"] }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["atISO"] });
    expect(pool.workQueries()).toHaveLength(1);
    expect(pool.queries.map((q) => q.sql)).toContain("ROLLBACK");
  });

  it("beginPurgingCas applies through the spec UPDATE", async () => {
    const pool = new FakePool();
    pool.enqueue(
      ok([requestRow({ state: "verified", verified_at: T1 })]),
      ok([requestRow({ state: "purging", verified_at: T1, purging_started_at: T2 })]),
    );
    const outcome = await newStore(pool).beginPurgingCas(ORG_A, ID, { atISO: T2, expectedStates: ["verified"] });
    expect(outcome).toMatchObject({ applied: true, record: { state: "purging", purgingStartedAtISO: T2 } });
    const update = pool.workQueries()[1];
    expect(update?.sql).toBe(
      "UPDATE deletion_requests SET state = 'purging', purging_started_at = $3 WHERE id = $1 AND organization_id = $2 AND state = ANY($4::text[]) RETURNING *",
    );
    expect(update?.params).toEqual([ID, ORG_A, T2, ["verified"]]);
  });

  it("rejectCas binds reason_code only when supplied (two pinned SQL shapes)", async () => {
    const pool = new FakePool();
    pool.enqueue(
      ok([requestRow()]),
      ok([requestRow({ state: "rejected", rejected_at: T1, reason_code: "duplicate_record" })]),
      ok([requestRow()]),
      ok([requestRow({ state: "rejected", rejected_at: T1 })]),
    );
    const store = newStore(pool);

    await store.rejectCas(ORG_A, ID, { atISO: T1, reasonCode: "duplicate_record", expectedStates: ["requested"] });
    const withReason = pool.workQueries()[1];
    expect(withReason?.sql).toBe(
      "UPDATE deletion_requests SET state = 'rejected', rejected_at = $3, reason_code = $4 WHERE id = $1 AND organization_id = $2 AND state = ANY($5::text[]) RETURNING *",
    );
    expect(withReason?.params).toEqual([ID, ORG_A, T1, "duplicate_record", ["requested"]]);

    await store.rejectCas(ORG_A, ID, { atISO: T1, expectedStates: ["requested"] });
    const withoutReason = pool.workQueries()[3];
    expect(withoutReason?.sql).toBe(
      "UPDATE deletion_requests SET state = 'rejected', rejected_at = $3 WHERE id = $1 AND organization_id = $2 AND state = ANY($4::text[]) RETURNING *",
    );
    expect(withoutReason?.params).toEqual([ID, ORG_A, T1, ["requested"]]);
  });

  it("placeLegalHoldCas pins pre_hold_state=state, clears released_at, and binds a null hold id when omitted", async () => {
    const holdId = "44444444-4444-4444-8444-444444444444";
    const pool = new FakePool();
    pool.enqueue(
      ok([requestRow({ state: "verified", verified_at: T1 })]),
      ok([
        requestRow({
          state: "legal_hold_paused",
          verified_at: T1,
          legal_hold: true,
          legal_hold_reason: "litigation",
          legal_hold_placed_at: T2,
          pre_hold_state: "verified",
          legal_hold_id: holdId,
        }),
      ]),
      ok([requestRow({ state: "verified", verified_at: T1 })]),
      ok([
        requestRow({
          state: "legal_hold_paused",
          verified_at: T1,
          legal_hold: true,
          legal_hold_reason: "other",
          legal_hold_placed_at: T2,
          pre_hold_state: "verified",
        }),
      ]),
    );
    const store = newStore(pool);

    const applied = await store.placeLegalHoldCas(ORG_A, ID, {
      reasonCode: "litigation",
      legalHoldId: holdId,
      atISO: T2,
      expectedStates: ["verified"],
    });
    expect(applied).toMatchObject({ applied: true, record: { state: "legal_hold_paused", preHoldState: "verified" } });
    const update = pool.workQueries()[1];
    expect(update?.sql).toBe(
      "UPDATE deletion_requests SET state = 'legal_hold_paused', legal_hold = TRUE, legal_hold_reason = $3, legal_hold_placed_at = $4, pre_hold_state = state, legal_hold_id = $5, legal_hold_released_at = NULL WHERE id = $1 AND organization_id = $2 AND state = ANY($6::text[]) RETURNING *",
    );
    expect(update?.params).toEqual([ID, ORG_A, "litigation", T2, holdId, ["verified"]]);

    await store.placeLegalHoldCas(ORG_A, ID, { reasonCode: "other", atISO: T2, expectedStates: ["verified"] });
    expect(pool.workQueries()[3]?.params).toEqual([ID, ORG_A, "other", T2, null, ["verified"]]);
  });

  const pausedRow = (): Record<string, unknown> =>
    requestRow({
      state: "legal_hold_paused",
      verified_at: T1,
      legal_hold: true,
      legal_hold_reason: "litigation",
      legal_hold_placed_at: T2,
      pre_hold_state: "verified",
    });

  it("releaseLegalHoldCas runs the spec single-statement clock arithmetic with the $4 pre-hold guard", async () => {
    const pool = new FakePool();
    pool.enqueue(
      ok([pausedRow()]),
      ok([
        requestRow({
          state: "verified",
          verified_at: T1,
          legal_hold_released_at: T3,
          deadline_at: "2026-12-15T02:00:00.000Z",
          accumulated_hold_ms: "3600000",
        }),
      ]),
    );
    const outcome = await newStore(pool).releaseLegalHoldCas(ORG_A, ID, {
      atISO: T3,
      expectedStates: ["legal_hold_paused"],
      expectedPreHoldState: "verified",
    });
    expect(outcome).toMatchObject({
      applied: true,
      record: { state: "verified", legalHoldReleasedAtISO: T3, accumulatedHoldMs: 3600000 },
    });
    const update = pool.workQueries()[1];
    expect(update?.sql).toContain("SET state = pre_hold_state, legal_hold = FALSE, legal_hold_released_at = $3");
    expect(update?.sql).toContain("deadline_at = deadline_at + ($3::timestamptz - legal_hold_placed_at)");
    expect(update?.sql).toContain("(EXTRACT(EPOCH FROM ($3::timestamptz - legal_hold_placed_at)) * 1000)::bigint");
    expect(update?.sql).toContain("AND state = 'legal_hold_paused' AND ($4::text IS NULL OR pre_hold_state = $4)");
    expect(update?.params).toEqual([ID, ORG_A, T3, "verified"]);
  });

  it("releaseLegalHoldCas binds $4=null without an expected pre-hold state and conflicts on mismatch", async () => {
    const pool = new FakePool();
    pool.enqueue(ok([pausedRow()]), ok([requestRow({ state: "verified", verified_at: T1, legal_hold_released_at: T3 })]));
    const store = newStore(pool);
    await store.releaseLegalHoldCas(ORG_A, ID, { atISO: T3, expectedStates: ["legal_hold_paused"] });
    expect(pool.workQueries()[1]?.params).toEqual([ID, ORG_A, T3, null]);

    const mismatchPool = new FakePool();
    mismatchPool.enqueue(ok([pausedRow()]));
    const outcome = await newStore(mismatchPool).releaseLegalHoldCas(ORG_A, ID, {
      atISO: T3,
      expectedStates: ["legal_hold_paused"],
      expectedPreHoldState: "requested",
    });
    expect(outcome).toEqual({ applied: false, reason: "conflict", currentState: "legal_hold_paused" });
    expect(mismatchPool.workQueries()).toHaveLength(1);
  });

  it("non-CAS wrappers map conflict/not_found outcomes to typed ApiErrors", async () => {
    const conflictPool = new FakePool();
    conflictPool.enqueue(ok([purgedRow()]));
    const conflictError = await newStore(conflictPool)
      .verify(ORG_A, ID, { verifiedByRef: VERIFIED_BY, atISO: T3 })
      .catch((e: unknown) => e);
    expect(conflictError).toBeInstanceOf(ApiError);
    expect(conflictError).toMatchObject({ code: "conflict", fields: ["state"] });

    const missingPool = new FakePool();
    missingPool.enqueue(NO_ROWS);
    const missingError = await newStore(missingPool)
      .beginPurging(ORG_A, ID, { atISO: T1 })
      .catch((e: unknown) => e);
    expect(missingError).toBeInstanceOf(ApiError);
    expect(missingError).toMatchObject({ code: "not_found" });
  });

  it("completePurge (wrapper, no certificate) derives the case digest and binds digests in spec order", async () => {
    const pool = new FakePool();
    pool.enqueue(
      ok([requestRow({ state: "purging", purging_started_at: T1 })]),
      ok([purgedRow()]),
    );
    const outcome = await newStore(pool).completePurge(ORG_A, ID, {
      atISO: T2,
      manifestDigest: MANIFEST,
    });
    expect(outcome.state).toBe("purged");
    const update = pool.workQueries()[1];
    expect(update?.sql).toBe(
      "UPDATE deletion_requests SET state = 'purged', purged_at = $3, case_id_digest = COALESCE(case_id_digest, $4), certificate_digest = $5, manifest_digest = $6 WHERE id = $1 AND organization_id = $2 AND state = ANY($7::text[]) RETURNING *",
    );
    expect(update?.params).toEqual([
      ID,
      ORG_A,
      T2,
      deletionCaseIdDigest(ORG_A, CASE_ID),
      null,
      MANIFEST,
      ["purging"],
    ]);
  });
});

describe("PostgresDeletionRequestStore completePurgeCas certificates", () => {
  const purgingRow = (): Record<string, unknown> =>
    requestRow({ state: "purging", purging_started_at: T1 });

  it("inserts the certificate then updates, in one transaction, with digests bound", async () => {
    const certificate = issueTestCertificate();
    const pool = new FakePool();
    pool.enqueue(ok([purgingRow()]), { rows: [], rowCount: 1 }, ok([purgedRow({
      certificate_digest: deletionCertificateDigest(certificate),
    })]));
    const store = newStore(pool);

    const outcome = await store.completePurgeCas(ORG_A, ID, {
      atISO: T2,
      certificate,
      manifestDigest: MANIFEST,
      certificateDigest: deletionCertificateDigest(certificate),
      expectedStates: ["purging"],
    });

    expect(outcome).toMatchObject({ applied: true, record: { state: "purged" } });
    expect(pool.clients).toBe(1);
    const [preRead, insert, update] = pool.workQueries();
    expect(preRead?.sql).toContain("SELECT * FROM deletion_requests");
    expect(insert?.sql).toBe(
      "INSERT INTO deletion_certificates (request_id, organization_id, case_ref_hash, purged_at, tombstone_digest, certificate_json, certificate_digest) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (request_id) DO NOTHING",
    );
    expect(insert?.params?.slice(0, 5)).toEqual([
      ID,
      ORG_A,
      certificate.caseRefHash,
      T2,
      MANIFEST,
    ]);
    expect(JSON.parse(String(insert?.params?.[5]))).toEqual(certificate);
    expect(insert?.params?.[6]).toBe(deletionCertificateDigest(certificate));
    expect(update?.params).toEqual([
      ID,
      ORG_A,
      T2,
      deletionCaseIdDigest(ORG_A, CASE_ID),
      deletionCertificateDigest(certificate),
      MANIFEST,
      ["purging"],
    ]);
    expect(pool.queries.map((q) => q.sql)).not.toContain("ROLLBACK");
  });

  it("rolls the certificate insert back when the UPDATE loses the race, then re-reads in a fresh transaction", async () => {
    const certificate = issueTestCertificate();
    const pool = new FakePool();
    pool.enqueue(ok([purgingRow()]), { rows: [], rowCount: 1 }, NO_ROWS, ok([purgedRow({
      certificate_digest: deletionCertificateDigest(certificate),
    })]));
    const outcome = await newStore(pool).completePurgeCas(ORG_A, ID, {
      atISO: T2,
      certificate,
      expectedStates: ["purging"],
    });

    expect(outcome).toEqual({ applied: false, reason: "conflict", currentState: "purged" });
    expect(pool.clients).toBe(2);
    const firstTx = pool.queries.filter((q) => q.client === 1).map((q) => q.sql);
    expect(firstTx).toContain("ROLLBACK");
    expect(firstTx).not.toContain("COMMIT");
    const secondTx = pool.queries.filter((q) => q.client === 2).map((q) => q.sql);
    expect(secondTx).toContain("COMMIT");
    expect(pool.releases).toBe(2);
  });

  it("refuses a tampered certificate with invalid_request and issues no writes", async () => {
    const certificate = issueTestCertificate();
    const tampered = { ...certificate, counts: { ...certificate.counts, facts: 9 } };
    const pool = new FakePool();
    pool.enqueue(ok([purgingRow()]));
    await expect(
      newStore(pool).completePurgeCas(ORG_A, ID, { atISO: T2, certificate: tampered, expectedStates: ["purging"] }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["certificate"] });
    expect(pool.workQueries()).toHaveLength(1);
    expect(pool.queries.map((q) => q.sql)).toContain("ROLLBACK");
  });

  it("refuses a certificate bound to another tenant with invalid_request and issues no writes", async () => {
    const foreign = issueTestCertificate({
      orgId: ORG_B,
      caseRefHash: deletionCaseIdDigest(ORG_B, CASE_ID),
    });
    const pool = new FakePool();
    pool.enqueue(ok([purgingRow()]));
    await expect(
      newStore(pool).completePurgeCas(ORG_A, ID, { atISO: T2, certificate: foreign, expectedStates: ["purging"] }),
    ).rejects.toMatchObject({ code: "invalid_request", fields: ["certificate"] });
    expect(pool.workQueries()).toHaveLength(1);
  });
});

describe("PostgresDeletionRequestStore certificate reads", () => {
  it("getCertificate re-verifies signature and record binding on load", async () => {
    const certificate = issueTestCertificate();
    const pool = new FakePool();
    pool.enqueue(
      ok([certificateRow(certificate)]),
      ok([purgedRow({ certificate_digest: deletionCertificateDigest(certificate) })]),
    );
    const loaded = await newStore(pool).getCertificate(ORG_A, ID);
    expect(loaded).toEqual(certificate);
    expect(pool.workQueries()[0]?.sql).toBe(
      "SELECT * FROM deletion_certificates WHERE request_id = $1 AND organization_id = $2",
    );
    expect(pool.workQueries()[0]?.params).toEqual([ID, ORG_A]);
  });

  it("getCertificate returns undefined when no certificate row exists for the tenant", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS);
    await expect(newStore(pool).getCertificate(ORG_A, ID)).resolves.toBeUndefined();
    expect(pool.workQueries()).toHaveLength(1);
  });

  it("getCertificate fails closed on a tampered stored certificate", async () => {
    const certificate = issueTestCertificate();
    const tamperedRow = certificateRow(certificate, {
      certificate_json: JSON.stringify({ ...certificate, counts: { ...certificate.counts, facts: 3 } }),
    });
    const pool = new FakePool();
    pool.enqueue(ok([tamperedRow]));
    const error = await newStore(pool).getCertificate(ORG_A, ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("deletion certificate store is invalid");
  });

  it("listCertificates orders by purged_at/request_id and binds each certificate to its record", async () => {
    const certificate = issueTestCertificate();
    const pool = new FakePool();
    pool.enqueue(
      ok([certificateRow(certificate)]),
      ok([purgedRow({ certificate_digest: deletionCertificateDigest(certificate) })]),
    );
    const loaded = await newStore(pool).listCertificates(ORG_A);
    expect(loaded).toEqual([certificate]);
    expect(pool.workQueries()[0]?.sql).toBe(
      "SELECT * FROM deletion_certificates WHERE organization_id = $1 ORDER BY purged_at ASC, request_id ASC",
    );
    expect(pool.workQueries()[1]?.sql).toBe(
      "SELECT * FROM deletion_requests WHERE organization_id = $1 AND id = ANY($2::text[])",
    );
    expect(pool.workQueries()[1]?.params).toEqual([ORG_A, [ID]]);
  });
});

describe("PostgresDeletionRequestStore claimDueForPurge", () => {
  it("returns [] when due rows are empty, with the exact FOR UPDATE SKIP LOCKED shape", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS);
    const claimed = await newStore(pool).claimDueForPurge([ORG_A]);
    expect(claimed).toEqual([]);
    const claim = pool.workQueries()[0];
    expect(claim?.sql).toBe(
      "SELECT * FROM deletion_requests WHERE organization_id = $1 AND state = ANY($2::text[]) ORDER BY requested_at ASC, id ASC LIMIT $3 FOR UPDATE SKIP LOCKED",
    );
    expect(claim?.params).toEqual([ORG_A, ["verified", "purging"], 100]);
    expect(pool.clients).toBe(1);
    expect(pool.queries.map((q) => q.sql)).toContain("COMMIT");
  });

  it("merges per-tenant claims oldest-first and caps at the global limit", async () => {
    const pool = new FakePool();
    pool.enqueue(
      ok([
        requestRow({ id: ID_B, state: "verified", requested_at: T2 }),
        requestRow({ state: "purging", requested_at: T3 }),
      ]),
      ok([requestRow({ organization_id: ORG_B, state: "verified", requested_at: T1 })]),
    );
    const claimed = await newStore(pool).claimDueForPurge([ORG_A, ORG_B], { limit: 2 });
    expect(claimed.map((r) => r.id)).toEqual([ID, ID_B]);
    expect(pool.clients).toBe(2);
    expect(pool.workQueries().map((q) => q.params)).toEqual([
      [ORG_A, ["verified", "purging"], 2],
      [ORG_B, ["verified", "purging"], 2],
    ]);
  });

  it("passes custom states through and refuses a non-positive limit before touching the pool", async () => {
    const pool = new FakePool();
    pool.enqueue(NO_ROWS);
    await newStore(pool).claimDueForPurge([ORG_A], { states: ["verified"], limit: 5 });
    expect(pool.workQueries()[0]?.params).toEqual([ORG_A, ["verified"], 5]);

    const fresh = new FakePool();
    await expect(newStore(fresh).claimDueForPurge([ORG_A], { limit: 0 })).rejects.toMatchObject({
      code: "invalid_request",
      fields: ["limit"],
    });
    await expect(newStore(fresh).claimDueForPurge([])).resolves.toEqual([]);
    expect(fresh.clients).toBe(0);
  });
});

describe("PostgresDeletionRequestStore schema and wiring", () => {
  it("keeps deploy/db/deletion-requests.sql and the embedded schema identical (parity)", () => {
    const file = readFileSync(new URL("../../../deploy/db/deletion-requests.sql", import.meta.url), "utf8");
    const ddl = file.slice(file.indexOf("CREATE TABLE IF NOT EXISTS deletion_requests")).trim();
    expect(ddl).toBe(DELETION_REQUESTS_POSTGRES_SCHEMA);
    expect(DELETION_REQUESTS_POSTGRES_SCHEMA).toContain("FORCE ROW LEVEL SECURITY");
    expect(DELETION_REQUESTS_POSTGRES_SCHEMA).toContain("current_setting('app.tenant_id', true)");
    expect(DELETION_REQUESTS_POSTGRES_SCHEMA).toContain("deletion_requests_org_case_uidx");
    expect(DELETION_REQUESTS_POSTGRES_SCHEMA).toContain("deletion_requests_due_idx");
    expect(DELETION_REQUESTS_POSTGRES_SCHEMA).toContain("DROP TRIGGER IF EXISTS deletion_certificates_append_only");
  });

  it("applyDeletionRequestsPostgresSchema sends the embedded DDL through pool.query once", async () => {
    const pool = new FakePool();
    await applyDeletionRequestsPostgresSchema(pool);
    expect(pool.queries).toHaveLength(1);
    expect(pool.queries[0]?.sql).toBe(DELETION_REQUESTS_POSTGRES_SCHEMA);
  });

  it("resolveDeletionRequestStore builds the PG store from deletionPostgresPool and rejects combinations", () => {
    const pool = new FakePool() as unknown as PostgresPool;
    expect(resolveDeletionRequestStore({ deletionPostgresPool: pool })).toBeInstanceOf(PostgresDeletionRequestStore);
    const explicit = newStore(new FakePool());
    expect(() =>
      resolveDeletionRequestStore({ deletionStore: explicit, deletionPostgresPool: pool }),
    ).toThrow("Provide either a deletion request store or a Postgres pool, not both");
    expect(() =>
      resolveDeletionRequestStore({
        deletionStoreFile: new URL("file:///tmp/unused-deletion-requests.json"),
        deletionPostgresPool: pool,
      }),
    ).toThrow("Provide either a deletion store file or a Postgres pool, not both");
  });
});
