import { randomUUID } from "node:crypto";
import { CaseRecord, ConsentRecord, OrganizationId, type AuditEvent, type Prescription } from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import { approvalReceiptValidFor } from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";
import {
  appendApprovalToRecord,
  consentRecordMatches,
  mergeCaseRecord,
  type CaseListFilter,
  type CaseListPage,
  type CaseStore,
  type ConsentCheckOptions,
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

  -- Row Level Security policies
  ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
  ALTER TABLE prescriptions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
  ALTER TABLE provenance ENABLE ROW LEVEL SECURITY;
  ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
  ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
`;

export class PostgresRlsCaseStore implements CaseStore {
  constructor(private readonly pool: PostgresPool) {}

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
      await client.query("SET LOCAL app.current_tenant_id = $1", ["sancho-readiness-probe"]);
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

  private async withTenant<T>(tenantId: string | undefined, work: (client: PostgresClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (tenantId !== undefined && tenantId.trim().length > 0) {
        await client.query("SET LOCAL app.current_tenant_id = $1", [tenantId]);
      } else {
        await client.query("SET LOCAL app.current_tenant_id = ''");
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
    return this.withTenant(organizationId, async (client) => {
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

  async organizationFor(id: string): Promise<string | undefined> {
    const res = await this.pool.query<{ organization_id: string }>(
      "SELECT organization_id FROM cases WHERE id = $1",
      [id],
    );
    return res.rows[0]?.organization_id;
  }

  async subjectFor(id: string): Promise<string | undefined> {
    const res = await this.pool.query<{ subject_id: string | null }>(
      "SELECT subject_id FROM cases WHERE id = $1",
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
    if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription)) {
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
      if (!record.prescriptions.some((item) => approvalReceiptValidFor(receipt, id, item))) {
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
      if (res.rowCount === 0) throw new ApiError("not_found");
    });
  }

  async hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
    options: ConsentCheckOptions = {},
  ): Promise<boolean> {
    return this.withTenant(organizationId, async (client) => {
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
