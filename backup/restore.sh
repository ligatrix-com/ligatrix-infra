#!/bin/sh
# Restores one dump into the database, after refusing anything that could not
# be a good restore: a missing file, an empty file, a checksum that does not
# match, a file pg_restore cannot read, or a dump with no table data.
#
#   restore.sh [--replace] [--allow-empty] [--no-checksum] <file.dump | latest>
#
# The target is PGDATABASE (POSTGRES_DB). If it exists and holds tables, the
# restore is refused unless --replace is given.
#
# The dump is never restored over the target. It is restored, in one
# transaction, into a new database beside it, <name>_restore_<pid>, which is
# then checked: it must hold a table for every table the dump has data for.
# Only then are the names swapped, in one transaction: the target becomes
# <name>_previous_<pid> and the new database takes its name. The old database
# is dropped once the swap has succeeded. Any failure before the swap drops the
# new database and leaves the target as it was, so a restore that fails never
# leaves an empty database behind.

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
fresh="${db}_restore_$$"
previous="${db}_previous_$$"
# PostgreSQL cuts a name at 63 bytes, and two cut names could be the same.
room="_previous_$$"
[ "${#previous}" -le 63 ] || refuse "the database name $db is too long to restore beside (at most $((63 - ${#room})) characters)"

# sql: runs the statements on stdin against the postgres maintenance database,
# with :"db", :"fresh" and :"previous" (or :'db' ...) naming the three.
sql() {
  psql -X -At -q -v ON_ERROR_STOP=1 -v db="$db" -v fresh="$fresh" -v previous="$previous" -d postgres
}

exists=$(sql <<'SQL'
SELECT count(*) FROM pg_database WHERE datname = :'db';
SQL
)
existing=0
if [ "$exists" = 1 ]; then
  existing=$(psql -X -At -v ON_ERROR_STOP=1 -d "$db" -c \
    "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
  if [ "$existing" -gt 0 ] && [ "$replace" -eq 0 ]; then
    refuse "database $db already holds $existing tables (pass --replace to restore over it)"
  fi
fi
taken=$(sql <<'SQL'
SELECT count(*) FROM pg_database WHERE datname IN (:'fresh', :'previous');
SQL
)
[ "$taken" = 0 ] || refuse "a database named $fresh or $previous already exists"

# From here on, whatever stops the script drops the new database, and lets
# connections into the target again if they had been stopped.
made=''
locked=''
cleanup() {
  status=$?
  if [ -n "$locked" ]; then
    sql <<'SQL' || echo "restore: could not allow connections to $db again" >&2
ALTER DATABASE :"db" WITH ALLOW_CONNECTIONS true;
SQL
  fi
  if [ -n "$made" ]; then
    dropdb --force --if-exists --no-password "$fresh" || echo "restore: could not drop $fresh; drop it by hand" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

echo "restore: restoring ${file##*/} into a new database, $fresh ($tables tables with data)"
createdb --no-password "$fresh"
made=1
pg_restore --exit-on-error --single-transaction --no-owner --no-password --dbname="$fresh" "$file" ||
  refuse "pg_restore could not restore ${file##*/}; $db was not touched"

restored=$(psql -X -At -v ON_ERROR_STOP=1 -d "$fresh" -c \
  "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
[ "$restored" -ge "$tables" ] ||
  refuse "the new database holds $restored tables but the dump has data for $tables; $db was not touched"

if [ "$exists" = 1 ]; then
  echo "restore: swapping the restored database in for $db ($existing tables)"
  # Stop new connections to the target and close the open ones: a database
  # cannot be renamed while anyone is connected to it.
  locked=1
  sql >/dev/null <<'SQL'
ALTER DATABASE :"db" WITH ALLOW_CONNECTIONS false;
SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();
SQL
  sql <<'SQL' || refuse "the names could not be swapped; $db was not touched"
BEGIN;
ALTER DATABASE :"db" RENAME TO :"previous";
ALTER DATABASE :"fresh" RENAME TO :"db";
COMMIT;
SQL
  made=''
  locked=''
  dropdb --force --no-password "$previous" ||
    echo "restore: the old database is kept as $previous; drop it with: dropdb --force $previous" >&2
else
  sql <<'SQL'
ALTER DATABASE :"fresh" RENAME TO :"db";
SQL
  made=''
fi

sh "$HERE/row-counts.sh" "$db" | sed 's/^/  /'
echo "restore: done: $db restored from ${file##*/}"
