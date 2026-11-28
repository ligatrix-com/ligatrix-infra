#!/bin/sh
# Restores one dump into the database, after refusing anything that could not
# be a good restore: a missing file, an empty file, a checksum that does not
# match, a file pg_restore cannot read, or a dump with no table data.
#
#   restore.sh [--replace] [--allow-empty] [--no-checksum] <file.dump | latest>
#
# The target is PGDATABASE (POSTGRES_DB). If it does not exist it is created.
# If it exists and holds tables, the restore is refused unless --replace is
# given, which drops it (closing its connections) and creates it again. The
# restore runs in one transaction: it applies completely or not at all.

set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=backup/env.sh
. "$HERE/env.sh"

usage() {
  echo "usage: restore.sh [--replace] [--allow-empty] [--no-checksum] <file.dump | latest>" >&2
  exit 2
}

refuse() {
  echo "restore: refused: $*; nothing was restored" >&2
  exit 1
}

replace=0
allow_empty=0
checksum=1
file=''
for arg in "$@"; do
  case $arg in
    --replace) replace=1 ;;
    --allow-empty) allow_empty=1 ;;
    --no-checksum) checksum=0 ;;
    -*) usage ;;
    *)
      [ -z "$file" ] || usage
      file=$arg
      ;;
  esac
done
[ -n "$file" ] || usage

if [ "$file" = latest ]; then
  check_prefix
  newest=$(list_dumps | sort | tail -n 1)
  [ -n "$newest" ] || refuse "no dump named $BACKUP_PREFIX-*.dump in $BACKUP_DIR"
  file="$BACKUP_DIR/$newest"
fi

# These checks need no database and run before any PostgreSQL tool.
[ -e "$file" ] || refuse "$file does not exist"
[ -f "$file" ] || refuse "$file is not a regular file"
[ -s "$file" ] || refuse "$file is empty (0 bytes)"

if [ "$checksum" -eq 1 ]; then
  [ -f "$file.sha256" ] || refuse "$file has no .sha256 beside it (pass --no-checksum to skip this check)"
  expected=$(cut -d ' ' -f 1 <"$file.sha256")
  actual=$(sha256 "$file")
  [ "$expected" = "$actual" ] || refuse "$file does not match its checksum (expected $expected, got $actual)"
fi

tables=$(table_data_entries "$file") || refuse "$file is not a pg_dump custom-format archive"
if [ "$tables" -eq 0 ] && [ "$allow_empty" -eq 0 ]; then
  refuse "$file holds no table data (pass --allow-empty to restore it anyway)"
fi

db=$PGDATABASE
exists=$(printf "SELECT 1 FROM pg_database WHERE datname = :'name';\n" |
  psql -X -At -v ON_ERROR_STOP=1 -v name="$db" -d postgres)
if [ "$exists" = 1 ]; then
  existing=$(psql -X -At -v ON_ERROR_STOP=1 -d "$db" -c \
    "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
  if [ "$existing" -gt 0 ]; then
    [ "$replace" -eq 1 ] || refuse "database $db already holds $existing tables (pass --replace to drop and recreate it)"
    echo "restore: dropping database $db ($existing tables)"
    dropdb --force --no-password "$db"
    createdb --no-password "$db"
  fi
else
  echo "restore: creating database $db"
  createdb --no-password "$db"
fi

echo "restore: restoring ${file##*/} into $db ($tables tables with data)"
pg_restore --exit-on-error --single-transaction --no-owner --no-password --dbname="$db" "$file"
sh "$HERE/row-counts.sh" "$db" | sed 's/^/  /'
echo "restore: done: $db restored from ${file##*/}"
