import {
  AUDIT_LEDGER_GENESIS_HASH,
  hashAuditLedgerEntry,
  ledgerOrganizationId,
  validateAuditLedgerDraft,
  verifyAuditLedgerEntries,
  type AuditLedgerDraft,
  type AuditLedgerEntry,
  type AuditLedgerStore,
  type AuditLedgerVerification,
} from "../audit/audit-ledger.js";
import type { PostgresClient, PostgresPool } from "./postgres-rls-store.js";

/**
 * Postgres audit-ledger backend (SA11): the same per-tenant hash chain as the
 * in-memory/JSON stores, persisted in `audit_ledger_events` with append-only
 * triggers (UPDATE/DELETE refused) and FORCE RLS keyed on the transaction-local
 * `app.tenant_id` GUC (same regime as the case and deletion stores).
 *
 * The constructor runs no DDL and opens no connection; the operator applies
 * `deploy/db/audit-ledger.sql` (mirrored verbatim in
 * `AUDIT_LEDGER_POSTGRES_SCHEMA`) before enabling this backend. Appends take a
 * per-tenant advisory transaction lock, re-verify the stored chain with the
 * shared pure verifier, then insert the next linked row — a tampered chain
 * refuses new rows exactly like the other backends.
 */

export const AUDIT_LEDGER_POSTGRES_SCHEMA = `CREATE TABLE IF NOT EXISTS audit_ledger_events (
  organization_id TEXT NOT NULL CHECK (organization_id = '__unauthenticated__' OR organization_id ~ '^[a-z0-9][a-z0-9_-]{2,127}$'),
  seq BIGINT NOT NULL CHECK (seq >= 1),
  event_id UUID NOT NULL,
  prev_hash TEXT NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash TEXT NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('clinician', 'patient', 'system')),
  actor_id TEXT NOT NULL CHECK (length(actor_id) > 0),
  action TEXT NOT NULL CHECK (action ~ '^[a-z_]{1,64}$'),
  case_id UUID,
  route TEXT,
  at_iso TIMESTAMPTZ NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (organization_id, seq),
  UNIQUE (organization_id, event_id)
);

CREATE INDEX IF NOT EXISTS audit_ledger_events_org_case_idx
  ON audit_ledger_events (organization_id, case_id);

CREATE OR REPLACE FUNCTION sancho_audit_ledger_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit ledger is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_ledger_events_append_only ON audit_ledger_events;
CREATE TRIGGER audit_ledger_events_append_only
BEFORE UPDATE OR DELETE ON audit_ledger_events
FOR EACH ROW EXECUTE FUNCTION sancho_audit_ledger_append_only();

ALTER TABLE audit_ledger_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_ledger_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_ledger_events_tenant_isolation ON audit_ledger_events;
CREATE POLICY audit_ledger_events_tenant_isolation ON audit_ledger_events
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sancho_app') THEN
    GRANT SELECT, INSERT ON audit_ledger_events TO sancho_app;
  END IF;
END;
$$;`;

const SELECT_COLUMNS =
  "organization_id, seq, event_id, prev_hash, hash, actor_type, actor_id, action, case_id, route, at_iso, metadata";
const INSERT_SQL = `INSERT INTO audit_ledger_events (${SELECT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`;
const SELECT_CHAIN_SQL = `SELECT ${SELECT_COLUMNS} FROM audit_ledger_events WHERE organization_id = $1 ORDER BY seq ASC`;

interface LedgerRow {
  readonly organization_id: unknown;
  readonly seq: unknown;
  readonly event_id: unknown;
  readonly prev_hash: unknown;
  readonly hash: unknown;
  readonly actor_type: unknown;
  readonly actor_id: unknown;
  readonly action: unknown;
  readonly case_id: unknown;
  readonly route: unknown;
  readonly at_iso: unknown;
  readonly metadata: unknown;
}

function invalidRow(): Error {
  return new Error("audit ledger row is invalid");
}

function metadataObject(value: unknown): Record<string, number | boolean> {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      throw invalidRow();
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw invalidRow();
  const out: Record<string, number | boolean> = {};
  for (const [key, item] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof item !== "number" && typeof item !== "boolean") throw invalidRow();
    out[key] = item;
  }
  return out;
}

function rowToEntry(row: LedgerRow): AuditLedgerEntry {
  const seq = typeof row.seq === "string" ? Number(row.seq) : row.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) throw invalidRow();
  if (typeof row.organization_id !== "string") throw invalidRow();
  if (typeof row.event_id !== "string") throw invalidRow();
  if (typeof row.prev_hash !== "string" || typeof row.hash !== "string") throw invalidRow();
  if (row.actor_type !== "clinician" && row.actor_type !== "patient" && row.actor_type !== "system") {
    throw invalidRow();
  }
  if (typeof row.actor_id !== "string" || typeof row.action !== "string") throw invalidRow();
  if (row.case_id !== null && typeof row.case_id !== "string") throw invalidRow();
  if (row.route !== null && typeof row.route !== "string") throw invalidRow();
  let atISO: string;
  if (row.at_iso instanceof Date) {
    if (Number.isNaN(row.at_iso.getTime())) throw invalidRow();
    atISO = row.at_iso.toISOString();
  } else if (typeof row.at_iso === "string" && !Number.isNaN(Date.parse(row.at_iso))) {
    atISO = new Date(row.at_iso).toISOString();
  } else {
    throw invalidRow();
  }
  const metadata = metadataObject(row.metadata);
  return {
    seq,
    organizationId: row.organization_id,
    eventId: row.event_id,
    prevHash: row.prev_hash,
    hash: row.hash,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    ...(row.case_id === null ? {} : { caseId: row.case_id }),
    ...(row.route === null ? {} : { route: row.route }),
    atISO,
    metadata,
  };
}

function invalidDraft(): Error {
  return new Error("audit ledger entry is invalid");
}

export class PostgresAuditLedgerStore implements AuditLedgerStore {
  private readonly pool: PostgresPool;

  constructor(pool: PostgresPool) {
    this.pool = pool;
  }

  private async withTenant<T>(organizationId: string, work: (client: PostgresClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async chain(client: PostgresClient, organizationId: string): Promise<AuditLedgerEntry[]> {
    const result = await client.query<LedgerRow>(SELECT_CHAIN_SQL, [organizationId]);
    return result.rows.map(rowToEntry);
  }

  async append(draft: AuditLedgerDraft): Promise<AuditLedgerEntry> {
    const organizationId = ledgerOrganizationId(draft.organizationId);
    return this.withTenant(organizationId, async (client) => {
      validateAuditLedgerDraft(draft, organizationId);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [organizationId]);
      const existing = await this.chain(client, organizationId);
      if (!verifyAuditLedgerEntries(existing, organizationId).ok) {
        throw new Error("audit ledger chain is broken");
      }
      if (existing.some((entry) => entry.eventId === draft.eventId)) {
        throw invalidDraft();
      }
      const head = existing[existing.length - 1];
      const body: Omit<AuditLedgerEntry, "hash"> = {
        seq: existing.length + 1,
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
      await client.query(INSERT_SQL, [
        entry.organizationId,
        entry.seq,
        entry.eventId,
        entry.prevHash,
        entry.hash,
        entry.actorType,
        entry.actorId,
        entry.action,
        entry.caseId ?? null,
        entry.route ?? null,
        entry.atISO,
        JSON.stringify(entry.metadata),
      ]);
      return structuredClone(entry);
    });
  }

  async entriesFor(organizationId: string): Promise<readonly AuditLedgerEntry[]> {
    return this.withTenant(organizationId, async (client) =>
      (await this.chain(client, organizationId)).map((entry) => structuredClone(entry)),
    );
  }

  async verify(organizationId: string): Promise<AuditLedgerVerification> {
    return this.withTenant(organizationId, async (client) =>
      verifyAuditLedgerEntries(await this.chain(client, organizationId), organizationId),
    );
  }
}

/** Applies the embedded DDL through the pool (operator/test helper; boot runs no DDL). */
export async function applyAuditLedgerPostgresSchema(pool: PostgresPool): Promise<void> {
  await pool.query(AUDIT_LEDGER_POSTGRES_SCHEMA);
}
