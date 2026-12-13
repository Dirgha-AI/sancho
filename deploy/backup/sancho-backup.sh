#!/bin/sh
# Sancho live-host daily backup (R4).
#
# Writes one timestamped directory per run under /root/backups/sancho/:
#   data/sancho.db            consistent SQLite copy (sqlite3 .backup)
#   data/audit-ledger.json    copied when present (atomic-rename writer)
#   data/deletion-requests.json  copied when present
#   config/env/sancho.env     mode 0600 (contains provider credentials)
#   config/systemd/*.service  sancho + backup units
#   config/systemd/*.timer    sancho-backup timer
#   config/caddy/             Caddyfile + 61-sancho.conf site block
#   SHA256SUMS, BACKUP-META.txt (names/sizes only, never file contents)
#
# The backup directory is built in a hidden temp sibling and renamed into
# place only after every check passes, so a failed run leaves no partial
# backup. Backups older than 30 days are pruned after a successful run.
# Everything under the backup root is mode 0700/0600 (umask 0077): backups
# are PLAINTEXT and contain the live env file — never commit or share them.
#
# Env overrides (operator paths only, never values):
#   SANCHO_BACKUP_ROOT  default /root/backups/sancho
#   SANCHO_DATA_DIR     default /var/lib/sancho
#   SANCHO_DB           default $SANCHO_DATA_DIR/sancho.db
#   SANCHO_ENV_FILE     default /etc/sancho/sancho.env
#   SANCHO_UNIT_DIR     default /etc/systemd/system
#   SANCHO_CADDY_DIR    default /etc/caddy
set -eu
umask 077

BACKUP_ROOT=${SANCHO_BACKUP_ROOT:-/root/backups/sancho}
DATA_DIR_SRC=${SANCHO_DATA_DIR:-/var/lib/sancho}
DB_SRC=${SANCHO_DB:-$DATA_DIR_SRC/sancho.db}
ENV_SRC=${SANCHO_ENV_FILE:-/etc/sancho/sancho.env}
UNIT_DIR=${SANCHO_UNIT_DIR:-/etc/systemd/system}
CADDY_DIR=${SANCHO_CADDY_DIR:-/etc/caddy}
RETENTION_DAYS=30

case "$BACKUP_ROOT" in
  ""|"/"|*\'*|*"\\"*) echo "sancho-backup: unsafe backup root" >&2; exit 1 ;;
esac
case "$DB_SRC" in
  *\'*|*"\\"*) echo "sancho-backup: unsafe database path" >&2; exit 1 ;;
esac

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DEST="$BACKUP_ROOT/$STAMP"
TMP_DEST="$BACKUP_ROOT/.tmp-$STAMP-$$"

cleanup() {
  if [ -n "${TMP_DEST:-}" ] && [ -d "$TMP_DEST" ]; then
    rm -rf "$TMP_DEST"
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

mkdir -p -m 0700 "$BACKUP_ROOT"
chmod 0700 "$BACKUP_ROOT"
mkdir -p -m 0700 "$TMP_DEST/data" "$TMP_DEST/config/env" \
  "$TMP_DEST/config/systemd" "$TMP_DEST/config/caddy"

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

{
  echo "created_utc: $STAMP"
  echo "database: sancho.db (sqlite3 .backup, integrity_check: $INTEGRITY)"
  echo "json_sidecars_copied:$copied_json"
  echo "config_copied: env/sancho.env systemd/ caddy/"
  echo "retention_days: $RETENTION_DAYS"
  echo "plaintext: true (0600/0700; never commit or share)"
} > "$TMP_DEST/BACKUP-META.txt"

(
  cd "$TMP_DEST"
  find . -type f ! -path './SHA256SUMS' ! -name 'SHA256SUMS' | LC_ALL=C sort \
    | xargs sha256sum > SHA256SUMS
)

chmod -R go-rwx "$TMP_DEST"
mv "$TMP_DEST" "$DEST"
TMP_DEST=""

# Retention: only our own timestamp directories, only after a good backup.
removed=0
for dir in "$BACKUP_ROOT"/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z; do
  [ -d "$dir" ] || continue
  if [ -n "$(find "$dir" -mindepth 0 -maxdepth 0 -mtime +"$RETENTION_DAYS" -print 2>/dev/null)" ]; then
    rm -rf "$dir"
    removed=$((removed + 1))
  fi
done

echo "sancho-backup: created $DEST (expired removed: $removed)"
