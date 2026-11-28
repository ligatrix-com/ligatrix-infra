#!/bin/sh
# Takes one backup of the database: pg_dump in custom format to a partial file,
# checks the dump lists table data, renames it into place with a SHA-256 beside
# it, then prunes to the newest BACKUP_KEEP dumps.
#
# A dump that holds no table data is refused and nothing is pruned, so an
# emptied database can never push good backups out of the retention window.
#
#   backup.sh              take a backup now
#   backup.sh --dry-run    print what a backup would do, write nothing
#   backup.sh --prune      apply retention only
#
# Settings come from the environment: see backup/env.sh.

set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=backup/env.sh
. "$HERE/env.sh"

prune() {
  list_dumps | sort -r | {
    seen=0
    removed=0
    while IFS= read -r name; do
      seen=$((seen + 1))
      if [ "$seen" -gt "$BACKUP_KEEP" ]; then
        rm -f -- "${BACKUP_DIR:?}/${name:?}" "${BACKUP_DIR:?}/${name:?}.sha256"
        removed=$((removed + 1))
        echo "backup: removed $name"
      fi
    done
    echo "backup: keeping the newest $((seen - removed)) of $seen dumps (BACKUP_KEEP=$BACKUP_KEEP)"
  }
}

check_keep
check_prefix
stamp=${BACKUP_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}
name="$BACKUP_PREFIX-$stamp.dump"
partial="$BACKUP_DIR/.partial-$name"

case ${1:-} in
  --dry-run)
    echo "backup: dry run, nothing is written"
    echo "  dump    pg_dump --format=custom --no-password"
    echo "          database $PGDATABASE on $PGHOST:$PGPORT as $PGUSER"
    echo "  into    $partial"
    echo "  check   pg_restore --list shows table data, or the dump is refused"
    echo "  keep    $BACKUP_DIR/$name, with a .sha256 beside it"
    echo "  prune   the newest $BACKUP_KEEP dumps stay, older ones are removed"
    exit 0
    ;;
  --prune)
    check_dir
    prune
    exit 0
    ;;
  '') ;;
  *)
    echo "usage: backup.sh [--dry-run | --prune]" >&2
    exit 2
    ;;
esac

check_dir
umask 077
trap 'rm -f -- "${partial:?}"' EXIT

started=$(date -u +%s)
pg_dump --format=custom --no-password --file="$partial"
if [ ! -s "$partial" ]; then
  echo "backup: refused: pg_dump wrote an empty file; nothing kept, nothing pruned" >&2
  exit 1
fi
tables=$(table_data_entries "$partial") || {
  echo "backup: refused: pg_restore cannot read the dump; nothing kept, nothing pruned" >&2
  exit 1
}
if [ "$tables" -eq 0 ]; then
  echo "backup: refused: database $PGDATABASE holds no table data; nothing kept, nothing pruned" >&2
  exit 1
fi

hash=$(sha256 "$partial")
mv -- "$partial" "$BACKUP_DIR/$name"
printf '%s  %s\n' "$hash" "$name" >"$BACKUP_DIR/$name.sha256"
bytes=$(wc -c <"$BACKUP_DIR/$name" | tr -d ' ')
echo "backup: wrote $name: $bytes bytes, $tables tables with data, $(($(date -u +%s) - started)) s"
echo "backup: sha256 $hash"
prune
