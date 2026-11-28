# Contributing

Thank you for helping improve ligatrix-infra.

## Run and test

You need Node.js 20 or later for the checks and the tests; there is nothing to install. Docker with the Compose plugin
runs the stack itself and the restore drill.

```sh
node bin/infra.mjs check
npm test
npm run lint
npm run example
sh ci/restore-drill.sh        # needs Docker; removes its containers and volumes when it ends
```

Shell scripts are POSIX `sh`. They must pass `sh -n` and `shellcheck --shell=sh`, and run under `dash` as well as
`bash`: Debian and Ubuntu's `sh` is `dash`, and the images run BusyBox `sh`.

## Branches

- Branch from `main`, with a short descriptive name: `fix/restore-checksum-path`, `feat/offsite-copy`.
- Keep one change per branch, and rebase on `main` before opening a pull request.

## Commit style

- Write the subject in the imperative, under 72 characters: « Add an off-host copy to the backup service ».
- Use the body to say why the change is needed and what it replaces.
- Keep commits logical: a refactor and a behaviour change go in separate commits.

## Pull request checklist

- [ ] `npm test`, `npm run lint` and `npm run example` pass on Node.js 20 and 22
- [ ] A new check has a test that breaks the real configuration in exactly that way and sees it reported
- [ ] A change to a backup or restore script keeps the CI restore job green
- [ ] An image pin moves both tag and digest, and `node bin/infra.mjs check` passes
- [ ] README, `docs/` and `CHANGELOG.md` updated where behaviour changed
- [ ] No new runtime dependencies
