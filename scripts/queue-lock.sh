#!/usr/bin/env bash
# Sancho autonomous-queue lock (X20): flock + PID + heartbeat.
#
# Replaces the bare `mkdir /run/sancho-queue.lock` lock. A detached holder
# process owns an flock on ${LOCK_DIR}.flock for the whole run and writes
#   $LOCK_DIR/owner.pid  holder PID (the flock owner)
#   $LOCK_DIR/started    UTC start time (kept for the pre-X20 heartbeat
#                        supervisor, which reads this exact path)
#   $LOCK_DIR/heartbeat  touched by the worker via `heartbeat` at each
#                        major step; the holder exits (releasing the flock
#                        and removing the lock dir) when it goes stale
#   $LOCK_DIR/token      per-acquire token the holder writes back, so a
#                        racing second acquirer can tell winner from loser
#
# Usage (worker prompt contract):
#   scripts/queue-lock.sh acquire    exit 0 = held, 75 = locked (exit run)
#   scripts/queue-lock.sh heartbeat  touch heartbeat; call before each
#                                    long step (gates, CI poll) and at
#                                    least every STALE seconds
#   scripts/queue-lock.sh release    stop holder, remove lock dir
#   scripts/queue-lock.sh status     state/pid/started/heartbeat age;
#                                    exit 0 locked, 1 free, 2 stale/legacy
#
# A lock whose heartbeat is older than SANCHO_QUEUE_LOCK_STALE_SECONDS
# (default 1800 = 30 min) is stale: the holder exits by itself when the
# worker dies, and `acquire` may reclaim a vanished holder's leftover dir.
# A pre-X20 mkdir-only lock dir (started, no owner.pid) is honoured as
# locked while fresh so old and new workers never overlap in transition.
#
# Env overrides (operator/test paths and timings only, never secrets):
#   SANCHO_QUEUE_LOCK_DIR                     default /run/sancho-queue.lock
#   SANCHO_QUEUE_LOCK_FILE                    default ${LOCK_DIR}.flock
#   SANCHO_QUEUE_LOCK_STALE_SECONDS           default 1800
#   SANCHO_QUEUE_LOCK_HOLDER_INTERVAL_SECONDS default 60
set -u

SELF=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/$(basename -- "$0")
LOCK_DIR=${SANCHO_QUEUE_LOCK_DIR:-/run/sancho-queue.lock}
LOCK_FILE=${SANCHO_QUEUE_LOCK_FILE:-${LOCK_DIR}.flock}
STALE_SECONDS=${SANCHO_QUEUE_LOCK_STALE_SECONDS:-1800}
INTERVAL_SECONDS=${SANCHO_QUEUE_LOCK_HOLDER_INTERVAL_SECONDS:-60}

case "$STALE_SECONDS" in ''|*[!0-9]*) echo "queue-lock: SANCHO_QUEUE_LOCK_STALE_SECONDS must be a non-negative integer" >&2; exit 2 ;; esac
case "$INTERVAL_SECONDS" in ''|*[!0-9]*) echo "queue-lock: SANCHO_QUEUE_LOCK_HOLDER_INTERVAL_SECONDS must be a non-negative integer" >&2; exit 2 ;; esac
[ "$INTERVAL_SECONDS" -ge 1 ] || INTERVAL_SECONDS=1

now_epoch() { date +%s; }
utc_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
file_mtime() { stat -c %Y "$1" 2>/dev/null || echo 0; }
age_of() { # seconds since mtime, large when missing
  local mtime
  mtime=$(file_mtime "$1")
  [ "$mtime" -gt 0 ] || { echo 999999999; return; }
  echo $(( $(now_epoch) - mtime ))
}
read_pid() {
  local value
  value=$(cat "$LOCK_DIR/owner.pid" 2>/dev/null || true)
  case "$value" in ''|*[!0-9]*) return 1 ;; *) printf '%s' "$value" ;; esac
}
pid_alive() {
  [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null || return 1
  # A zombie holder is dead for locking purposes even before its parent
  # reaps it (kill -0 still succeeds on zombies).
  if [ -r "/proc/$1/stat" ]; then
    local state
    state=$(sed -n 's/.*) \([A-Z]\).*/\1/p' "/proc/$1/stat" 2>/dev/null || true)
    [ "$state" = "Z" ] && return 1
  fi
  return 0
}

# Holder: one bash process, flock fd 9 held for the whole run. Internal.
hold_main() {
  local token=${1:-}
  exec 9>"$LOCK_FILE" || exit 2
  flock -n 9 || exit 75
  cleanup() {
    local owner
    owner=$(cat "$LOCK_DIR/owner.pid" 2>/dev/null || true)
    [ "$owner" = "$$" ] && rm -rf "$LOCK_DIR"
  }
  trap cleanup EXIT
  trap 'exit 0' TERM INT
  mkdir -p "$LOCK_DIR" || exit 2
  printf '%s\n' "$$" > "$LOCK_DIR/owner.pid" || exit 2
  printf '%s' "$token" > "$LOCK_DIR/token" || exit 2
  utc_now > "$LOCK_DIR/started" || exit 2
  : > "$LOCK_DIR/heartbeat" || exit 2
  while true; do
    sleep "$INTERVAL_SECONDS" & local sleeper=$!
    wait "$sleeper" 2>/dev/null || true
    [ -d "$LOCK_DIR" ] || exit 0
    if [ "$(age_of "$LOCK_DIR/heartbeat")" -gt "$STALE_SECONDS" ]; then
      echo "queue-lock: heartbeat stale, releasing" >&2
      exit 0
    fi
  done
}

# Fresh means: holder alive with a fresh heartbeat, or a legacy mkdir lock
# (started file only) younger than STALE_SECONDS.
lock_is_fresh() {
  local pid age
  [ -d "$LOCK_DIR" ] || return 1
  if pid=$(read_pid); then
    pid_alive "$pid" || return 1
    age=$(age_of "$LOCK_DIR/heartbeat")
    [ "$age" -le "$STALE_SECONDS" ]
  elif [ -f "$LOCK_DIR/started" ]; then
    [ "$(age_of "$LOCK_DIR/started")" -le "$STALE_SECONDS" ]
  else
    return 1
  fi
}

claim_stale() {
  # Remove a non-fresh lock dir. Kill a live-but-stale holder first so its
  # flock frees before the next holder starts.
  local pid
  if pid=$(read_pid); then
    if pid_alive "$pid"; then
      kill "$pid" 2>/dev/null || true
      local i=0
      while pid_alive "$pid" && [ "$i" -lt 20 ]; do sleep 0.1; i=$((i + 1)); done
      pid_alive "$pid" && kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -rf "$LOCK_DIR"
}

do_acquire() {
  command -v flock >/dev/null 2>&1 || { echo "queue-lock: flock not found on PATH" >&2; exit 2; }
  command -v setsid >/dev/null 2>&1 || { echo "queue-lock: setsid not found on PATH" >&2; exit 2; }
  mkdir -p "$(dirname -- "$LOCK_FILE")" || exit 2
  local attempt token i pid
  for attempt in 1 2; do
    if [ -d "$LOCK_DIR" ] && lock_is_fresh; then
      echo "locked: queue lock held ($LOCK_DIR, started $(cat "$LOCK_DIR/started" 2>/dev/null || echo '?'))"
      exit 75
    fi
    [ -d "$LOCK_DIR" ] && claim_stale
    token="$$.$RANDOM.$(now_epoch)"
    setsid nohup "$SELF" --hold "$token" >/dev/null 2>&1 &
    i=0
    while [ "$i" -lt 50 ]; do
      if [ -f "$LOCK_DIR/token" ] && [ "$(cat "$LOCK_DIR/token" 2>/dev/null || true)" = "$token" ]; then
        pid=$(read_pid || true)
        if pid_alive "$pid"; then
          echo "acquired pid=$pid started=$(cat "$LOCK_DIR/started" 2>/dev/null || echo '?') lock_dir=$LOCK_DIR"
          exit 0
        fi
      fi
      sleep 0.1
      i=$((i + 1))
    done
    # Holder never claimed the flock: a live holder won the race.
    if [ -d "$LOCK_DIR" ] && lock_is_fresh; then
      echo "locked: queue lock held by another worker ($LOCK_DIR)"
      exit 75
    fi
    [ -d "$LOCK_DIR" ] && claim_stale
  done
  echo "queue-lock: could not acquire after retries" >&2
  exit 2
}

do_heartbeat() {
  [ -d "$LOCK_DIR" ] || { echo "queue-lock: no lock held at $LOCK_DIR" >&2; exit 1; }
  local pid
  if pid=$(read_pid); then
    pid_alive "$pid" || { echo "queue-lock: holder pid $pid is dead (stale lock)" >&2; exit 1; }
  fi
  : > "$LOCK_DIR/heartbeat" || exit 2
  echo "heartbeat $(utc_now) lock_dir=$LOCK_DIR"
}

do_release() {
  if [ ! -d "$LOCK_DIR" ]; then
    echo "free: nothing to release ($LOCK_DIR)"
    exit 0
  fi
  local pid i=0
  pid=$(read_pid || true)
  if [ -n "$pid" ] && pid_alive "$pid"; then
    kill "$pid" 2>/dev/null || true
    while pid_alive "$pid" && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
    pid_alive "$pid" && kill -9 "$pid" 2>/dev/null || true
  fi
  # Holder cleans up on exit; clear leftovers (dead holder / legacy dir)
  # only when the recorded owner is gone or absent.
  if [ -d "$LOCK_DIR" ]; then
    local owner
    owner=$(read_pid || true)
    if [ -z "$owner" ] || ! pid_alive "$owner"; then
      rm -rf "$LOCK_DIR"
    fi
  fi
  echo "released lock_dir=$LOCK_DIR"
}

do_status() {
  if [ ! -d "$LOCK_DIR" ]; then
    echo "state=free lock_dir=$LOCK_DIR"
    exit 1
  fi
  local pid started hb_age
  started=$(cat "$LOCK_DIR/started" 2>/dev/null || echo '?')
  hb_age=$(age_of "$LOCK_DIR/heartbeat")
  if pid=$(read_pid); then
    if pid_alive "$pid" && [ "$hb_age" -le "$STALE_SECONDS" ]; then
      echo "state=locked pid=$pid started=$started heartbeat_age_s=$hb_age lock_dir=$LOCK_DIR"
      exit 0
    fi
    echo "state=stale pid=$pid started=$started heartbeat_age_s=$hb_age lock_dir=$LOCK_DIR"
    exit 2
  fi
  # Legacy mkdir-only lock.
  local started_age
  started_age=$(age_of "$LOCK_DIR/started")
  if [ "$started_age" -le "$STALE_SECONDS" ]; then
    echo "state=locked-legacy pid=none started=$started heartbeat_age_s=$started_age lock_dir=$LOCK_DIR"
    exit 0
  fi
  echo "state=stale pid=none started=$started heartbeat_age_s=$started_age lock_dir=$LOCK_DIR"
  exit 2
}

case "${1:-}" in
  acquire) do_acquire ;;
  heartbeat) do_heartbeat ;;
  release) do_release ;;
  status) do_status ;;
  --hold) hold_main "${2:-}" ;;
  *) echo "usage: queue-lock.sh acquire|heartbeat|release|status" >&2; exit 2 ;;
esac
