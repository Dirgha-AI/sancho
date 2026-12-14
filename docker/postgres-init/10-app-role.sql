-- Restricted application role for the sovereign deployment.
--
-- Runs in the postgres image's docker-entrypoint-initdb.d AFTER 01-schema.sql
-- (which applies apps/api/src/store/postgres-schema.sql as the admin/owner
-- role), on FIRST init of a fresh data volume only. It creates the login role
-- the API connects as (`sancho_app` in SANCHO_DATABASE_URL):
--
--   NOSUPERUSER NOBYPASSRLS LOGIN
--
-- so the API can never run DDL or escalate its own privileges: the role gets
-- DML on all tables (no DDL — the schema is applied by the owner at init, or
-- later by the operator migration tooling as the owner) and USAGE/SELECT on
-- sequences. Tenant isolation is database-enforced (X14): the schema ships
-- FORCE ROW LEVEL SECURITY policies keyed on the app.tenant_id GUC for the
-- case tables (and the deletion register has its own), so this role only
-- ever sees the asserted tenant's rows. The one exception is tenant
-- discovery before any GUC is asserted, which runs through the schema's
-- sancho_case_* SECURITY DEFINER lookup functions (metadata only, never
-- case payloads); EXECUTE on those is granted below and revoked from
-- PUBLIC by the schema.
--
-- Requires psql: \getenv below is a psql meta-command, not SQL.
--
-- The password comes from the POSTGRES_APP_PASSWORD environment variable,
-- which the postgres service must define fail-closed
-- (${POSTGRES_APP_PASSWORD:?} in docker-compose.sovereign.yml refuses to
-- start the service when it is unset). The guard below repeats that check
-- inside SQL so running this file directly without the variable also fails
-- closed instead of creating a role with an empty password. No password
-- value is committed in this file. Use a URL-safe password (no `@`, `:`,
-- `/`, `?`, `#`): compose interpolates it verbatim into
-- postgres://sancho_app:<password>@sancho-postgres:5432/<db>.
--
-- Existing volumes: the entrypoint only runs init scripts on an empty data
-- directory. For a volume created before this file existed, create the role
-- by running the statements below as the admin role (psql with
-- POSTGRES_APP_PASSWORD exported), or re-create the volume.

\getenv pg_app_password POSTGRES_APP_PASSWORD

-- Fail closed on an empty/unset password (division by zero aborts the script
-- under the entrypoint's ON_ERROR_STOP; the CASE branch is only evaluated
-- when the password is empty).
SELECT CASE WHEN :'pg_app_password' <> '' THEN 1 ELSE 1 / 0 END AS pg_app_password_guard;

CREATE ROLE sancho_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'pg_app_password';

GRANT USAGE ON SCHEMA public TO sancho_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sancho_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sancho_app;
-- Tenant-discovery lookups (X14; created by 01-schema.sql as the owner).
GRANT EXECUTE ON FUNCTION sancho_case_organization(uuid) TO sancho_app;
GRANT EXECUTE ON FUNCTION sancho_case_subject(uuid) TO sancho_app;
GRANT EXECUTE ON FUNCTION sancho_case_tombstone(uuid) TO sancho_app;
GRANT EXECUTE ON FUNCTION sancho_case_organizations() TO sancho_app;
