# ligatrix-infra

Hardened container, PostgreSQL and nginx, with nightly backups proven by a real restore.

![CI](https://github.com/ligatrix-com/ligatrix-infra/actions/workflows/ci.yml/badge.svg)

![The stack, the checks on its configuration and the backup plan](docs/infra.svg)

## Why

A business system is only as good as the day after something goes wrong. A bad upgrade, a deleted table, a disk that
fails: what matters then is whether the system comes back, how fast, and with how much of the data. Most teams have
backups. Few have ever restored one, so they find out on the worst day whether the backups were any good.

This repository is a small production stack built around that question:

- **Backups that are tested, not assumed.** Every night the database is dumped, checked and kept with a checksum. On every
  push, CI backs it up, deletes the database, restores it from the dump and compares the row count of every table. That
  CI job is what "proven by a real restore" means here.
- **Locked down by default.** Each service runs as an unprivileged user on a read-only file system, with no Linux
  capabilities and no way to gain any. The database is not reachable from outside. The web server sends the browser
  security headers on every response.
- **Checked, not trusted.** `infra check` reads the configuration and refuses it when any of that stops being true: a
  service running as root, a page missing a header, an image that can change under its tag, a password in a committed
  file, a backup schedule that would never run.
- **Easy to run, easy to undo.** One command brings it up and waits until every part is healthy. The runbook says how to
  upgrade each part and the one command that rolls it back.

## Quick start

Node.js 20 or later runs the checks and the tests, with nothing to install. Docker with the Compose plugin runs the stack,
and `./bin/up` uses `openssl` to write the development certificate.

```sh
git clone https://github.com/ligatrix-com/ligatrix-infra.git && cd ligatrix-infra
npm test
npm run example
./bin/up
```

`./bin/up` writes `.env` with a random database password and a self-signed certificate for `localhost` the first time,
builds the images, starts the four services and returns when all of them report healthy. The page is then at
<https://localhost/> (the certificate is self-signed, so the browser asks once).

```sh
./bin/logs            # follow every service's log
./bin/backup          # take a backup now
./bin/restore latest  # restore the newest backup into an empty database
./bin/down            # stop; the database and the backups stay in their volumes
```

## What runs

| Service | Image | What it does |
| --- | --- | --- |
| `nginx` | `nginxinc/nginx-unprivileged` 1.30.6, as uid 101 | TLS, security headers, rate limits, JSON access log; the only service with a published port. |
| `app` | built from `app/`, on `node` 22.23.5, as uid 1000 | The Corvane order desk: one page, `/api/status`, and the `/healthz` and `/readyz` probes Docker uses. |
| `db` | `postgres` 17.12, as uid 70 | The database, on the `pgdata` volume, reachable only on the internal network. |
| `backup` | built from `backup/`, on the same `postgres` image, as uid 70 | The nightly backup into the `backups` volume, and the restore. |

Every service sets `read_only: true` with tmpfs for what it writes, `cap_drop: [ALL]`, `no-new-privileges:true` and a
healthcheck. The app has no npm dependencies at all; its readiness check opens a TCP connection to the database and
closes it.

## Usage

### `infra check [dir] [--json]`

Reads `compose.yaml`, the nginx configuration it mounts, the Dockerfiles it builds and every file a commit would carry,
and exits 1 with each problem at its file and line:

This is `npm run example` checking a copy of the stack with two mistakes added on purpose: a header added to `/api/` and
the app running as root. The stack as it ships passes every check.

```text
# Now add one header to /api/ and run the app as root.

$ infra check corvane
FAIL  Services          4 services: non-root, read-only, no capabilities
      compose.yaml:64  app runs as root (user: 0:0)
FAIL  Security headers  5 headers on 5 locations, 2 servers
      nginx/conf.d/app.conf:60  location /api/ (8443): its own add_header drops all 5 headers
ok    nginx settings    server_tokens off; /api/ limited to 10r/s, burst 20
ok    Images            3 pulled images pinned by version and digest
ok    Secrets           73 files scanned; .env ignored, example empty
ok    Backups           daily at 02:30 UTC, newest 14 kept
2 problems in 599 checks.
```

| Group | What it refuses |
| --- | --- |
| Services | A service with no user or a root user, without `read_only: true`, that keeps a capability or adds one back, without `no-new-privileges:true`, with no healthcheck or a disabled one; a privileged service, a host network, PID or IPC namespace, the Docker socket mounted, a literal password in `environment`, a published database port. |
| Security headers | A location, or a server without locations, that does not send `Strict-Transport-Security` (at least one year), `Content-Security-Policy` (with `default-src` and `frame-ancestors`), `X-Content-Type-Options: nosniff`, a `Referrer-Policy` that does not send full addresses to other sites, and a `Permissions-Policy`, each with `always` so error pages carry it too. nginx's inheritance is applied: one `add_header` in a location drops every header its server sets, and the check says so. |
| nginx settings | `server_tokens` not off, an `/api/` location with no `limit_req` or one naming an undefined zone, a log format that records request headers, cookies or query strings, an access log in the built-in format, and `ssl_protocols` older than TLS 1.2. |
| Images | A tag missing, `latest`, or less than major.minor; a pulled image, or a Dockerfile `FROM`, without a `sha256` digest; a `FROM` taken from a build argument. |
| Secrets | `.env` not in `.gitignore` or present in the files a commit would carry; a value for a secret in `.env.example`; a private key, a cloud access key, a GitHub or Slack token, or a password inside an address in any file; a literal value for a setting named like a password, token or key in an env file, YAML, shell script, Dockerfile or nginx file. |
| Backups | No backup service, a `BACKUP_AT` that is not `HH:MM`, a `BACKUP_KEEP` under 1, dumps that are not on a named volume, a backup service that does not wait for the database, a missing script. It then runs `restore.sh` on an empty file and fails unless it is refused, and runs `schedule.sh --next-wait` and fails unless it agrees with its own reckoning of the next run. |

A check that finds nothing to look at fails rather than passing: no services, no nginx location, no file scanned.

### `infra plan [dir] [--now <time>] [--json]`

Prints when the next backups run, what they will be called, how many are kept, and what `backup.sh --dry-run` itself
says it would do (shown under [The example](#the-example)).

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every check passed, or the plan was printed |
| `1` | At least one check failed |
| `2` | Wrong usage, or `compose.yaml` cannot be read or parsed |

### From code

```js
import { checkStack, backupPlan, formatCheck } from "@ligatrix/infra";

const result = checkStack(".");
if (!result.ok) process.stdout.write(`${formatCheck(result).join("\n")}\n`);
const plan = backupPlan(".", { now: new Date() });
```

Types are in `src/index.d.ts`.

## Configuration

Settings live in `.env`, which is never committed; `.env.example` lists them all with the password left empty.

| Variable | Default | Meaning |
| --- | --- | --- |
| `POSTGRES_DB`, `POSTGRES_USER` | `corvane` | The database and its owner. |
| `POSTGRES_PASSWORD` | random, written by `./bin/up` | The owner's password. Read by the database and the backup service only. |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | The host ports nginx is published on. HTTP redirects to HTTPS. |
| `APP_TAG` | `0.1.0` | The service image's tag: an upgrade moves it, a rollback moves it back. |
| `BACKUP_AT` | `02:30` | The time of the nightly backup, in UTC. |
| `BACKUP_KEEP` | `14` | How many dumps are kept. |

The rate limits (10 requests a second with a burst of 20 on `/api/`, 30 a second on pages), the Content Security Policy
and the other headers are in `nginx/conf.d/app.conf` and `nginx/snippets/`. Change them there; `infra check` tells you if
a change dropped a header from any location.

Runbooks: [backup and restore](docs/backup-and-restore.md), and [upgrade and rollback](docs/upgrade-and-rollback.md) for
the service, nginx, PostgreSQL minor and major versions, configuration and certificates.

## The example

`npm run example` copies the stack into a temporary folder, checks it, prints the backup plan, then makes two mistakes
people make and shows the check refusing them, and finally hands `restore.sh` an empty dump. It exits 1 if any step does
not do what it should, and CI runs it on every push. Its checks appear under Usage; the rest of its output is:

```text
$ infra plan corvane --now 2026-11-24T12:00:00Z
Backups run daily at 02:30 UTC (service backup).
Kept: the newest 14, on the backups volume at /backups.
Next runs:
  2026-11-25T02:30:00Z  corvane-20261125T023000Z.dump
  2026-11-26T02:30:00Z  corvane-20261126T023000Z.dump
  2026-11-27T02:30:00Z  corvane-20261127T023000Z.dump
backup: dry run, nothing is written
  dump    pg_dump --format=custom --no-password
          database corvane on db:5432 as corvane
  into    /backups/.partial-corvane-20261125T023000Z.dump
  check   pg_restore --list shows table data, or the dump is refused
  keep    /backups/corvane-20261125T023000Z.dump, with a .sha256 beside it
  prune   the newest 14 dumps stay, older ones are removed
Restore the newest with: ./bin/restore latest

$ sh backup/restore.sh corvane-20261124T023000Z.dump   # 0 bytes
restore: refused: corvane-20261124T023000Z.dump is empty (0 bytes); nothing was restored
```

The data is the order desk of Corvane Supply Co., a fictional distributor used in this demo.
[`examples/corvane/`](examples/corvane/) holds its schema and seed rows (12 customers, 16 products, 48 orders, 144 order
lines, 24 payments, amounts in integer cents) and the row counts the restore drill must get back.

## The restore drill

`sh ci/restore-drill.sh`, run by the `restore` job in CI on every push:

1. `./bin/up`, then checks that every service runs as the uid `compose.yaml` names, and that the five security headers
   arrive through nginx;
2. loads the Corvane schema and rows into the database and checks their row counts;
3. takes a backup with the backup service's own `backup.sh`, and checks the dump against its SHA-256;
4. hands `restore.sh` an empty file and fails if it is not refused;
5. drops the database and checks that it is gone;
6. restores the newest dump with `restore.sh`;
7. compares the row count of every table with `examples/corvane/expected-counts.txt`, and fails on any difference;
8. restores again with `restore.sh` and no flag, and fails unless it is refused, then with `--replace` over the database
   just restored, compares the row counts again and fails if a `_restore_` or `_previous_` database is left beside it;
9. inserts one more customer and checks it gets id 13, so the restored sequences carry on where they stopped.

It needs only Docker and curl, and removes its containers and volumes when it ends.

## Design notes

- **A shell loop, not cron.** BusyBox `crond` must run as root to switch users. The schedule is a POSIX `sh` loop that
  computes the seconds to the next `BACKUP_AT` (a UTC day is always 86,400 seconds in POSIX time), so the backup
  service runs as uid 70 like the database. The arithmetic is tested against the checker's own.
- **The backup tools are the database's.** The backup image is built from the same pinned `postgres` image as the
  database, so `pg_dump` and `pg_restore` are always at the server's exact version.
- **A bad dump never pushes out a good one.** An empty dump, or one with no table data, is refused before retention
  runs, so a database emptied by mistake cannot rotate the good backups out of the window.
- **Refuse before connecting.** `restore.sh` checks the file's size, its checksum and its table of contents before it
  opens a connection, and refuses to overwrite a database that holds tables unless told to.
- **Restore beside, then swap.** The dump is restored, in one transaction, into a new database next to the live one and
  checked there. Only then are the two names swapped, in one transaction, and the old database dropped. A restore that
  fails at any step before the swap leaves the live database as it was, never empty.
- **Pinned twice.** Each pulled image is pinned by a version tag, which says what it is, and by a digest, which keeps
  the bytes the same on every host. A minor upgrade moves both.
- **Headers checked the way nginx applies them.** An `add_header` in a location replaces, not extends, the headers
  of its server. The checker follows `include` into the mounted files and applies that rule, so it fails a location
  that lost its headers even though every header is still written in the configuration.
- **Logs without secrets.** The access log is one JSON object per request, with the path but not the query string and
  no request header, so tokens and personal details sent in either never reach the logs.
- **No dependencies.** The checker is plain Node.js, with its own reader for the part of YAML that Compose files use. It
  refuses anchors, tags, block scalars and other features it does not read, with the line, rather than guessing.

## Testing

```sh
npm test
npm run lint
```

108 tests on `node:test`. Each check is driven by a mutation of the real `compose.yaml`, nginx configuration or
`.env.example` and must report it at its line: a root user, a writable root, a kept or added capability, a missing
healthcheck, the Docker socket, a published database port, a header dropped by inheritance, a short HSTS, a CSP without
`frame-ancestors`, a log format recording a header, an unpinned image, a private key, a cloud key, a token, a password in
an address. The backup scripts run under `sh` with stand-ins for the PostgreSQL tools: the empty, missing,
mismatched, unreadable and empty-of-data refusals, a `--replace` whose restore fails or comes back short and never
touches the live database, the order of the swap, retention keeping exactly `BACKUP_KEEP`, an invalid `BACKUP_KEEP` or
`BACKUP_AT` refused, and the schedule's arithmetic. The service is tested over HTTP, with its readiness following a
database that stops. The CLI is tested in-process and as a real process.

CI runs the tests, the lint and `npm run example` on Node.js 20 and 22; a second job runs shellcheck, `docker compose
config`, `nginx -t` in the official nginx image and the image builds; a third runs the restore drill.

## Part of six

One example company, Corvane Supply Co., runs through six systems that work together:
[handover](https://github.com/ligatrix-com/ligatrix-handover) ·
[ledger](https://github.com/ligatrix-com/ligatrix-ledger) ·
[invoicing](https://github.com/ligatrix-com/ligatrix-invoicing) ·
[portal](https://github.com/ligatrix-com/ligatrix-portal) ·
[integrations](https://github.com/ligatrix-com/ligatrix-integrations) ·
[infra](https://github.com/ligatrix-com/ligatrix-infra).

## Versioning and support

Releases follow [Semantic Versioning](https://semver.org). While the version is 0.x, a minor release may change the
command-line output, the programmatic API or the stack's defaults; every change is listed in the
[changelog](CHANGELOG.md), with the upgrade steps it needs. The latest 0.2.x release is supported; report security
problems as described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE), Copyright (c) 2026 Ligatrix LLC.

---
Built and maintained by the [Ligatrix](https://ligatrix.com) team. We build systems like this for companies: [book a call](https://ligatrix.com/contact/sales).
