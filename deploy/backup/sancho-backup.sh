#!/bin/sh
# Sancho live-host daily backup (R4, encrypted archives X17).
#
# Writes one timestamped directory per run under /root/backups/sancho/.
# Plaintext layout (recipient unset -- see below):
#   data/sancho.db            consistent SQLite copy (sqlite3 .backup)
#   data/audit-ledger.json    copied when present (atomic-rename writer)
#   data/deletion-requests.json  copied when present
#   config/env/sancho.env     mode 0600 (contains provider credentials)
#   config/systemd/*.service  sancho + backup units
#   config/systemd/*.timer    sancho-backup timer
#   config/caddy/             Caddyfile + 61-sancho.conf site block
#   config/automation/        autonomous queue file (with the versioned
#                             automation-definitions appendix, X20) and the
#                             heartbeat log, each when present on this host
#   SHA256SUMS, BACKUP-META.txt (names/sizes only, never file contents)
#
# Encrypted layout (SANCHO_BACKUP_AGE_RECIPIENT set): the same tree --
# including its inner SHA256SUMS and BACKUP-META.txt -- is tarred+gziped
# and encrypted with age to the configured X25519 public recipient, and
# the timestamp directory holds only:
#   sancho-backup.tar.gz.age  the encrypted archive
#   SHA256SUMS                sha256 of the .age file only (verify before decrypting)
#   BACKUP-META.txt           names/format only, never contents or keys
# The plaintext tree and intermediate tar are removed before anything is
# published; restore decryption happens off this host with the age
# private identity (docs/ops/backup.md), which is never required here.
#
# The backup directory is built in a hidden temp sibling and renamed into
# place only after every check passes, so a failed run leaves no partial
# backup. Backups older than 30 days are pruned after a successful run.
# Everything under the backup root is mode 0700/0600 (umask 0077).
# PLAINTEXT only when the recipient is unset, with a loud WARNING line in
# the run log every such run; plaintext backups contain the live env file
# -- never commit or share them.
#
# Env overrides (operator paths only, never values):
#   SANCHO_BACKUP_ROOT  default /root/backups/sancho
#   SANCHO_DATA_DIR     default /var/lib/sancho
#   SANCHO_DB           default $SANCHO_DATA_DIR/sancho.db
#   SANCHO_ENV_FILE     default /etc/sancho/sancho.env
#   SANCHO_UNIT_DIR     default /etc/systemd/system
#   SANCHO_CADDY_DIR    default /etc/caddy
#   SANCHO_BACKUP_AGE_RECIPIENT  age X25519 public key (age1..., 62 chars,
#     public only -- never a private identity) -- unset/blank = plaintext
#   SANCHO_QUEUE_FILE       default /root/SANCHO-AUTONOMOUS-QUEUE-2026-12-13.md
#     (host automation queue; copied when present, absent is recorded in
#     BACKUP-META.txt -- sovereign hosts without the queue still back up)
#   SANCHO_HEARTBEAT_LOG    default /tmp/opencode/sancho-heartbeat.log
#     (copied when present)
set -eu
umask 077

BACKUP_ROOT=${SANCHO_BACKUP_ROOT:-/root/backups/sancho}
DATA_DIR_SRC=${SANCHO_DATA_DIR:-/var/lib/sancho}
DB_SRC=${SANCHO_DB:-$DATA_DIR_SRC/sancho.db}
ENV_SRC=${SANCHO_ENV_FILE:-/etc/sancho/sancho.env}
UNIT_DIR=${SANCHO_UNIT_DIR:-/etc/systemd/system}
CADDY_DIR=${SANCHO_CADDY_DIR:-/etc/caddy}
QUEUE_SRC=${SANCHO_QUEUE_FILE:-/root/SANCHO-AUTONOMOUS-QUEUE-2026-12-13.md}
HEARTBEAT_LOG_SRC=${SANCHO_HEARTBEAT_LOG:-/tmp/opencode/sancho-heartbeat.log}
# Trim surrounding whitespace only: a whitespace-only recipient is unset.
AGE_RECIPIENT=$(printf '%s' "${SANCHO_BACKUP_AGE_RECIPIENT:-}" \
  | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
RETENTION_DAYS=30

case "$BACKUP_ROOT" in
  ""|"/"|*\'*|*"\\"*) echo "sancho-backup: unsafe backup root" >&2; exit 1 ;;
esac
case "$DB_SRC" in
  *\'*|*"\\"*) echo "sancho-backup: unsafe database path" >&2; exit 1 ;;
esac
case "$QUEUE_SRC" in
  *\'*|*"\\"*) echo "sancho-backup: unsafe queue file path" >&2; exit 1 ;;
esac
case "$HEARTBEAT_LOG_SRC" in
  *\'*|*"\\"*) echo "sancho-backup: unsafe heartbeat log path" >&2; exit 1 ;;
esac

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DEST="$BACKUP_ROOT/$STAMP"
TMP_DEST="$BACKUP_ROOT/.tmp-$STAMP-$$"

cleanup() {
  if [ -n "${TMP_DEST:-}" ] && [ -d "$TMP_DEST" ]; then
    rm -rf "$TMP_DEST"
  fi
  # Encrypted-mode intermediates (plaintext tar, encrypted archive awaiting
  # publication) must never survive a failed run.
  if [ -n "${TAR_TMP:-}" ]; then
    rm -f "$TAR_TMP"
  fi
  if [ -n "${AGE_TMP:-}" ]; then
    rm -f "$AGE_TMP"
  fi
}
trap cleanup EXIT INT TERM

fail() {
  echo "sancho-backup: $1" >&2
  exit 1
}

[ -e "$DEST" ] && fail "backup already exists for this timestamp: $DEST"
[ -f "$DB_SRC" ] || fail "case database missing: $DB_SRC"
[ -f "$ENV_SRC" ] || fail "env file missing: $ENV_SRC"
command -v sqlite3 >/dev/null 2>&1 || fail "sqlite3 not found on PATH"

# Encrypted mode fails closed before anything is written: a configured
# recipient with a missing age binary or a malformed public key must never
# silently degrade to a plaintext backup. The recipient is a public key,
# but it is never echoed into the log.
if [ -n "$AGE_RECIPIENT" ]; then
  command -v age >/dev/null 2>&1 \
    || fail "SANCHO_BACKUP_AGE_RECIPIENT is set but age is not found on PATH (install age or unset the recipient)"
  command -v tar >/dev/null 2>&1 || fail "tar not found on PATH (required for encrypted backups)"
  case "$AGE_RECIPIENT" in
    age1[023456789acdefghjklmnpqrstuvwxyz]*)
      [ "${#AGE_RECIPIENT}" -eq 62 ] \
        || fail "SANCHO_BACKUP_AGE_RECIPIENT must be an age X25519 public key (age1..., 62 chars)"
      ;;
    *)
      fail "SANCHO_BACKUP_AGE_RECIPIENT must be an age X25519 public key (age1..., 62 chars)"
      ;;
  esac
fi

mkdir -p -m 0700 "$BACKUP_ROOT"
chmod 0700 "$BACKUP_ROOT"
mkdir -p -m 0700 "$TMP_DEST/data" "$TMP_DEST/config/env" \
  "$TMP_DEST/config/systemd" "$TMP_DEST/config/caddy" \
  "$TMP_DEST/config/automation"

# Consistent online SQLite copy: the .backup command handles WAL and a
# concurrent writer, unlike a byte copy of the .db/-wal pair. The copied
# database is then integrity-checked before it may become a backup.
sqlite3 "$DB_SRC" ".backup '$TMP_DEST/data/sancho.db'" \
  || fail "sqlite .backup failed"
INTEGRITY=$(sqlite3 "$TMP_DEST/data/sancho.db" "PRAGMA integrity_check;")
[ "$INTEGRITY" = "ok" ] || fail "sqlite integrity_check did not return ok"

# JSON sidecars are written by temp-file + rename, so a plain copy always
# yields one whole generation. Validate the copy parses before trusting it.
copied_json=""
for name in audit-ledger.json deletion-requests.json; do
  if [ -f "$DATA_DIR_SRC/$name" ]; then
    cp -p "$DATA_DIR_SRC/$name" "$TMP_DEST/data/$name"
    if command -v python3 >/dev/null 2>&1; then
      python3 -m json.tool "$TMP_DEST/data/$name" >/dev/null 2>&1 \
        || fail "copied $name is not valid JSON"
    elif command -v node >/dev/null 2>&1; then
      node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' \
        "$TMP_DEST/data/$name" >/dev/null 2>&1 \
        || fail "copied $name is not valid JSON"
    else
      fail "neither python3 nor node available to validate copied JSON"
    fi
    copied_json="$copied_json $name"
  fi
done

install -m 0600 "$ENV_SRC" "$TMP_DEST/config/env/sancho.env"
for unit in sancho.service sancho-backup.service sancho-backup.timer; do
  if [ -f "$UNIT_DIR/$unit" ]; then
    cp -p "$UNIT_DIR/$unit" "$TMP_DEST/config/systemd/$unit"
  fi
done
[ -f "$TMP_DEST/config/systemd/sancho.service" ] \
  || fail "sancho.service missing under $UNIT_DIR"
for conf in Caddyfile caddy.d/61-sancho.conf; do
  if [ -f "$CADDY_DIR/$conf" ]; then
    cp -p "$CADDY_DIR/$conf" "$TMP_DEST/config/caddy/$(basename "$conf")"
  fi
done

# Automation scope (X20): the host queue file carries the versioned
# automation definitions appendix, so it rides along under its basename.
# Absent queue/log (sovereign hosts) is recorded, never fatal.
automation_copied=""
automation_queue_note="automation_queue: absent"
if [ -f "$QUEUE_SRC" ]; then
  cp -p "$QUEUE_SRC" "$TMP_DEST/config/automation/$(basename "$QUEUE_SRC")"
  automation_copied="$automation_copied $(basename "$QUEUE_SRC")"
  automation_queue_note="automation_queue: copied ($(basename "$QUEUE_SRC"))"
fi
if [ -f "$HEARTBEAT_LOG_SRC" ]; then
  cp -p "$HEARTBEAT_LOG_SRC" "$TMP_DEST/config/automation/$(basename "$HEARTBEAT_LOG_SRC")"
  automation_copied="$automation_copied $(basename "$HEARTBEAT_LOG_SRC")"
fi

if [ -n "$AGE_RECIPIENT" ]; then
  ENCRYPTION_META="encryption: age (X25519 public recipient configured; private identity never required on this host)"
  PLAINTEXT_META="plaintext: false (age-encrypted archive; plaintext tree removed after encryption)"
else
  ENCRYPTION_META="encryption: none"
  PLAINTEXT_META="plaintext: true (0600/0700; never commit or share)"
fi

{
  echo "created_utc: $STAMP"
  echo "database: sancho.db (sqlite3 .backup, integrity_check: $INTEGRITY)"
  echo "json_sidecars_copied:$copied_json"
  echo "config_copied: env/sancho.env systemd/ caddy/ automation/"
  echo "automation_copied:$automation_copied"
  echo "$automation_queue_note"
  echo "retention_days: $RETENTION_DAYS"
  echo "$ENCRYPTION_META"
  echo "$PLAINTEXT_META"
} > "$TMP_DEST/BACKUP-META.txt"

(
  cd "$TMP_DEST"
  find . -type f ! -path './SHA256SUMS' ! -name 'SHA256SUMS' | LC_ALL=C sort \
    | xargs sha256sum > SHA256SUMS
)

chmod -R go-rwx "$TMP_DEST"

if [ -n "$AGE_RECIPIENT" ]; then
  # Tar first (its own exit status), then encrypt to a hidden temp file.
  # Only after age succeeds is the plaintext tree removed and the
  # timestamp directory -- holding only the .age archive plus its outer
  # digest/meta -- published. A failure here leaves no DEST at all (the
  # trap removes TMP_DEST/TAR_TMP/AGE_TMP).
  TAR_TMP="$BACKUP_ROOT/.tmp-$STAMP-$$.tar.gz"
  AGE_TMP="$BACKUP_ROOT/.tmp-$STAMP-$$.tar.gz.age"
  tar -czf "$TAR_TMP" -C "$TMP_DEST" . || fail "tar for encrypted backup failed"
  chmod 0600 "$TAR_TMP"
  age -r "$AGE_RECIPIENT" -o "$AGE_TMP" "$TAR_TMP" \
    || fail "age encryption failed (recipient configured; see docs/ops/backup.md)"
  [ -s "$AGE_TMP" ] || fail "age encryption produced an empty archive"
  chmod 0600 "$AGE_TMP"
  rm -f "$TAR_TMP"
  TAR_TMP=""
  rm -rf "$TMP_DEST"
  TMP_DEST=""
  mkdir -p -m 0700 "$DEST"
  mv "$AGE_TMP" "$DEST/sancho-backup.tar.gz.age"
  AGE_TMP=""
  {
    echo "created_utc: $STAMP"
    echo "archive: sancho-backup.tar.gz.age (tar.gz of the backup tree, age-encrypted)"
    echo "encryption: age (X25519 public recipient configured; private identity never required on this host)"
    echo "decrypt: off-host only, with the age private identity (docs/ops/backup.md)"
    echo "$automation_queue_note (config/automation/ inside the encrypted archive)"
    echo "retention_days: $RETENTION_DAYS"
    echo "plaintext: false (inner SHA256SUMS/BACKUP-META.txt ride inside the encrypted archive)"
  } > "$DEST/BACKUP-META.txt"
  (
    cd "$DEST"
    sha256sum sancho-backup.tar.gz.age > SHA256SUMS
  )
  chmod -R go-rwx "$DEST"
else
  mv "$TMP_DEST" "$DEST"
  TMP_DEST=""
  echo "sancho-backup: WARNING: SANCHO_BACKUP_AGE_RECIPIENT unset - backup is PLAINTEXT (0600/0700 only); set an age public recipient to encrypt" >&2
fi

# Retention: only our own timestamp directories, only after a good backup.
removed=0
for dir in "$BACKUP_ROOT"/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z; do
  [ -d "$dir" ] || continue
  if [ -n "$(find "$dir" -mindepth 0 -maxdepth 0 -mtime +"$RETENTION_DAYS" -print 2>/dev/null)" ]; then
    rm -rf "$dir"
    removed=$((removed + 1))
  fi
done

if [ -n "$AGE_RECIPIENT" ]; then
  echo "sancho-backup: created $DEST (encrypted: age, archive: sancho-backup.tar.gz.age; expired removed: $removed)"
else
  echo "sancho-backup: created $DEST (PLAINTEXT - no age recipient; expired removed: $removed)"
fi
