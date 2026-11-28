# shellcheck shell=sh
# Sourced by the backup scripts. Maps the database settings from the env file
# (POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD) onto the variables the
# PostgreSQL client tools read, so the password is never written into
# compose.yaml or onto a command line.

PGHOST=${PGHOST:-db}
PGPORT=${PGPORT:-5432}
PGUSER=${PGUSER:-${POSTGRES_USER:-postgres}}
PGDATABASE=${PGDATABASE:-${POSTGRES_DB:-$PGUSER}}
PGPASSWORD=${PGPASSWORD:-${POSTGRES_PASSWORD:-}}
PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
export PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD PGCONNECT_TIMEOUT

BACKUP_DIR=${BACKUP_DIR:-/backups}
BACKUP_KEEP=${BACKUP_KEEP:-14}
BACKUP_PREFIX=${BACKUP_PREFIX:-$PGDATABASE}

# sha256 <file>: prints the file's SHA-256 in hex.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# table_data_entries <file.dump>: how many tables have data in a custom-format
# dump, read from its table of contents. Fails if the file is not a dump.
table_data_entries() {
  toc=$(pg_restore --list "$1") || return 1
  printf '%s\n' "$toc" | grep -c ' TABLE DATA ' || true
}

# check_keep: BACKUP_KEEP must be a whole number of at least 1.
check_keep() {
  case $BACKUP_KEEP in
    '' | *[!0-9]* | 0 | 0*)
      echo "BACKUP_KEEP must be a whole number of at least 1, with no leading zero (got \"$BACKUP_KEEP\")" >&2
      exit 2
      ;;
  esac
}

# check_prefix: dump names are <prefix>-<UTC stamp>.dump; the prefix is limited
# to characters that are safe in a file name and in a pattern.
check_prefix() {
  case $BACKUP_PREFIX in
    '' | *[!A-Za-z0-9_-]*)
      echo "BACKUP_PREFIX may only hold letters, digits, - and _ (got \"$BACKUP_PREFIX\")" >&2
      exit 2
      ;;
  esac
}

# check_dir: BACKUP_DIR must be an existing directory other than /.
check_dir() {
  case $BACKUP_DIR in
    '' | /)
      echo "BACKUP_DIR must be a directory other than / (got \"$BACKUP_DIR\")" >&2
      exit 2
      ;;
  esac
  [ -d "$BACKUP_DIR" ] || {
    echo "BACKUP_DIR $BACKUP_DIR does not exist" >&2
    exit 1
  }
}

# list_dumps: the dump file names in BACKUP_DIR, oldest first.
list_dumps() {
  for path in "$BACKUP_DIR/$BACKUP_PREFIX"-*.dump; do
    [ -f "$path" ] || continue
    name=${path##*/}
    case $name in
      "$BACKUP_PREFIX"-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.dump)
        printf '%s\n' "$name"
        ;;
    esac
  done
}
