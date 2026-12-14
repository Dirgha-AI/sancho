#!/usr/bin/env bash
# pg-drill.sh — disposable PostgreSQL backup/restore drill (sovereign subset).
#
# Runbook: docs/ops/backup.md, section "Postgres drill (pg-drill)".
# Synthetic data only, on a throwaway postgres:16-alpine container bound to
# loopback. Never point this at a real database: it drops and recreates its
# database (whose name must contain "test") inside its own container.
#
# Usage:
#   bash scripts/ops/pg-drill.sh                 # dry-run (default): print plan only
#   bash scripts/ops/pg-drill.sh --dry-run       # same, explicit
#   SANCHO_PG_DRILL_ALLOW_LIVE=1 SANCHO_PG_DRILL_PASSWORD=... \
#   SANCHO_PG_DRILL_APP_PASSWORD=... bash scripts/ops/pg-drill.sh --live
#
# Dry-run is the default and writes nothing: no container, no workdir, no
# docker calls. Live mode requires --live AND SANCHO_PG_DRILL_ALLOW_LIVE=1
# (fail closed) plus operator-supplied disposable passwords — there are no
# password defaults in this port. Password values are never printed.
#
# Non-secret overrides: SANCHO_PG_DRILL_CONTAINER, SANCHO_PG_DRILL_PORT,
# SANCHO_PG_DRILL_DB (default sancho_drill_test), SANCHO_PG_DRILL_USER,
# SANCHO_PG_DRILL_APP_ROLE, SANCHO_PG_DRILL_DIR (workdir override).
# SANCHO_PG_DRILL_KEEP=1 keeps the container and workdir on exit for
# debugging (clean up manually).
#
# Flow (live): start container -> pg-migrate schema -> restricted RLS role ->
# seed synthetic cases+consents -> pg_dump (-Fc) -> DROP/CREATE database ->
# pg_restore -> verify (decrypt, RLS isolation probe, consent-ledger
# same-transaction outcome, receipt chain verify). Trap cleanup removes the
# container and workdir unless SANCHO_PG_DRILL_KEEP=1. Artifacts
# (seed.json, receipts.json, backup.dump) stay inside the workdir; only
# basenames are reported.
set -eu

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

DRY_RUN=1
LIVE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --live) LIVE=1; DRY_RUN=0 ;;
    *) echo "pg-drill: unknown argument \"$arg\" (expected --dry-run or --live)" >&2; exit 1 ;;
  esac
done

PG_CONTAINER="${SANCHO_PG_DRILL_CONTAINER:-sancho-drill-pg-$$}"
PG_PORT="${SANCHO_PG_DRILL_PORT:-55432}"
PG_DB="${SANCHO_PG_DRILL_DB:-sancho_drill_test}"
PG_USER="${SANCHO_PG_DRILL_USER:-postgres}"
APP_ROLE="${SANCHO_PG_DRILL_APP_ROLE:-sancho_drill_app}"
PG_DRILL_KEEP="${SANCHO_PG_DRILL_KEEP:-0}"

# Same non-test refusal as the live PG tests / pg-migrate (case-insensitive).
lower_db="$(printf '%s' "$PG_DB" | tr '[:upper:]' '[:lower:]')"
case "$lower_db" in
  *test*) ;;
  *)
    echo "pg-drill: refusing database \"$PG_DB\" (name must contain \"test\"); this drill drops and recreates its database" >&2
    exit 1
    ;;
esac

# Identifiers interpolated into SQL below must be plain [A-Za-z0-9_-].
for ident in "$PG_CONTAINER" "$PG_DB" "$PG_USER" "$APP_ROLE"; do
  case "$ident" in
    *[!A-Za-z0-9_-]*|"")
      echo "pg-drill: unsafe identifier \"$ident\" (allowed: letters, digits, underscore, dash)" >&2
      exit 1
      ;;
  esac
done
case "$PG_PORT" in
  *[!0-9]*|"")
    echo "pg-drill: SANCHO_PG_DRILL_PORT must be numeric" >&2
    exit 1
    ;;
esac

if [ "$LIVE" = "1" ]; then
  if [ "${SANCHO_PG_DRILL_ALLOW_LIVE:-}" != "1" ]; then
    echo "pg-drill: refusing live run without SANCHO_PG_DRILL_ALLOW_LIVE=1 (dry-run is the default; it writes nothing)" >&2
    exit 1
  fi
  # Disposable passwords are operator-supplied; no defaults in this port.
  : "${SANCHO_PG_DRILL_PASSWORD:?pg-drill: SANCHO_PG_DRILL_PASSWORD is required for a live run (disposable value only)}"
  : "${SANCHO_PG_DRILL_APP_PASSWORD:?pg-drill: SANCHO_PG_DRILL_APP_PASSWORD is required for a live run (disposable value only)}"
  case "${SANCHO_PG_DRILL_PASSWORD}${SANCHO_PG_DRILL_APP_PASSWORD}" in
    *"'"*|*\\*)
      echo "pg-drill: passwords must not contain quotes or backslashes (they are interpolated into a SQL literal)" >&2
      exit 1
      ;;
  esac
fi

print_plan() {
  echo "pg-drill dry-run plan (writes nothing, starts nothing):"
  echo "  1. start disposable postgres:16-alpine container $PG_CONTAINER on loopback port $PG_PORT, database $PG_DB"
  echo "  2. apply schema via scripts/pg-migrate.mjs on the owner connection (app role never runs DDL)"
  echo "  3. create restricted NOSUPERUSER NOBYPASSRLS role $APP_ROLE with table/sequence grants"
  echo "  4. seed synthetic cases + consents into the drill workdir (seed.json, receipts.json; basenames only)"
  echo "  5. pg_dump -Fc, drop/recreate database $PG_DB, pg_restore into the fresh database"
  echo "  6. probe PASS/FAIL: RLS isolation (restricted role as other tenant sees 0 cases / 0 consent events)"
  echo "  7. probe PASS/FAIL: consent-ledger same-transaction outcome (chain verifies; events match stored consents)"
  echo "  8. probe PASS/FAIL: receipt chain verify (linkage + hash recompute; signatures not checked)"
  echo "  9. decrypt checks through the built store (markers present decrypted, absent in raw column)"
  echo "  probe SQL (tenant bound as \$1 in a transaction-local setting; kept in sync with PG_DRILL_PROBES in lib.mjs):"
  echo "    SELECT set_config('app.tenant_id', \$1, true);; SELECT count(*)::int AS n FROM cases WHERE organization_id = \$1"
  echo "    SELECT count(*)::int AS n FROM consent_events WHERE org_id = \$1"
  echo "    SELECT record_json FROM consent_events WHERE org_id = \$1 ORDER BY seq ASC;; SELECT granted FROM consents WHERE case_id = \$1"
  echo "    SELECT record_json::text AS t FROM cases WHERE id = \$1 (raw-column marker absence)"
  echo "dry-run: no files written, no container started"
}

if [ "$DRY_RUN" = "1" ]; then
  print_plan
  exit 0
fi

export DRILL_SUFFIX="$(date +%s)-$$"
if [ -n "${SANCHO_PG_DRILL_DIR:-}" ]; then
  DRILL_DIR="$SANCHO_PG_DRILL_DIR"
  mkdir -p "$DRILL_DIR"
else
  DRILL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sancho-pg-drill.XXXXXX")"
fi

cleanup() {
  if [ "$PG_DRILL_KEEP" = "1" ]; then
    echo "pg-drill: SANCHO_PG_DRILL_KEEP=1 — leaving container $PG_CONTAINER and workdir $(basename "$DRILL_DIR") in place"
    return 0
  fi
  docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$DRILL_DIR"
  echo "cleanup: removed container $PG_CONTAINER and workdir $(basename "$DRILL_DIR")"
}
trap cleanup EXIT

echo "== pg-drill container=$PG_CONTAINER port=$PG_PORT db=$PG_DB workdir=$(basename "$DRILL_DIR")"

head -c 32 /dev/urandom > "$DRILL_DIR/dev-kms.key"
chmod 600 "$DRILL_DIR/dev-kms.key"
export SANCHO_DEV_KMS_KEY_FILE="$DRILL_DIR/dev-kms.key"
export SANCHO_DATABASE_URL="postgres://${PG_USER}:${SANCHO_PG_DRILL_PASSWORD}@127.0.0.1:${PG_PORT}/${PG_DB}"
export SANCHO_DRILL_APP_URL="postgres://${APP_ROLE}:${SANCHO_PG_DRILL_APP_PASSWORD}@127.0.0.1:${PG_PORT}/${PG_DB}"
export SANCHO_PG_DRILL_DIR="$DRILL_DIR"
export SANCHO_PG_DRILL_RECEIPTS="$DRILL_DIR/receipts.json"

echo "== starting disposable postgres:16-alpine"
docker run -d --name "$PG_CONTAINER" \
  -e POSTGRES_PASSWORD="$SANCHO_PG_DRILL_PASSWORD" \
  -e POSTGRES_DB="$PG_DB" \
  -p "127.0.0.1:${PG_PORT}:5432" \
  postgres:16-alpine >/dev/null

ready=0
for _ in $(seq 1 60); do
  if docker exec "$PG_CONTAINER" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" != "1" ]; then
  echo "pg-drill: postgres did not become ready in 120s" >&2
  exit 1
fi
echo "== postgres ready"

if [ ! -f apps/api/dist/consent-backfill.js ]; then
  echo "== installing dependencies and building core + api dist (first live run only)"
  npm install --no-audit --no-fund
  npm run build -w packages/core
  npm run build -w apps/api
fi

echo "== applying schema via scripts/pg-migrate.mjs (owner connection)"
node scripts/pg-migrate.mjs

echo "== creating restricted RLS application role $APP_ROLE"
docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE $APP_ROLE LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$SANCHO_PG_DRILL_APP_PASSWORD'" \
  -c "GRANT USAGE ON SCHEMA public TO $APP_ROLE" \
  -c "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO $APP_ROLE" \
  -c "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO $APP_ROLE" \
  -c "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'sancho_case_organization' AND pronargs = 1) THEN GRANT EXECUTE ON FUNCTION sancho_case_organization(uuid) TO $APP_ROLE; END IF; IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'sancho_case_subject' AND pronargs = 1) THEN GRANT EXECUTE ON FUNCTION sancho_case_subject(uuid) TO $APP_ROLE; END IF; IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'sancho_case_tombstone' AND pronargs = 1) THEN GRANT EXECUTE ON FUNCTION sancho_case_tombstone(uuid) TO $APP_ROLE; END IF; IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'sancho_case_organizations' AND pronargs = 0) THEN GRANT EXECUTE ON FUNCTION sancho_case_organizations() TO $APP_ROLE; END IF; END \$\$;" >/dev/null
echo "== restricted role ready (grants are part of the backup)"

echo "== seeding synthetic cases + consents"
node scripts/ops/seed-synthetic.mjs

echo "== pg_dump (custom format)"
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$DRILL_DIR/backup.dump"
dump_bytes="$(stat -c%s "$DRILL_DIR/backup.dump")"
echo "== backup.dump bytes=$dump_bytes"

echo "== dropping and recreating database $PG_DB (cluster roles survive; objects do not)"
docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE $PG_DB" \
  -c "CREATE DATABASE $PG_DB" >/dev/null

echo "== pg_restore into the fresh database"
docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$PG_DB" < "$DRILL_DIR/backup.dump"
echo "== restore exited 0"

echo "== verifying restored database"
node scripts/ops/verify-synthetic.mjs

echo "PG DRILL PASS"
