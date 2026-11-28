# Upgrade and rollback

Every change to a running stack follows the same four steps: take a backup, change one thing, check it, and know the one
command that undoes it. Each section below names that command before the change is made.

## Before any change

```sh
./bin/backup                          # a fresh dump, checksummed, in the backups volume
docker compose images                 # the images and tags running now; keep this output
git log -1 --format='%h %s'           # the commit the stack runs from
node bin/infra.mjs check              # the configuration passes before you touch it
```

`./bin/backup` prints the dump's name and SHA-256. If the change goes wrong in a way a rollback does not cure, that dump is
what `./bin/restore` brings back (see [backup-and-restore.md](backup-and-restore.md)).

## The service (app)

The service image is tagged with `APP_TAG` from `.env`, so every version you build stays on the host under its own tag.

**Upgrade** to a new release of this repository:

```sh
git fetch --tags && git checkout v0.2.0
# in .env, set APP_TAG=0.2.0
./bin/up                              # builds corvane-order-desk:0.2.0 and waits until it is healthy
```

`./bin/up` returns only when every healthcheck passes. If the new version does not become healthy, it exits non-zero
and the previous containers of the other services keep running.

**Roll back** to the image that ran before, without rebuilding:

```sh
APP_TAG=0.1.0 docker compose up --detach --no-build --wait app
git checkout v0.1.0
# in .env, set APP_TAG=0.1.0 again
```

The first line is the rollback: the old image is still on the host, so it starts in seconds. The other two make the
checkout and `.env` agree with what runs, so the next `./bin/up` does not build the new version again. Edit `.env` in
place rather than with a tool that leaves a backup copy beside it: the copy would hold the database password and is not
in `.gitignore`.

## nginx and PostgreSQL minor versions

Pulled images are pinned by version and by digest (`postgres:17.12-alpine3.24@sha256:…`). The tag says what it is; the
digest guarantees the same bytes on every host and every day. To move a pin:

```sh
docker buildx imagetools inspect postgres:17.13-alpine3.24 | sed -n 's/^Digest: *//p'
```

Put the new tag and that digest into `compose.yaml`, and for PostgreSQL also into the `FROM` line of
`backup/Dockerfile`, so the backup tools stay at the database's exact version. Then:

```sh
node bin/infra.mjs check              # refuses a tag without a version or a pin without a digest
./bin/up
```

**Roll back** with `git revert` of that commit and `./bin/up`. Within one PostgreSQL major version the data files do not
change format, so the previous minor version reads them as they are.

## PostgreSQL major versions

A major version (17 to 18) changes the data file format, so the data moves by dump and restore into a new volume, and the
old volume stays untouched until the new one has proved itself.

1. `./bin/backup`, and note the dump's name.
2. `./bin/down`.
3. In `compose.yaml`, move the `db` image and the `backup/Dockerfile` `FROM` line to the new major version, and mount a
   new volume, `pgdata18`, added under `volumes:`. Mount it where the new image keeps its data: its notes give the path
   (`PGDATA`), which a major version may move. Leave `pgdata` declared.
4. `./bin/up`. The new server starts with an empty database.
5. `./bin/restore --replace /backups/<the dump from step 1>`. It prints the row count of every table.
6. Compare those counts with the ones `./bin/backup` saw: run
   `docker compose exec -T backup sh /opt/backup/row-counts.sh` and keep both outputs.

**Roll back** at any point before you remove the old volume: put the image pins and the volume mount back (`git
checkout compose.yaml backup/Dockerfile`), then `./bin/up`. The old server starts on its old, untouched data.

Remove the old volume only after the new version has run through at least one nightly backup:
`docker volume rm corvane_pgdata`.

## nginx configuration

Every file in `nginx/` is mounted read-only, so a change takes effect on a reload, without a restart:

```sh
node bin/infra.mjs check              # headers on every location, rate limits, logs, TLS
docker compose exec nginx nginx -t    # nginx's own syntax check, against the running image
docker compose exec nginx nginx -s reload
```

If `nginx -t` fails, nginx keeps serving the configuration it already has. **Roll back** with `git checkout nginx/` and
the same reload.

## Certificates

`./bin/up` writes a self-signed certificate for `localhost` into `nginx/certs/` when there is none. Before the stack
faces the internet, replace it with a real one:

```sh
cp /path/to/fullchain.pem nginx/certs/fullchain.pem
cp /path/to/privkey.pem nginx/certs/privkey.pem
sudo chown 101:101 nginx/certs/privkey.pem    # nginx runs as uid 101
chmod 0400 nginx/certs/privkey.pem
docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload
```

`nginx/certs/` is listed in `.gitignore`, and `infra check` refuses a private key anywhere in the files a commit would
carry.

## When a rollback is not enough

If an upgrade changed the data itself, roll the software back first, then restore the dump taken before the change:

```sh
docker compose stop app               # nothing writes while the restore runs
./bin/restore --replace latest
docker compose start app
```

`--replace` does not drop the database first. It restores the dump, in a single transaction, into a new database beside the
live one, checks it, then closes the open connections and swaps the names; the old database is dropped once the swap has
succeeded. A restore that fails leaves the live database as it was.
