import { randomUUID } from "node:crypto";
import { CaseRecord, ConsentRecord, OrganizationId, type AuditEvent, type Prescription } from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import {
  approvalReceiptValidFor,
  type ApprovalReceiptTrustOptions,
} from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";
import {
  appendApprovalToRecord,
  consentRecordMatches,
  mediaBlobIds,
  mergeCaseRecord,
  parseCaseTombstoneStub,
  type CaseListFilter,
  type CaseListPage,
  type CaseStoreOptions,
  type CaseStore,
  type CaseTombstoneStub,
  type ConsentCheckOptions,
  type TombstoneCaseInput,
  type TombstoneCaseResult,
  type TombstoneShreddedCounts,
} from "./case-store.js";

export interface PostgresQueryResult<R = Record<string, unknown>> {
  readonly rows: readonly R[];
  readonly rowCount: number;
}

export interface PostgresClient {
  query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PostgresQueryResult<R>>;
  release(): void;
}

export interface PostgresPool {
  connect(): Promise<PostgresClient>;
  query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PostgresQueryResult<R>>;
}

/**
 * Case-store DDL (X14): tenant-isolation policies + FORCE ROW LEVEL SECURITY
 * on every case table, keyed on the unified transaction-local `app.tenant_id`
 * GUC — the same name the deletion register sets (this replaces the store's
 * older `app.current_tenant_id` / policy-less regime, whose ENABLE-WITHOUT-
 * POLICIES form denied the restricted role every row). Child tables join
 * through `cases` (they carry no organization_id). Tenant discovery before
 * any GUC is asserted goes through the `sancho_case_*` SECURITY DEFINER
 * lookup functions (metadata only, never record_json; EXECUTE revoked from
 * PUBLIC, granted to the app role by the schema/role grants). Mirrored
 * verbatim in `postgres-schema.sql`; a parity test pins both copies. The
 * constructor runs no DDL — the operator applies the schema as the owner
 * (superuser/BYPASSRLS, like the sovereign init scripts) atomically with
 * this code.
 */
export const POSTGRES_RLS_SCHEMA = `
CREATE TABLE IF NOT EXISTS cases (
  id UUID PRIMARY KEY,
  organization_id TEXT NOT NULL CHECK (organization_id ~ '^[a-z0-9][a-z0-9_-]{2,127}$'),
  subject_id TEXT,
  record_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  clinician_status TEXT NOT NULL CHECK (clinician_status IN ('draft', 'needs_review', 'approved')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE cases ADD COLUMN IF NOT EXISTS subject_id TEXT;

CREATE INDEX IF NOT EXISTS cases_created_at_idx ON cases (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS cases_organization_idx ON cases (organization_id);
CREATE INDEX IF NOT EXISTS cases_subject_idx ON cases (organization_id, subject_id);
CREATE INDEX IF NOT EXISTS cases_status_idx ON cases (organization_id, clinician_status, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS prescriptions (
  case_id UUID NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  id UUID NOT NULL,
  record_json JSONB NOT NULL,
  PRIMARY KEY (case_id, id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  case_id UUID NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  id UUID NOT NULL,
  record_json JSONB NOT NULL,
  PRIMARY KEY (case_id, id)
);

CREATE TABLE IF NOT EXISTS provenance (
  id BIGSERIAL PRIMARY KEY,
  case_id UUID NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  record_json JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS provenance_case_idx ON provenance (case_id, id);

CREATE TABLE IF NOT EXISTS consents (
  case_id UUID NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('microphone', 'camera', 'cloud_processing')),
  granted BOOLEAN NOT NULL,
  record_json JSONB NOT NULL,
  PRIMARY KEY (case_id, id)
);

CREATE INDEX IF NOT EXISTS consents_lookup_idx ON consents (id, kind, granted);

CREATE TABLE IF NOT EXISTS receipts (
  case_id UUID PRIMARY KEY REFERENCES cases (id) ON DELETE CASCADE,
  record_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS case_tombstones (
  case_id UUID PRIMARY KEY,
  organization_id TEXT,
  stub_json JSONB NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL
);

CREATE OR REPLACE FUNCTION sancho_reject_append_only_update()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'append-only records cannot be updated';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS prescriptions_append_only ON prescriptions;
CREATE TRIGGER prescriptions_append_only
BEFORE UPDATE ON prescriptions
FOR EACH ROW EXECUTE FUNCTION sancho_reject_append_only_update();

DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events;
CREATE TRIGGER audit_events_append_only
BEFORE UPDATE ON audit_events
FOR EACH ROW EXECUTE FUNCTION sancho_reject_append_only_update();

-- Row Level Security (X14): ENABLE + FORCE with tenant-isolation
-- policies keyed on the unified app.tenant_id GUC.
ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE cases FORCE ROW LEVEL SECURITY;
ALTER TABLE prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE prescriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE provenance ENABLE ROW LEVEL SECURITY;
ALTER TABLE provenance FORCE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents FORCE ROW LEVEL SECURITY;
ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE case_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE case_tombstones FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cases_tenant_isolation ON cases;
CREATE POLICY cases_tenant_isolation ON cases
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS prescriptions_tenant_isolation ON prescriptions;
CREATE POLICY prescriptions_tenant_isolation ON prescriptions
  USING (EXISTS (SELECT 1 FROM cases c WHERE c.id = prescriptions.case_id AND c.organization_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM cases c WHERE c.id = prescriptions.case_id AND c.organization_id = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS audit_events_tenant_isolation ON audit_events;
CREATE POLICY audit_events_tenant_isolation ON audit_events
  USING (EXISTS (SELECT 1 FROM cases c WHERE c.id = audit_events.case_id AND c.organization_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM cases c WHERE c.id = audit_events.case_id AND c.organization_id = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS provenance_tenant_isolation ON provenance;
CREATE POLICY provenance_tenant_isolation ON provenance
  USING (EXISTS (SELECT 1 FROM cases c WHERE c.id = provenance.case_id AND c.organization_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM cases c WHERE c.id = provenance.case_id AND c.organization_id = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS consents_tenant_isolation ON consents;
CREATE POLICY consents_tenant_isolation ON consents
  USING (EXISTS (SELECT 1 FROM cases c WHERE c.id = consents.case_id AND c.organization_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM cases c WHERE c.id = consents.case_id AND c.organization_id = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS receipts_tenant_isolation ON receipts;
CREATE POLICY receipts_tenant_isolation ON receipts
  USING (EXISTS (SELECT 1 FROM cases c WHERE c.id = receipts.case_id AND c.organization_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM cases c WHERE c.id = receipts.case_id AND c.organization_id = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS case_tombstones_tenant_isolation ON case_tombstones;
CREATE POLICY case_tombstones_tenant_isolation ON case_tombstones
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));

-- Tenant-discovery lookup functions (see header). SECURITY DEFINER so
-- the app role can resolve a case's tenant or tombstone before
-- asserting any app.tenant_id; metadata only, never record_json.
CREATE OR REPLACE FUNCTION sancho_case_organization(p_case_id uuid)
RETURNS text AS $$
DECLARE
  v_organization text;
BEGIN
  SELECT c.organization_id INTO v_organization FROM cases c WHERE c.id = p_case_id;
  IF v_organization IS NOT NULL THEN
    RETURN v_organization;
  END IF;
  SELECT t.organization_id INTO v_organization FROM case_tombstones t WHERE t.case_id = p_case_id;
  RETURN v_organization;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public;

CREATE OR REPLACE FUNCTION sancho_case_subject(p_case_id uuid)
RETURNS text AS $$
DECLARE
  v_subject text;
BEGIN
  SELECT c.subject_id INTO v_subject FROM cases c WHERE c.id = p_case_id;
  RETURN v_subject;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public;

CREATE OR REPLACE FUNCTION sancho_case_tombstone(p_case_id uuid)
RETURNS TABLE (case_id uuid, organization_id text, stub_json jsonb, deleted_at timestamptz) AS $$
BEGIN
  RETURN QUERY
    SELECT t.case_id, t.organization_id, t.stub_json, t.deleted_at
    FROM case_tombstones t
    WHERE t.case_id = p_case_id;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public;

CREATE OR REPLACE FUNCTION sancho_case_organizations()
RETURNS SETOF text AS $$
BEGIN
  RETURN QUERY
    SELECT org.organization_id FROM (
      SELECT c.organization_id FROM cases c WHERE c.organization_id IS NOT NULL
      UNION
      SELECT t.organization_id FROM case_tombstones t WHERE t.organization_id IS NOT NULL
    ) AS org;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public;

REVOKE EXECUTE ON FUNCTION sancho_case_organization(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION sancho_case_subject(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION sancho_case_tombstone(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION sancho_case_organizations() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sancho_app') THEN
    GRANT EXECUTE ON FUNCTION sancho_case_organization(uuid) TO sancho_app;
    GRANT EXECUTE ON FUNCTION sancho_case_subject(uuid) TO sancho_app;
    GRANT EXECUTE ON FUNCTION sancho_case_tombstone(uuid) TO sancho_app;
    GRANT EXECUTE ON FUNCTION sancho_case_organizations() TO sancho_app;
  END IF;
END;
$$;
`.trim();

/** Applies the embedded X14 DDL through a pool (operator/first-boot use; env-gated live tests). */
export async function applyPostgresRlsSchema(pool: PostgresPool): Promise<void> {
  await pool.query(POSTGRES_RLS_SCHEMA);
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

function invalidDatabase(): Error {
  return new Error("case store database is invalid");
}

/**
 * Parses one tombstone side row strictly: a valid minimal stub for this case id whose
 * denormalised organisation/deletion columns agree with it. Anything else fails closed.
 */
function storedTombstone(row: { case_id: unknown; organization_id?: unknown; stub_json: unknown; deleted_at?: unknown } | undefined): CaseTombstoneStub | undefined {
  if (row === undefined) return undefined;
  if (typeof row.case_id !== "string") throw invalidDatabase();
  const raw = typeof row.stub_json === "string" ? JSON.parse(row.stub_json) as unknown : row.stub_json;
  const stub = parseCaseTombstoneStub(raw);
  if (stub === undefined || stub.caseId !== row.case_id) throw invalidDatabase();
  if (row.organization_id !== undefined && row.organization_id !== null) {
    if (typeof row.organization_id !== "string" || row.organization_id !== stub.organizationId) {
      throw invalidDatabase();
    }
  }
  // `deleted_at` is not compared: TIMESTAMPTZ round-trips through the driver may
  // normalise the text form, while the stub JSON carries the exact instant.
  return stub;
}

export class PostgresRlsCaseStore implements CaseStore {
  private readonly receiptTrust: ApprovalReceiptTrustOptions;

  constructor(
    private readonly pool: PostgresPool,
    options: CaseStoreOptions = {},
  ) {
    this.receiptTrust = options.receiptTrust ?? {};
  }

  /**
   * X3 readiness probe: insert a throwaway probe row under a probe tenant GUC
   * and roll the transaction back, proving the database accepts writes (and
   * that RLS policies admit writes for a properly-scoped tenant) while leaving
   * contents unchanged. Resolves false instead of throwing.
   */
  async probeWritable(): Promise<boolean> {
    let client: PostgresClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", ["sancho-readiness-probe"]);
      await client.query(
        "INSERT INTO cases (id, organization_id, record_json, created_at, clinician_status) VALUES ($1, $2, $3, CURRENT_TIMESTAMP, 'draft')",
        [randomUUID(), "sancho-readiness-probe", "{}"],
      );
      await client.query("ROLLBACK");
      return true;
    } catch {
      try {
        await client?.query("ROLLBACK");
      } catch {
        // Preserve the original failure as `false`.
      }
      return false;
    } finally {
      client?.release();
    }
  }

  /**
   * One tenant transaction under the unified X14 GUC regime: `BEGIN` →
   * transaction-local `app.tenant_id` (the same GUC the deletion register
   * sets) → work → `COMMIT`. A missing/blank tenant asserts the empty GUC,
   * which the FORCE RLS policies admit for no row — tenant-scoped work
   * through this helper therefore fails closed instead of leaking across
   * tenants. Tenant-less discovery reads never use this helper; they go
   * through the `sancho_case_*` lookup functions (see organizationFor).
   */
  private async withTenant<T>(tenantId: string | undefined, work: (client: PostgresClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (tenantId !== undefined && tenantId.trim().length > 0) {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      } else {
        await client.query("SELECT set_config('app.tenant_id', '', true)");
      }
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

  async get(id: string, organizationId?: string): Promise<CaseRecord | undefined> {
    // Unscoped reads (the routes authorize tenant access before calling)
    // resolve the owning tenant via the discovery lookup, then read inside
    // that tenant's RLS scope — never under the empty GUC.
    const tenantId =
      organizationId !== undefined && organizationId.trim().length > 0
        ? organizationId
        : await this.organizationFor(id);
    if (tenantId === undefined) return undefined;
    return this.withTenant(tenantId, async (client) => {
      const res = await client.query<{ record_json: string | object; organization_id: string }>(
        "SELECT record_json, organization_id FROM cases WHERE id = $1",
        [id],
      );
      if (res.rows.length === 0) return undefined;
      const row = res.rows[0];
      if (!row) return undefined;
      const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
      return CaseRecord.parse(raw);
    });
  }

  async list(filter: CaseListFilter): Promise<CaseListPage> {
    // Tenant-scoped lists (every route caller) run under that tenant's
    // app.tenant_id. An unscoped list asserts the empty GUC and returns no
    // rows under FORCE RLS; cross-tenant enumeration goes through
    // organizationIds() plus per-tenant lists (deletion-replay does this).
    return this.withTenant(filter.organizationId, async (client) => {
      const conditions: string[] = [];
      const params: unknown[] = [];
      let paramIndex = 1;

      if (filter.organizationId !== undefined && filter.organizationId.trim().length > 0) {
        conditions.push(`organization_id = $${paramIndex++}`);
        params.push(filter.organizationId);
      } else if (!filter.includeUnowned) {
        conditions.push("organization_id IS NOT NULL");
      }

      if (filter.status !== undefined) {
        conditions.push(`clinician_status = $${paramIndex++}`);
        params.push(filter.status);
      }

      if (filter.subjectId !== undefined) {
        conditions.push(`subject_id = $${paramIndex++}`);
        params.push(filter.subjectId);
      }

      if (filter.cursor !== undefined) {
        const parts = filter.cursor.split("|");
        if (parts.length === 2 && parts[0] && parts[1]) {
          conditions.push(`(created_at, id) < ($${paramIndex++}, $${paramIndex++})`);
          params.push(parts[0], parts[1]);
        }
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      params.push(filter.limit + 1);
      const limitParam = `$${paramIndex}`;

      const sql = `
        SELECT record_json, created_at, id
        FROM cases
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT ${limitParam}
      `;

      const res = await client.query<{ record_json: string | object; created_at: string; id: string }>(sql, params);
      const items: CaseRecord[] = [];
      const rows = res.rows.slice(0, filter.limit);

      for (const row of rows) {
        const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
        items.push(CaseRecord.parse(raw));
      }

      let nextCursor: string | undefined;
      if (res.rows.length > filter.limit) {
        const last = rows[rows.length - 1];
        if (last) {
          nextCursor = `${last.created_at}|${last.id}`;
        }
      }

      return { items, nextCursor };
    });
  }

  async upsert(
    record: CaseRecord,
    organizationId?: string,
    subjectId?: string,
  ): Promise<{ readonly created: boolean }> {
    const org = organizationId ? OrganizationId.parse(organizationId) : undefined;
    return this.withTenant(org, async (client) => {
      // A tombstoned id is retired forever: re-upserting it can never resurrect
      // the case — in ANY tenant, so the check goes through the definer lookup
      // (a tenant-scoped read would hide another tenant's tombstone).
      const tombstoneRes = await client.query<{ case_id: string; organization_id: string | null; stub_json: string | object }>(
        "SELECT case_id, organization_id, stub_json, deleted_at FROM sancho_case_tombstone($1)",
        [record.id],
      );
      if (tombstoneRes.rows.length > 0) {
        storedTombstone(tombstoneRes.rows[0]);
        throw new ApiError("conflict");
      }
      const existingRes = await client.query<{ record_json: string | object; organization_id: string }>(
        "SELECT record_json, organization_id FROM cases WHERE id = $1 FOR UPDATE",
        [record.id],
      );

      if (existingRes.rows.length > 0) {
        const row = existingRes.rows[0];
        if (!row) throw new ApiError("not_found");
        if (org !== undefined && row.organization_id !== org) {
          throw new ApiError("tenant_access_denied");
        }
        const existingRaw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
        const existing = CaseRecord.parse(existingRaw);
        const merged = mergeCaseRecord(existing, record);

        await client.query(
          "UPDATE cases SET record_json = $1, clinician_status = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3",
          [JSON.stringify(merged), merged.clinicianStatus, record.id],
        );
        return { created: false };
      }

      if (org === undefined) {
        throw new ApiError("tenant_context_required");
      }

      // Subject binding is written only on insert, in the creating transaction; the update branch never touches it.
      await client.query(
        `INSERT INTO cases (id, organization_id, record_json, created_at, clinician_status, subject_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [record.id, org, JSON.stringify(record), record.createdAtISO, record.clinicianStatus, subjectId ?? null],
      );

      for (const rx of record.prescriptions) {
        await client.query(
          "INSERT INTO prescriptions (case_id, id, record_json) VALUES ($1, $2, $3)",
          [record.id, rx.id, JSON.stringify(rx)],
        );
      }

      for (const ev of record.auditEvents) {
        await client.query(
          "INSERT INTO audit_events (case_id, id, record_json) VALUES ($1, $2, $3)",
          [record.id, ev.id, JSON.stringify(ev)],
        );
      }

      return { created: true };
    });
  }

  /**
   * Tenant discovery (X14): resolved through the SECURITY DEFINER lookup
   * functions, because under FORCE RLS no tenant-scoped read can run before
   * the tenant is known. The functions return metadata only (a tombstone
   * still resolves its organisation so the deletion register can route by
   * tenant); callers remain responsible for authorizing the resolved tenant.
   */
  async organizationFor(id: string): Promise<string | undefined> {
    const res = await this.pool.query<{ organization_id: string | null }>(
      "SELECT sancho_case_organization($1) AS organization_id",
      [id],
    );
    return res.rows[0]?.organization_id ?? undefined;
  }

  async organizationIds(): Promise<readonly string[]> {
    const res = await this.pool.query<{ organization_id: string | null }>(
      "SELECT sancho_case_organizations() AS organization_id",
    );
    const organizations = new Set<string>();
    for (const row of res.rows) {
      if (typeof row.organization_id !== "string" || row.organization_id.length === 0) throw invalidDatabase();
      organizations.add(row.organization_id);
    }
    return [...organizations].sort();
  }

  async subjectFor(id: string): Promise<string | undefined> {
    const res = await this.pool.query<{ subject_id: string | null }>(
      "SELECT sancho_case_subject($1) AS subject_id",
      [id],
    );
    return res.rows[0]?.subject_id ?? undefined;
  }

  async appendAudit(id: string, event: AuditEvent): Promise<void> {
    const org = await this.organizationFor(id);
    await this.withTenant(org, async (client) => {
      const res = await client.query<{ record_json: string | object }>(
        "SELECT record_json FROM cases WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (res.rows.length === 0) throw new ApiError("not_found");
      const row = res.rows[0];
      if (!row) throw new ApiError("not_found");
      const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
      const current = CaseRecord.parse(raw);
      const updated = appendApprovalToRecord(current, undefined, event);

      await client.query(
        "UPDATE cases SET record_json = $1 WHERE id = $2",
        [JSON.stringify(updated), id],
      );
      await client.query(
        "INSERT INTO audit_events (case_id, id, record_json) VALUES ($1, $2, $3)",
        [id, event.id, JSON.stringify(event)],
      );
    });
  }

  async approve(id: string, prescription: Prescription, event: AuditEvent, receipt?: SignedReceiptType): Promise<void> {
    if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription, this.receiptTrust)) {
      throw new ApiError("conflict", ["receipt"]);
    }
    const org = await this.organizationFor(id);
    await this.withTenant(org, async (client) => {
      const res = await client.query<{ record_json: string | object }>(
        "SELECT record_json FROM cases WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (res.rows.length === 0) throw new ApiError("not_found");
      const row = res.rows[0];
      if (!row) throw new ApiError("not_found");
      const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
      const current = CaseRecord.parse(raw);
      const updated: CaseRecord = {
        ...appendApprovalToRecord(current, prescription, event),
        clinicianStatus: "approved",
      };

      await client.query(
        "UPDATE cases SET record_json = $1, clinician_status = 'approved', updated_at = CURRENT_TIMESTAMP WHERE id = $2",
        [JSON.stringify(updated), id],
      );
      await client.query(
        `INSERT INTO prescriptions (case_id, id, record_json) VALUES ($1, $2, $3)
         ON CONFLICT (case_id, id) DO NOTHING`,
        [id, prescription.id, JSON.stringify(prescription)],
      );
      await client.query(
        "INSERT INTO audit_events (case_id, id, record_json) VALUES ($1, $2, $3)",
        [id, event.id, JSON.stringify(event)],
      );
      if (receipt !== undefined) {
        await client.query(
          `INSERT INTO receipts (case_id, record_json) VALUES ($1, $2)
           ON CONFLICT (case_id) DO UPDATE SET record_json = EXCLUDED.record_json`,
          [id, JSON.stringify(receipt)],
        );
      }
    });
  }

  async receiptFor(id: string): Promise<SignedReceiptType | undefined> {
    const org = await this.organizationFor(id);
    if (org === undefined) return undefined;
    return this.withTenant(org, async (client) => {
      const res = await client.query<{ record_json: string | object }>(
        "SELECT record_json FROM receipts WHERE case_id = $1",
        [id],
      );
      if (res.rows.length === 0) return undefined;
      const row = res.rows[0];
      if (!row) return undefined;
      const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
      const receipt = SignedReceipt.parse(raw);
      const caseRes = await client.query<{ record_json: string | object }>(
        "SELECT record_json, organization_id FROM cases WHERE id = $1",
        [id],
      );
      const caseRow = caseRes.rows[0];
      if (!caseRow) throw new Error("case store database is invalid");
      const caseRaw = typeof caseRow.record_json === "string" ? JSON.parse(caseRow.record_json) : caseRow.record_json;
      const record = CaseRecord.parse(caseRaw);
      if (!record.prescriptions.some((item) => approvalReceiptValidFor(receipt, id, item, this.receiptTrust))) {
        throw new Error("case store database is invalid");
      }
      return receipt;
    });
  }

  async appendProvenance(id: string, entry: Provenance): Promise<void> {
    const org = await this.organizationFor(id);
    await this.withTenant(org, async (client) => {
      const exists = await client.query("SELECT 1 FROM cases WHERE id = $1", [id]);
      if (exists.rows.length === 0) throw new ApiError("not_found");
      await client.query(
        "INSERT INTO provenance (case_id, record_json) VALUES ($1, $2)",
        [id, JSON.stringify(entry)],
      );
    });
  }

  async provenanceFor(id: string): Promise<readonly Provenance[]> {
    const org = await this.organizationFor(id);
    return this.withTenant(org, async (client) => {
      const res = await client.query<{ record_json: string | object }>(
        "SELECT record_json FROM provenance WHERE case_id = $1 ORDER BY id ASC",
        [id],
      );
      return res.rows.map((r) => (typeof r.record_json === "string" ? JSON.parse(r.record_json) : r.record_json) as Provenance);
    });
  }

  async delete(id: string): Promise<void> {
    const org = await this.organizationFor(id);
    await this.withTenant(org, async (client) => {
      const res = await client.query("DELETE FROM cases WHERE id = $1 RETURNING id", [id]);
      const tombstone = await client.query(
        "DELETE FROM case_tombstones WHERE case_id = $1 RETURNING case_id",
        [id],
      );
      if (res.rowCount === 0 && tombstone.rowCount === 0) throw new ApiError("not_found");
    });
  }

  async tombstoneFor(id: string): Promise<CaseTombstoneStub | undefined> {
    const res = await this.pool.query<{ case_id: string; organization_id: string | null; stub_json: string | object }>(
      "SELECT case_id, organization_id, stub_json, deleted_at FROM sancho_case_tombstone($1)",
      [id],
    );
    const row = res.rows[0];
    if (row === undefined) return undefined;
    return structuredClone(storedTombstone(row) as CaseTombstoneStub);
  }

  async tombstoneCase(id: string, input: TombstoneCaseInput): Promise<TombstoneCaseResult> {
    const org = await this.organizationFor(id);
    return this.withTenant(org, async (client) => {
      const tombstoneRes = await client.query<{ case_id: string; organization_id: string | null; stub_json: string | object }>(
        "SELECT case_id, organization_id, stub_json, deleted_at FROM sancho_case_tombstone($1)",
        [id],
      );
      const existingTombstone =
        tombstoneRes.rows[0] === undefined ? undefined : storedTombstone(tombstoneRes.rows[0]);
      if (existingTombstone !== undefined) {
        // Idempotent: the stub (and its single case_deleted entry) is returned unchanged.
        return {
          stub: structuredClone(existingTombstone),
          alreadyTombstoned: true,
          shredded: { ...ZERO_SHREDDED },
        };
      }
      const res = await client.query<{ record_json: string | object; organization_id: string }>(
        "SELECT record_json, organization_id FROM cases WHERE id = $1 FOR UPDATE",
        [id],
      );
      const row = res.rows[0];
      if (row === undefined) throw new ApiError("not_found");
      const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
      const record = CaseRecord.parse(raw);
      if (typeof row.organization_id !== "string" || row.organization_id.length === 0) throw invalidDatabase();
      const organizationId = row.organization_id;
      const countRes = await client.query<{ count: number | string }>(
        "SELECT COUNT(*)::int AS count FROM provenance WHERE case_id = $1",
        [id],
      );
      const provenanceEntries = Number(countRes.rows[0]?.count);
      if (!Number.isSafeInteger(provenanceEntries) || provenanceEntries < 0) throw invalidDatabase();
      const receiptRes = await client.query(
        "SELECT 1 AS present FROM receipts WHERE case_id = $1",
        [id],
      );
      const shredded: TombstoneShreddedCounts = {
        facts: record.facts.length,
        answers: record.answers.length,
        ocrCandidates: record.ocrCandidates.length,
        prescriptions: record.prescriptions.length,
        consents: record.consents.length,
        auditEvents: record.auditEvents.length,
        provenanceEntries,
        mediaBlobs: mediaBlobIds(record).size,
        receiptPresent: receiptRes.rows.length > 0,
      };
      const stub: CaseTombstoneStub = {
        caseId: id,
        organizationId,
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
      // Shred every child row explicitly (the case row delete cascades as backstop), then retire
      // the id behind its stub in the same transaction.
      for (const table of ["prescriptions", "audit_events", "provenance", "consents", "receipts"] as const) {
        await client.query(`DELETE FROM ${table} WHERE case_id = $1`, [id]);
      }
      await client.query("DELETE FROM cases WHERE id = $1 RETURNING id", [id]);
      await client.query(
        "INSERT INTO case_tombstones (case_id, organization_id, stub_json, deleted_at) VALUES ($1, $2, $3, $4)",
        [id, organizationId, JSON.stringify(stub), input.deletedAtISO],
      );
      return { stub: structuredClone(stub), alreadyTombstoned: false, shredded };
    });
  }

  async hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
    options: ConsentCheckOptions = {},
  ): Promise<boolean> {
    // Tenant-less callers (demo-tenant mode) resolve the tenant from the
    // bound case when one is given; with neither, the empty GUC admits no
    // consents row under FORCE RLS — fail closed.
    const tenantId =
      organizationId !== undefined && organizationId.trim().length > 0
        ? organizationId
        : options.caseId !== undefined
          ? await this.organizationFor(options.caseId)
          : undefined;
    return this.withTenant(tenantId, async (client) => {
      const params: unknown[] = [consentId, kind];
      let caseFilter = "";
      if (options.caseId !== undefined) {
        caseFilter = " AND case_id = $3";
        params.push(options.caseId);
      }
      const res = await client.query<{ granted: boolean; record_json?: unknown }>(
        `SELECT granted, record_json FROM consents WHERE id = $1 AND kind = $2${caseFilter}`,
        params,
      );
      return res.rows.some((row) => {
        if (!row.granted) return false;
        // Rows written by older code may carry no usable record_json; fall back to the granted column.
        if (row.record_json === undefined || row.record_json === null) return true;
        const raw = typeof row.record_json === "string" ? JSON.parse(row.record_json) : row.record_json;
        const consent = ConsentRecord.safeParse(raw);
        return consent.success ? consentRecordMatches(consent.data, kind, options) : Boolean(row.granted);
      });
    });
  }

  hasCloudConsent(consentId: string, organizationId?: string, options: ConsentCheckOptions = {}): Promise<boolean> {
    return this.hasConsent(consentId, "cloud_processing", organizationId, options);
  }
}
