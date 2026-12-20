-- SA11 durable tamper-evident audit ledger (Postgres).
-- Idempotent DDL: safe to re-apply. Apply as the schema owner BEFORE booting
-- code with SANCHO_AUDIT_LEDGER_STORE=postgres. Mirrors verbatim
-- AUDIT_LEDGER_POSTGRES_SCHEMA in
-- apps/api/src/store/postgres-audit-ledger-store.ts; a parity test pins both.
--
-- One per-tenant hash chain: seq from 1, prev_hash linking to the previous
-- row (genesis 64 zeros), hash covering every field via the shared governance
-- digest. UPDATE and DELETE are refused by trigger (append-only); FORCE RLS
-- keys on the transaction-local app.tenant_id GUC (same regime as the case
-- and deletion stores). The pre-auth sentinel partition
-- '__unauthenticated__' is allowed for authn_failed rows.

CREATE TABLE IF NOT EXISTS audit_ledger_events (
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
$$;
