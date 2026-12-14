-- Standalone schema for CASE_STORE=postgres (applied by the postgres
-- image init scripts as the owner role on a fresh volume, or by the
-- operator with psql on an existing volume; the API itself runs no DDL
-- at boot). Mirrored verbatim in POSTGRES_RLS_SCHEMA
-- (apps/api/src/store/postgres-rls-store.ts); a parity test pins both.
--
-- Tenant isolation is database-enforced (X14): every case table has
-- ENABLE + FORCE ROW LEVEL SECURITY with a tenant-isolation policy keyed
-- on the transaction-local app.tenant_id GUC — the SAME GUC name the
-- deletion register (deploy/db/deletion-requests.sql) sets, unified here
-- from the case store's older app.current_tenant_id. Child tables
-- (prescriptions/audit_events/provenance/consents/receipts) carry no
-- organization_id of their own, so their policies join through cases.
-- The restricted app role is NOSUPERUSER NOBYPASSRLS (see
-- docker/postgres-init/10-app-role.sql), so FORCE binds it.
--
-- Tenant discovery: a few store reads must resolve a case's tenant
-- BEFORE any tenant is asserted (organizationFor/subjectFor/
-- tombstoneFor/organizationIds, and the tombstone-retirement check in
-- upsert). Those go through the sancho_case_* SECURITY DEFINER lookup
-- functions at the end of this file instead of direct table reads. They
-- return metadata only (organisation, subject binding, tombstone stub,
-- organisation list) — never case record_json. They rely on the
-- function OWNER bypassing RLS (superuser or BYPASSRLS): apply this
-- schema as the postgres superuser/owner exactly like the sovereign
-- init scripts do. EXECUTE is revoked from PUBLIC; the grant below
-- covers a pre-existing sancho_app role, docker/postgres-init/
-- 10-app-role.sql grants it on fresh boots, and embedders with a
-- differently-named app role grant it themselves.
--
-- Deploy atomically: apply this schema and the matching code together.
-- The policies key on app.tenant_id only, so code still setting the old
-- app.current_tenant_id GUC would be denied every row. Re-applying this
-- file is idempotent (IF NOT EXISTS / DROP POLICY IF EXISTS /
-- CREATE OR REPLACE).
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
