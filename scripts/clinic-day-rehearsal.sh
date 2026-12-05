#!/usr/bin/env bash
# Clinic-day rehearsal (sancho-M7-pilot-rehearsal).
#
# One scripted clinic day in a clean, air-gapped Node container: offline install,
# boot, three synthetic patients, a clinician signature verified by a separate
# process, the FHIR store port, a fake-provider call, backup/restore and a
# network audit. Every step is timed and asserted by
# scripts/clinic-day-rehearsal.mjs; the transcript lands in <work>/out/.
#
# This replaces the shallow health-only smoke in
# scripts/clinic-box-container-smoke.sh:25, which only booted the box and read
# /v1/health once. The M2b ad-hoc server smoke is the reference for the offline
# npm cache and the low-disk boot refusal.
#
# Usage:
#   bash scripts/clinic-day-rehearsal.sh            # full day, network disabled
#   CLINIC_REHEARSAL_NET=bridge bash scripts/...    # first run on a cold npm cache
#   CLINIC_REHEARSAL_SKIP_INSTALL=1 bash scripts/...  # reuse node_modules
#
# The npm cache must hold the exact pinned tarballs for `--offline`. Prime it
# once with `npm ci --ignore-scripts` in the checkout, then run this script.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-run}"

WORK="${CLINIC_REHEARSAL_WORK:-$ROOT/.rehearsal-work}"
IMAGE="${CLINIC_SMOKE_IMAGE:-node:24-bookworm-slim}"
NPM_CACHE="${CLINIC_REHEARSAL_NPM_CACHE:-$HOME/.npm}"
MEMORY="${CLINIC_REHEARSAL_MEMORY:-4g}"
NETWORK="${CLINIC_REHEARSAL_NET:-internal}"
ADMIN_ID="${CLINIC_ADMIN_ID:-dr-rehearsal}"
ADMIN_PASSWORD="${CLINIC_ADMIN_PASSWORD:-synthetic-rehearsal-password}"
INTERNAL_NET="sancho-rehearsal-internal"
CREATED_NET=0

if [ "$MODE" = "inner" ]; then
  set -x
  mkdir -p /out
  exec > >(tee /out/day.log) 2>&1

  if [ "${CLINIC_REHEARSAL_SKIP_INSTALL:-0}" != "1" ] || [ ! -d /work/node_modules ]; then
    echo "rehearsal: copying the checkout into the container work dir"
    find /work -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    tar -C /src \
      --exclude=.git --exclude=node_modules --exclude=dist --exclude=.clinic \
      --exclude=.rehearsal-work -cf - . | tar -C /work -xf -
    echo "rehearsal: offline npm ci"
    (cd /work && npm ci --offline --ignore-scripts --no-audit --no-fund \
      --cache /npmcache --logs-max=0)
  fi

  cd /work
  echo "rehearsal: building the API and web app"
  npm run build

  echo "rehearsal: installing the clinic box"
  find /box -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  bash ./scripts/clinic-box.sh install --no-start --skip-build --dir /box \
    --admin-id "$ADMIN_ID" --admin-name "Dr Rehearsal" \
    --admin-password "$ADMIN_PASSWORD" | tee /out/install.log

  echo "rehearsal: doctor before the day"
  node apps/api/dist/clinic/cli.js doctor --dir /box

  echo "rehearsal: the clinic day"
  CLINIC_DIR=/box OUT_DIR=/out INSTALL_LOG=/out/install.log \
    CLINIC_ADMIN_ID="$ADMIN_ID" CLINIC_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
    node scripts/clinic-day-rehearsal.mjs
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "clinic-day-rehearsal: docker is required" >&2
  exit 1
fi
if [ ! -d "$NPM_CACHE/_cacache" ]; then
  echo "clinic-day-rehearsal: npm cache not found at $NPM_CACHE (prime it with npm ci)" >&2
  exit 1
fi

mkdir -p "$WORK/src" "$WORK/out" "$WORK/box"
rm -rf "$WORK/out"/*
find "$WORK/box" -mindepth 1 -maxdepth 1 -exec rm -rf {} +

if [ "$NETWORK" = "internal" ]; then
  if ! docker network inspect "$INTERNAL_NET" >/dev/null 2>&1; then
    docker network create --internal "$INTERNAL_NET" >/dev/null
    CREATED_NET=1
  fi
  NETWORK="$INTERNAL_NET"
  EXPECT_LAN=1
else
  EXPECT_LAN=0
fi

cleanup() {
  if [ "$CREATED_NET" = "1" ]; then
    docker network rm "$INTERNAL_NET" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "rehearsal: image=$IMAGE network=$NETWORK memory=$MEMORY"
echo "rehearsal: work=$WORK"

set +e
docker run --rm \
  --network "$NETWORK" \
  --memory "$MEMORY" \
  --memory-swap "$MEMORY" \
  -v "$ROOT:/src:ro" \
  -v "$WORK/src:/work" \
  -v "$WORK/box:/box" \
  -v "$WORK/out:/out" \
  -v "$NPM_CACHE:/npmcache:ro" \
  -e CLINIC_REHEARSAL_SKIP_INSTALL="${CLINIC_REHEARSAL_SKIP_INSTALL:-0}" \
  -e CLINIC_ADMIN_ID="$ADMIN_ID" \
  -e CLINIC_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  -e INSTALL_LOG=/out/install.log \
  -e OUT_DIR=/out \
  -e REHEARSAL_EXPECT_LAN="$EXPECT_LAN" \
  "$IMAGE" bash /src/scripts/clinic-day-rehearsal.sh inner
status=$?
set -e

echo
if [ -f "$WORK/out/clinic-day.tsv" ]; then
  echo "rehearsal: steps (id, result, seconds, name, evidence)"
  cat "$WORK/out/clinic-day.tsv"
else
  echo "rehearsal: no step transcript was written; see $WORK/out/day.log" >&2
fi
exit "$status"
