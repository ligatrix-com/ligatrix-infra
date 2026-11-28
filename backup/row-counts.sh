#!/bin/sh
# Prints "<schema>.<table> <rows>" for every table in the database, one per
# line, sorted by name. The restore drill compares this output before the
# backup and after the restore.
#
#   row-counts.sh [database]

set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=backup/env.sh
. "$HERE/env.sh"

psql -X -At -F ' ' -v ON_ERROR_STOP=1 -d "${1:-$PGDATABASE}" <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname || '.' || tablename, schemaname, tablename)
FROM pg_tables
WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
ORDER BY schemaname, tablename
\gexec
SQL
