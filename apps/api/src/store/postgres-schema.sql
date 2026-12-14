-- Standalone schema for CASE_STORE=postgres (applied by the postgres
-- image init scripts as the owner role on a fresh volume; the API itself
-- runs no DDL at boot). Mirrors POSTGRES_RLS_SCHEMA in postgres-rls-store.ts
-- minus the ALTER ... ENABLE ROW LEVEL SECURITY lines: this base defines
-- no RLS policies, and enabling RLS without policies would deny the
-- restricted sancho_app role all access. Tenant isolation on this base is
-- enforced by the store's organization_id-scoped queries (plus the
-- app.current_tenant_id setting the store transactionally applies);
-- embedders who need database-enforced RLS add their own policies.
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
