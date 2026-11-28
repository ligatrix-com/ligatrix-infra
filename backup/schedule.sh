#!/bin/sh
# The backup service's schedule: runs backup.sh once a day at BACKUP_AT (HH:MM,
# UTC) for as long as the container runs. It records the next run and the last
# result under STATE_DIR, which the container healthcheck reads: a failed
# backup turns the service unhealthy until the next one succeeds.
#
#   schedule.sh                  run the schedule (the container's entrypoint)
#   schedule.sh --next-wait [s]  print the seconds from epoch s (default now)
#                                to the next run, then exit
#   schedule.sh --health         exit 0 if the schedule is running and the
#                                last backup did not fail

set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
BACKUP_AT=${BACKUP_AT:-02:30}
STATE_DIR=${STATE_DIR:-/tmp/backup-state}

case $BACKUP_AT in
  [01][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
  *)
    echo "schedule: BACKUP_AT must be HH:MM in UTC, from 00:00 to 23:59 (got \"$BACKUP_AT\")" >&2
    exit 2
    ;;
esac
hours=${BACKUP_AT%%:*}
minutes=${BACKUP_AT#*:}
# Strip one leading zero so 08 and 09 are not read as octal.
hours=${hours#0}
minutes=${minutes#0}
at_seconds=$((hours * 3600 + minutes * 60))

# next_wait <epoch>: seconds until the next BACKUP_AT. A UTC day is 86400
# seconds in POSIX time, so no calendar arithmetic is needed. Never 0, so a
# backup that finishes within its own second is not run twice.
next_wait() {
  of_day=$(($1 % 86400))
  wait_s=$(((at_seconds - of_day + 86400) % 86400))
  [ "$wait_s" -gt 0 ] || wait_s=86400
  echo "$wait_s"
}

case ${1:-} in
  --next-wait)
    next_wait "${2:-$(date -u +%s)}"
    exit 0
    ;;
  --health)
    [ -f "$STATE_DIR/next" ] || {
      echo "schedule: not running"
      exit 1
    }
    if [ -f "$STATE_DIR/last" ]; then
      last=$(cat "$STATE_DIR/last")
      echo "schedule: last backup $last"
      case $last in failed*) exit 1 ;; esac
    else
      echo "schedule: no backup yet; next in $(($(cat "$STATE_DIR/next") - $(date -u +%s))) s"
    fi
    exit 0
    ;;
  '') ;;
  *)
    echo "usage: schedule.sh [--next-wait [epoch] | --health]" >&2
    exit 2
    ;;
esac

run_backup() {
  if sh "$HERE/backup.sh"; then
    echo "ok $(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE_DIR/last"
  else
    echo "failed $(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE_DIR/last"
    echo "schedule: the backup failed; the service reports unhealthy until one succeeds" >&2
  fi
}

trap 'echo "schedule: stopping"; exit 0' TERM INT
mkdir -p "$STATE_DIR"
echo "schedule: backups daily at $BACKUP_AT UTC into ${BACKUP_DIR:-/backups}, keeping the newest ${BACKUP_KEEP:-14}"
if [ "${BACKUP_ON_START:-0}" = 1 ]; then
  run_backup
fi
while :; do
  now=$(date -u +%s)
  wait_s=$(next_wait "$now")
  echo $((now + wait_s)) >"$STATE_DIR/next"
  echo "schedule: next backup in $wait_s s, at $BACKUP_AT UTC"
  # Sleep in the background so TERM is handled at once, not after the sleep.
  sleep "$wait_s" &
  wait $!
  run_backup
done
