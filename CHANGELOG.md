# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-11-28

### Added

- A Compose stack of four services: nginx, a small Node.js service, PostgreSQL 17 and a backup service. Every service runs
  as a non-root user with a read-only root file system and tmpfs for what it writes, drops every Linux capability, sets
  `no-new-privileges` and has a healthcheck. The database has no published port and sits on an internal network.
- nginx with TLS 1.2 and 1.3 only, HSTS, a Content Security Policy with `frame-ancestors`, `X-Content-Type-Options`,
  `Referrer-Policy` and `Permissions-Policy` on every response, error pages included; `server_tokens off`; rate limits on
  `/api/` and on pages; a JSON access log that records no request header and no query string.
- A multi-stage image for the service, with no package manager in the runtime stage. Every pulled image is pinned by
  version and digest.
- Nightly backups: `backup.sh` dumps in custom format, refuses an empty dump or one with no table data, writes a SHA-256
  beside each dump and keeps the newest `BACKUP_KEEP`. `schedule.sh` runs it daily at `BACKUP_AT`, and the service turns
  unhealthy after a failed backup.
- `restore.sh`: refuses a missing, empty, unreadable or checksum-mismatched dump before touching the database, refuses to
  overwrite a database that holds tables unless `--replace` is given, restores in one transaction and prints the row
  count of every table.
- `./bin/up`, `./bin/down`, `./bin/logs`, `./bin/backup` and `./bin/restore`. `./bin/up` writes `.env` with a random
  database password and a development certificate when they are missing.
- `infra check`: the configuration checks, each problem reported at its file and line. `infra plan`: the next backups and
  a dry run of the next one. Both take `--json`.
- The restore drill (`ci/restore-drill.sh`), run by CI on every push: bring the stack up, seed the Corvane demo rows, back
  up, drop the database, restore, compare the row count of every table.
- CI on Node.js 20 and 22 for lint, tests and the example; shellcheck, `docker compose config`, `nginx -t` in the
  official nginx image and the image builds.
- `docs/upgrade-and-rollback.md` and `docs/backup-and-restore.md`.

[0.1.0]: https://github.com/ligatrix-com/ligatrix-infra/releases/tag/v0.1.0
