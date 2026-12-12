-- E5-T4 PR5: deletion-request register (Postgres).
-- Idempotent DDL: safe to re-apply. Apply as the schema owner BEFORE booting
-- code that sets the app.tenant_id GUC (FORCE RLS + policies below deploy
-- atomically with PostgresDeletionRequestStore; see
-- apps/api/src/store/postgres-deletion-request-store.ts).
-- CREATE TABLE IF NOT EXISTS covers fresh installs only (same convention as
-- apps/api/src/store/postgres-schema.sql); reshaping a pre-existing table is
-- operator migration work. The append-only helper function is CREATE OR
-- REPLACE (identical to postgres-schema.sql) so this file stands alone.
-- Mirrored verbatim in DELETION_REQUESTS_POSTGRES_SCHEMA; parity test pins both.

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
