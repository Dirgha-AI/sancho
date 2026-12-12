#!/usr/bin/env bash
# sovereign-rehearsal.sh — sovereign ops rehearsal SKELETON (sovereign subset).
#
# Runbook: docs/ops/backup.md, section "Sovereign rehearsal (skeleton)".
#
# This is the T7.6 conditional item reduced to its honest skeleton: ONE
# command that orchestrates the four host-side checks already in this subset
# and prints PASS/FAIL per stage. It is NOT the full end-to-end rehearsal
# (schema-as-owner -> boot-as-app-role -> synthetic grant/withdraw over HTTP
# -> restart survival -> 401/cross-tenant negatives): that rewrite is
# deferred to its E5-T3 decision in the port plan and is not implemented
# here. This script itself never starts a container in any mode.
#
# Usage:
#   bash scripts/ops/sovereign-rehearsal.sh            # dry-run (default)
#   bash scripts/ops/sovereign-rehearsal.sh --dry-run  # same, explicit
#   SANCHO_REHEARSAL_ALLOW_LIVE=1 \
#     bash scripts/ops/sovereign-rehearsal.sh --live
#
# Stages, in order:
#   1. compose-config     `docker compose -f docker-compose.sovereign.yml
#                         config -q` — renders (discards) the config; never
#                         `up`. The rendered output is never printed: on
#                         success it is discarded, on failure only compose's
#                         var-naming error is shown. This stage supplies NO
#                         secrets: the required env (POSTGRES_PASSWORD,
#                         POSTGRES_APP_PASSWORD, AUTH_JWT_SECRET, WEB_ORIGIN)
#                         must come from the operator/CI environment, so a
#                         bare checkout honestly FAILs here (fail closed).
#                         If docker compose is unavailable the stage SKIPs
#                         with that reason instead of guessing.
#   2. pg-drill           dry: `bash scripts/ops/pg-drill.sh --dry-run`.
#                         live: delegated to `pg-drill.sh --live`, which
#                         manages its own disposable container under its own
#                         gate (SANCHO_PG_DRILL_ALLOW_LIVE=1 + passwords).
#   3. backup             `node scripts/ops/backup.mjs --db $SANCHO_BACKUP_DB`
#                         (dry adds --dry-run; live delegates the plaintext
#                         acknowledgement gate to backup.mjs). Optional
#                         --artifacts $SANCHO_BACKUP_ARTIFACTS pass-through.
#   4. deletion-evidence  `deletion-evidence.mjs tombstone` dry-run in dry
#                         mode (out = $SANCHO_DELETION_OUT, else a temp path
#                         that is never created); live mode really writes the
#                         tombstone and therefore requires SANCHO_DELETION_OUT.
#
# Gating: dry-run is the default and starts nothing. --live without
# SANCHO_REHEARSAL_ALLOW_LIVE=1 refuses before any stage runs. In dry mode
# the three live-capable stages (pg-drill, backup, deletion-evidence) are
# reported SKIP with that reason; compose-config has no separate live form
# (config render only, never `up`). Stage env inputs are the existing
# SANCHO_* passthroughs named above — values are never printed by this
# script, and a missing required input is a FAIL naming the variable.
#
# Output/exit: one PASS/FAIL/SKIP line per stage (failed stages print their
# captured output indented), then a summary. Exit 0 only when no stage
# FAILed (skips allowed and counted); exit 1 on any FAIL or refusal.
# `set -e` is deliberately not used: a failed stage must not abort the
# remaining stages — the summary is the verdict.
set -u

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

MODE="dry"
for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE="dry" ;;
    --live) MODE="live" ;;
    *) echo "sovereign-rehearsal: unknown argument \"$arg\" (expected --dry-run or --live)" >&2; exit 1 ;;
  esac
done

if [ "$MODE" = "live" ] && [ "${SANCHO_REHEARSAL_ALLOW_LIVE:-}" != "1" ]; then
  echo "sovereign-rehearsal: refusing live run without SANCHO_REHEARSAL_ALLOW_LIVE=1 (dry-run is the default; it starts nothing)" >&2
  exit 1
fi

PASSED=0
FAILED=0
SKIPPED=0

report() {
  # $1 = PASS|FAIL|SKIP, $2 = stage label, $3 = detail (may be empty-ish)
  case "$1" in
    PASS) PASSED=$((PASSED + 1)) ;;
    FAIL) FAILED=$((FAILED + 1)) ;;
    SKIP) SKIPPED=$((SKIPPED + 1)) ;;
  esac
  echo "$1 $2 $3"
}

# run_stage <label> <pass-detail> <command...>
# Captures combined output; prints it indented only on failure.
run_stage() {
  label="$1"; detail="$2"; shift 2
  if output="$("$@" 2>&1)"; then
    report PASS "$label" "$detail"
  else
    report FAIL "$label" "$detail"
    printf '%s\n' "$output" | sed 's/^/    /'
  fi
}

echo "sovereign-rehearsal: mode=$MODE (this script starts no containers itself)"

# --- Stage 1: compose config (render only; output discarded on success) --
if [ ! -f docker-compose.sovereign.yml ]; then
  report FAIL "compose-config" "(docker-compose.sovereign.yml missing)"
elif ! command -v docker >/dev/null 2>&1; then
  report SKIP "compose-config" "(docker not available on this host; config not rendered)"
else
  run_stage "compose-config" "(docker compose config -q; required env must be set by the operator/CI)" \
    docker compose -f docker-compose.sovereign.yml config -q
fi

# --- Stage 2: PG drill -----------------------------------------------------
if [ "$MODE" = "live" ]; then
  run_stage "pg-drill" "(live: delegated to pg-drill.sh --live under its own SANCHO_PG_DRILL_ALLOW_LIVE gate)" \
    bash scripts/ops/pg-drill.sh --live
else
  run_stage "pg-drill" "(dry-run: bash scripts/ops/pg-drill.sh --dry-run)" \
    bash scripts/ops/pg-drill.sh --dry-run
fi

# --- Stage 3: backup --------------------------------------------------------
if [ -z "${SANCHO_BACKUP_DB:-}" ]; then
  report FAIL "backup" "(SANCHO_BACKUP_DB unset — set it to a synthetic db file to run this stage)"
else
  backup_cmd=(node scripts/ops/backup.mjs --db "$SANCHO_BACKUP_DB")
  if [ -n "${SANCHO_BACKUP_ARTIFACTS:-}" ]; then
    backup_cmd+=(--artifacts "$SANCHO_BACKUP_ARTIFACTS")
  fi
  if [ "$MODE" = "live" ]; then
    run_stage "backup" "(live: delegated to backup.mjs under its SANCHO_BACKUP_ALLOW_PLAINTEXT gate)" "${backup_cmd[@]}"
  else
    run_stage "backup" "(dry-run: backup.mjs --dry-run)" "${backup_cmd[@]}" --dry-run
  fi
fi

# --- Stage 4: deletion evidence ---------------------------------------------
if [ -z "${SANCHO_DELETION_TARGET:-}" ]; then
  report FAIL "deletion-evidence" "(SANCHO_DELETION_TARGET unset — set it to a synthetic target to run this stage)"
elif [ "$MODE" = "live" ]; then
  if [ -z "${SANCHO_DELETION_OUT:-}" ]; then
    report FAIL "deletion-evidence" "(live: SANCHO_DELETION_OUT unset — a live tombstone writes there, so this script refuses to guess a path)"
  else
    run_stage "deletion-evidence" "(live: tombstone written to SANCHO_DELETION_OUT)" \
      node scripts/ops/deletion-evidence.mjs tombstone \
        --target "$SANCHO_DELETION_TARGET" \
        --reason "sovereign rehearsal" \
        --out "$SANCHO_DELETION_OUT"
  fi
else
  deletion_out="${SANCHO_DELETION_OUT:-${TMPDIR:-/tmp}/sancho-rehearsal-tombstone-$$.json}"
  run_stage "deletion-evidence" "(dry-run: tombstone --dry-run; nothing written)" \
    node scripts/ops/deletion-evidence.mjs tombstone \
      --target "$SANCHO_DELETION_TARGET" \
      --reason "sovereign rehearsal dry-run" \
      --out "$deletion_out" \
      --dry-run
fi

# --- Live stages are skipped-with-reason unless explicitly gated live ------
if [ "$MODE" = "dry" ]; then
  for stage in pg-drill backup deletion-evidence; do
    report SKIP "$stage-live" "(skipped: live stage requires --live and SANCHO_REHEARSAL_ALLOW_LIVE=1; full T7.6 rehearsal deferred — see docs/ops/backup.md)"
  done
fi

echo "rehearsal: $PASSED passed, $FAILED failed, $SKIPPED skipped (mode=$MODE)"
if [ "$FAILED" -gt 0 ]; then
  echo "rehearsal: FAIL" >&2
  exit 1
fi
echo "rehearsal: PASS"
