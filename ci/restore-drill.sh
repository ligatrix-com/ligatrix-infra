#!/bin/sh
# The restore drill: the proof that a nightly backup can be restored.
#
# It brings the whole stack up with ./bin/up, checks the security headers
# through nginx, loads the Corvane demo schema and rows, takes a backup with
# the backup service's own backup.sh, drops the database, restores it with
# restore.sh, puts a marker row into the live database, restores again over it with --replace, requires the marker gone, and compares the row count of every table with the counts in
# examples/corvane/expected-counts.txt. Any difference fails the drill.
#
# Needs Docker with the compose plugin, and curl. CI runs it on every push;
# it can be run on any machine with Docker:
#
#   sh ci/restore-drill.sh
#
# It removes the stack and its volumes when it finishes, pass or fail.

# The single-quoted commands below are expanded by the shell inside the
# container, where POSTGRES_USER and POSTGRES_DB are set, not by this one.
# shellcheck disable=SC2016

set -eu
cd "$(dirname "$0")/.." || exit 1
work=$(mktemp -d)

EXPECTED=examples/corvane/expected-counts.txt
export HTTP_PORT="${HTTP_PORT:-8080}"
export HTTPS_PORT="${HTTPS_PORT:-8443}"

step() { printf '\n== %s\n' "$*"; }
fail() {
  echo "drill: FAILED: $*" >&2
  exit 1
}
compose() { docker compose "$@"; }
in_backup() { compose exec -T backup "$@"; }
counts() { in_backup sh /opt/backup/row-counts.sh; }

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "drill: service logs follow" >&2
    compose logs --no-color --tail=80 >&2 || true
  fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

step "bring the stack up and wait until every service is healthy"
./bin/up
compose ps

step "every service runs as the user compose.yaml names"
for service in db app nginx backup; do
  want=$(docker inspect --format '{{.Config.User}}' "$(compose ps -q "$service")")
  have=$(compose exec -T "$service" id -u)
  echo "$service: configured $want, running as uid $have"
  [ "$have" != 0 ] || fail "$service runs as root"
  [ "${want%%:*}" = "$have" ] || fail "$service runs as uid $have, not $want"
done

step "the security headers arrive through nginx"
headers=$(curl --silent --show-error --insecure --head "https://127.0.0.1:$HTTPS_PORT/" | tr -d '\r' | tr '[:upper:]' '[:lower:]')
printf '%s\n' "$headers"
for header in strict-transport-security content-security-policy x-content-type-options referrer-policy permissions-policy; do
  printf '%s\n' "$headers" | grep -q "^$header: " || fail "the response has no $header header"
done
printf '%s\n' "$headers" | grep -q '^server: nginx$' || fail "the Server header names a version"
status=$(curl --silent --insecure --output /dev/null --write-out '%{http_code}' "https://127.0.0.1:$HTTPS_PORT/api/status")
[ "$status" = 200 ] || fail "/api/status through nginx answered $status"

step "load the Corvane demo schema and rows"
for file in examples/corvane/schema.sql examples/corvane/seed.sql; do
  compose exec -T db sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <"$file"
  echo "loaded $file"
done
counts >"$work/seeded.txt"
cat "$work/seeded.txt"
diff -u "$EXPECTED" "$work/seeded.txt" || fail "the seeded row counts differ from $EXPECTED"

step "take a backup with the backup service's own script"
in_backup sh /opt/backup/backup.sh
dump=$(in_backup sh -c 'ls -1 /backups/*.dump' | tail -n 1)
[ -n "$dump" ] || fail "no dump was written"
in_backup sh -c "cd /backups && sha256sum -c $(basename "$dump").sha256"

step "refuse an empty dump before touching the database"
in_backup sh -c ': >/tmp/empty.dump'
if in_backup sh /opt/backup/restore.sh /tmp/empty.dump; then
  fail "restore.sh accepted an empty dump"
fi

step "drop the database"
compose exec -T db sh -c 'dropdb --force -U "$POSTGRES_USER" "$POSTGRES_DB"'
gone=$(compose exec -T db sh -c 'psql -X -At -U "$POSTGRES_USER" -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '\''$POSTGRES_DB'\''"')
[ "$gone" = 0 ] || fail "the database still exists after dropdb"
echo "database dropped"

step "restore the newest dump"
in_backup sh /opt/backup/restore.sh latest

step "compare row counts per table with the seeded counts"
counts >"$work/restored.txt"
diff -u "$EXPECTED" "$work/restored.txt" || fail "the restored row counts differ from $EXPECTED"
echo "every table has the row count it was seeded with"

step "restore again over the live database: refused without --replace"
if in_backup sh /opt/backup/restore.sh latest; then
  fail "restore.sh restored over a database that holds tables, without --replace"
fi

step "put a marker row into the live database that the dump does not hold"
marker='drill marker, not in the dump'
compose exec -T db sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "INSERT INTO customers (name, city, credit_limit_cents) VALUES ('\''drill marker, not in the dump'\'', '\''Lyon'\'', 1)"'
marked=$(compose exec -T db sh -c 'psql -X -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM customers WHERE name = '\''drill marker, not in the dump'\''"')
[ "$marked" = 1 ] || fail "the marker row was not written: $marked rows named '$marker'"
counts >"$work/marked.txt"
if diff -q "$EXPECTED" "$work/marked.txt" >/dev/null; then
  fail "the row counts did not change when the marker row was added"
fi
echo "the live database holds the marker row, so its counts no longer match $EXPECTED"

step "restore with --replace over the live database, then require the marker gone and the row counts back"
in_backup sh /opt/backup/restore.sh --replace latest
marked=$(compose exec -T db sh -c 'psql -X -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM customers WHERE name = '\''drill marker, not in the dump'\''"')
[ "$marked" = 0 ] || fail "the marker row survived --replace ($marked rows named '$marker'): nothing was restored over the live database"
echo "the marker row is gone"
counts >"$work/replaced.txt"
diff -u "$EXPECTED" "$work/replaced.txt" || fail "the row counts after --replace differ from $EXPECTED"
left=$(compose exec -T db sh -c 'psql -X -At -U "$POSTGRES_USER" -d postgres -c "SELECT count(*) FROM pg_database WHERE datname NOT IN ('\''postgres'\'', '\''template0'\'', '\''template1'\'', '\''$POSTGRES_DB'\'')"')
[ "$left" = 0 ] || fail "--replace left $left extra databases beside the restored one"
echo "--replace swapped the restored database in and left nothing beside it"

step "the restored sequences continue where they stopped"
next=$(compose exec -T db sh -c 'psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "INSERT INTO customers (name, city, credit_limit_cents) VALUES ('\''Demo customer 13, drill'\'', '\''Lyon'\'', 100) RETURNING id"' | head -n 1)
[ "$next" = 13 ] || fail "the next customer id is $next, not 13"
echo "the next customer id is 13"

step "the service sees the restored database"
curl --silent --show-error --insecure "https://127.0.0.1:$HTTPS_PORT/api/status"
echo
echo
echo "drill: passed. The backup restored to the same row counts in every table."
