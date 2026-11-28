# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |
| < 0.1 | No |

## Reporting a vulnerability

Please do not open a public issue. Email **info@ligatrix.com** with:

- a description of the issue and its impact;
- the steps, or the change to `compose.yaml`, nginx or `.env`, that reproduces it;
- the version of ligatrix-infra, Docker and Compose you used;
- any suggested fix, if you have one.

We acknowledge every report within 2 business days, keep you informed while we work on a fix, and credit you in the release
notes if you wish.

## What the defaults protect, and what they do not

- `.env` holds the database password and is never committed; `infra check` fails if it is in the files a commit would
  carry, or if `.env.example` gives a secret a value.
- The certificate `./bin/up` writes is self-signed and valid for 30 days. It is for a first run on your own machine only;
  install a real one before the stack faces the internet ([docs/upgrade-and-rollback.md](docs/upgrade-and-rollback.md)).
- Dumps are kept in a volume on the same host as the database. Copy them off the host
  ([docs/backup-and-restore.md](docs/backup-and-restore.md)); this repository does not do it for you.
- Pulled images are pinned by digest, so they do not change under you, which also means they do not receive security
  fixes until the pin is moved. Move the pins when the base images publish fixes.
