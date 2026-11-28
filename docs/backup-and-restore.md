# Backup and restore

## What runs, and when

The `backup` service runs `backup/schedule.sh`, a plain shell loop that sleeps until `BACKUP_AT` (UTC, `02:30` by
default) and then runs `backup/backup.sh`. Each backup:

1. dumps the database with `pg_dump --format=custom` into a partial file in `/backups`;
2. refuses the dump if it is empty, unreadable, or lists no table data, and then keeps every older dump;
3. renames it to `<database>-<UTC time>.dump`, with its SHA-256 in a `.sha256` file beside it;
4. keeps the newest `BACKUP_KEEP` dumps (14 by default) and removes older ones.

`/backups` is the `backups` named volume, owned by the service's uid 70. The service reports unhealthy in
`docker compose ps` after a failed backup, and healthy again after the next one succeeds.

`node bin/infra.mjs plan` prints the next three runs, the file names they will write, and backup.sh's own `--dry-run`.

## Everyday commands

```sh
./bin/backup                                   # a backup now, outside the schedule
./bin/backup --dry-run                         # what a backup would do; writes nothing
docker compose exec backup ls -l /backups      # the dumps on hand
docker compose cp backup:/backups ./offsite    # copy them off the host
```

Keep a copy off the host. A dump in a volume on the same disk as the database protects against a bad change or a deleted
table, not against losing the machine.

## Restoring

```sh
./bin/restore latest                           # the newest dump, into an empty or missing database
./bin/restore /backups/corvane-20261125T023000Z.dump
./bin/restore --replace latest                 # restore over a database that holds tables
```

Before PostgreSQL is touched, `restore.sh` refuses, and restores nothing, when the file:

- does not exist, or is not a regular file;
- is empty (0 bytes);
- has no `.sha256` beside it, or does not match it (`--no-checksum` skips this check);
- is not a `pg_dump` custom-format archive;
- lists no table data (`--allow-empty` restores it anyway).

It also refuses to restore into a database that already holds tables, unless `--replace` is given.

The dump is never restored over the database itself. `restore.sh` restores it, with
`pg_restore --single-transaction --exit-on-error`, into a new database beside it (`corvane_restore_<pid>`), and checks
that the new database holds a table for every table the dump has data for. Only then does it swap the names, in one
transaction: the database becomes `corvane_previous_<pid>` and the new one takes its name. The old one is dropped once
the swap has succeeded. Until then the database is untouched: a dump that fails halfway, a restore that brings back fewer
tables than the dump lists, or a swap that cannot be made leaves it exactly as it was, and the new database is dropped.
It ends by printing the row count of every table.

The swap stops new connections to the database and closes the open ones, because a database cannot be renamed while
anyone is connected to it. The disk must have room for a second copy of the database while the restore runs.

Stop the service while you restore over a live database (`docker compose stop app`), so nothing writes during the
restore, and start it again afterwards.

## The restore drill

`sh ci/restore-drill.sh` is the proof that the backups restore. On a machine with Docker it brings the stack up, loads the
Corvane demo rows, takes a backup with the service's own `backup.sh`, drops the database, restores it with `restore.sh`,
and compares the row count of every table with `examples/corvane/expected-counts.txt`. One difference fails it. CI runs
it on every push, in the `restore` job.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKUP_AT` | `02:30` | Time of the daily backup, `HH:MM` in UTC. With anything else the service refuses to start. |
| `BACKUP_KEEP` | `14` | How many dumps to keep: a whole number of at least 1. |
| `BACKUP_DIR` | `/backups` | Where dumps are written inside the container. |
| `BACKUP_PREFIX` | the database name | The start of every dump's file name. |
| `BACKUP_ON_START` | `0` | `1` takes a backup as soon as the service starts. |
