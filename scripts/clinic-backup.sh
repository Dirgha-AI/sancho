#!/usr/bin/env bash
# Backup, verify and restore a Sancho clinic box. Written for a clinic operator, not an engineer.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="${CLINIC_DIR:-$ROOT/.clinic}"
ACTION="backup"
FILE=""
YES=0

usage() {
  cat <<'EOF'
usage:
  scripts/clinic-backup.sh                 make a dated backup in <box>/backups
  scripts/clinic-backup.sh verify FILE     check a backup without changing the box
  scripts/clinic-backup.sh restore FILE    replace the box with a backup (asks first)
  scripts/clinic-backup.sh restore FILE --yes
EOF
}

if [ "$#" -gt 0 ]; then
  case "$1" in
    backup|verify|restore) ACTION="$1"; shift ;;
    -h|--help) usage; exit 0 ;;
  esac
fi
if [ "$#" -gt 0 ] && [ "${1:-}" != "--yes" ]; then FILE="$1"; shift; fi
if [ "$#" -gt 0 ] && [ "$1" = "--yes" ]; then YES=1; shift; fi

case "$ACTION" in
  backup)
    node "$ROOT/apps/api/dist/clinic/cli.js" backup --dir "$DIR"
    ;;
  verify)
    if [ -z "$FILE" ]; then usage >&2; exit 2; fi
    node "$ROOT/apps/api/dist/clinic/cli.js" verify --file "$FILE"
    ;;
  restore)
    if [ -z "$FILE" ]; then usage >&2; exit 2; fi
    echo "This will replace the clinic box at:"
    echo "  $DIR"
    echo "with the backup:"
    echo "  $FILE"
    echo
    if [ "$YES" != 1 ]; then
      echo "The backup is checked first. Every signed receipt must verify before any file is replaced."
      printf 'Type RESTORE to continue: '
      read -r answer
      if [ "$answer" != "RESTORE" ]; then
        echo "Restore cancelled. Nothing was changed."
        exit 1
      fi
    fi
    node "$ROOT/apps/api/dist/clinic/cli.js" restore --dir "$DIR" --file "$FILE" --yes
    ;;
  *) usage; exit 2 ;;
esac
