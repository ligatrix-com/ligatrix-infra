// The backup scripts are run with sh here, the way the container runs them.
// pg_dump and pg_restore are not needed: every case below is decided before
// a PostgreSQL tool would run, or uses a stand-in on PATH that says so.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkBackups, nextWait, parseAt, runScript } from "../src/backup-checks.mjs";
import { parseEnvFile } from "../src/env.mjs";
import { parseYaml } from "../src/yaml.mjs";
import { ROOT, messages, read } from "./helpers.mjs";

const SCRIPTS = join(ROOT, "backup");
const scratch = mkdtempSync(join(tmpdir(), "infra-backup-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let folders = 0;
function folder() {
  folders += 1;
  const dir = join(scratch, `case-${folders}`);
  mkdirSync(dir);
  return dir;
}

const base = (dir) => ({ BACKUP_DIR: dir, POSTGRES_DB: "corvane", POSTGRES_USER: "corvane" });
const restore = (dir, args, env = {}) => runScript(join(SCRIPTS, "restore.sh"), args, { ...base(dir), ...env });
const backup = (dir, args, env = {}) => runScript(join(SCRIPTS, "backup.sh"), args, { ...base(dir), ...env });
const stamp = (day) => `2026110${day}T023000Z`;

test("restore.sh refuses an empty dump before touching the database", () => {
  const dir = folder();
  writeFileSync(join(dir, "corvane-20261124T023000Z.dump"), "");
  const run = restore(dir, [join(dir, "corvane-20261124T023000Z.dump")], { PATH: "/usr/bin:/bin" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /restore: refused: .*corvane-20261124T023000Z\.dump is empty \(0 bytes\); nothing was restored/);
});

test("restore.sh refuses a missing file and a folder", () => {
  const dir = folder();
  assert.match(restore(dir, [join(dir, "nope.dump")]).stderr, /does not exist/);
  assert.equal(restore(dir, [join(dir, "nope.dump")]).status, 1);
  assert.match(restore(dir, [dir]).stderr, /is not a regular file/);
});

test("restore.sh refuses a dump with no checksum, or one that does not match", () => {
  const dir = folder();
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "PGDMP not really a dump");
  assert.match(restore(dir, [dump]).stderr, /has no \.sha256 beside it/);
  writeFileSync(`${dump}.sha256`, `${"0".repeat(64)}  corvane-20261124T023000Z.dump\n`);
  const run = restore(dir, [dump]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /does not match its checksum/);
});

test("restore.sh latest refuses when there is no dump at all", () => {
  const dir = folder();
  const run = restore(dir, ["latest"]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no dump named corvane-\*\.dump/);
});

test("restore.sh refuses a dump pg_restore cannot read", () => {
  const dir = folder();
  const bin = folder();
  writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\necho 'pg_restore: error: input file does not appear to be a valid archive' >&2\nexit 1\n");
  chmodSync(join(bin, "pg_restore"), 0o755);
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "not a dump");
  const run = restore(dir, ["--no-checksum", dump], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /is not a pg_dump custom-format archive/);
});

test("restore.sh refuses a dump with no table data unless told to allow it", () => {
  const dir = folder();
  const bin = folder();
  writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\necho '; Archive created at 2026-11-24'\necho '215; 1259 16389 TABLE public customers corvane'\n");
  chmodSync(join(bin, "pg_restore"), 0o755);
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "schema only");
  const run = restore(dir, ["--no-checksum", dump], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /holds no table data \(pass --allow-empty/);
});

// Stand-ins for the PostgreSQL tools that write every call to a log, so the
// order of what restore.sh does to which database can be read back. The psql
// stand-in answers the questions restore.sh asks: the target exists and holds
// 5 tables, the two working names are free, and the new database holds
// FRESH_TABLES tables (5 unless the case says otherwise).
function standIns({ restoreFails = false } = {}) {
  const bin = folder();
  const log = join(bin, "calls.log");
  const tool = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}`);
    chmodSync(join(bin, name), 0o755);
  };
  tool("psql", `prev=''; c=''; db=''
for a; do case $prev in -c) c=$a ;; -d) db=$a ;; esac; prev=$a; done
if [ -n "$c" ]; then sql=$c; else sql=$(cat); fi
printf 'psql -d %s: %s\\n' "$db" "$(printf '%s' "$sql" | tr '\\n' ' ')" >>"${log}"
case $sql in
  *"datname = :'db'"*) echo 1 ;;
  *"datname IN"*) echo 0 ;;
  *pg_tables*) case $db in *_restore_*) echo "\${FRESH_TABLES:-5}" ;; *) echo 5 ;; esac ;;
esac
`);
  tool("createdb", `echo "createdb $*" >>"${log}"\n`);
  tool("dropdb", `echo "dropdb $*" >>"${log}"\n`);
  tool("pg_restore", `case " $* " in *" --list "*)
  for t in customers products orders order_lines payments; do echo "3300; 0 16400 TABLE DATA public $t corvane"; done
  exit 0 ;;
esac
echo "pg_restore $*" >>"${log}"
${restoreFails ? 'echo "pg_restore: error: could not read from input file: end of file" >&2; exit 1' : "exit 0"}
`);
  return { env: { PATH: `${bin}:${process.env.PATH}` }, calls: () => readFileSync(log, "utf8").trim().split("\n") };
}

test("restore.sh --replace that fails in pg_restore never drops or renames the target", () => {
  const dir = folder();
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "PGDMP");
  const tools = standIns({ restoreFails: true });
  const run = restore(dir, ["--replace", "--no-checksum", dump], tools.env);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /refused: pg_restore could not restore corvane-20261124T023000Z\.dump; corvane was not touched/);
  const calls = tools.calls();
  assert.match(calls.find((c) => c.startsWith("pg_restore")), /--dbname=corvane_restore_\d+ /);
  assert.deepEqual(calls.filter((c) => /RENAME|ALLOW_CONNECTIONS|^dropdb (?!.*corvane_restore_)/.test(c)), []);
  assert.match(calls.at(-1), /^dropdb --force --if-exists --no-password corvane_restore_\d+$/);
});

test("restore.sh --replace refuses the swap when the new database holds fewer tables than the dump", () => {
  const dir = folder();
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "PGDMP");
  const tools = standIns();
  const run = restore(dir, ["--replace", "--no-checksum", dump], { ...tools.env, FRESH_TABLES: "2" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /the new database holds 2 tables but the dump has data for 5; corvane was not touched/);
  assert.deepEqual(tools.calls().filter((c) => /RENAME|ALLOW_CONNECTIONS/.test(c)), []);
});

test("restore.sh --replace restores beside the target, swaps the names, then drops the old one", () => {
  const dir = folder();
  const dump = join(dir, "corvane-20261124T023000Z.dump");
  writeFileSync(dump, "PGDMP");
  const tools = standIns();
  const run = restore(dir, ["--replace", "--no-checksum", dump], tools.env);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /restore: done: corvane restored from corvane-20261124T023000Z\.dump/);
  const calls = tools.calls();
  const at = (re) => calls.findIndex((c) => re.test(c));
  const order = [/^createdb .*corvane_restore_\d+$/, /^pg_restore .*--dbname=corvane_restore_/, /psql -d corvane_restore_\d+: .*pg_tables/,
    /ALLOW_CONNECTIONS false/, /BEGIN; ALTER DATABASE :"db" RENAME TO :"previous"; ALTER DATABASE :"fresh" RENAME TO :"db"; COMMIT;/,
    /^dropdb --force --no-password corvane_previous_\d+$/].map(at);
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), `out of order: ${order} in\n${calls.join("\n")}`);
  assert.deepEqual(calls.filter((c) => /^dropdb .*corvane$/.test(c)), [], "the target itself is never dropped");
});

test("restore.sh rejects unknown options and extra arguments with exit 2", () => {
  const dir = folder();
  assert.equal(restore(dir, []).status, 2);
  assert.equal(restore(dir, ["--force", "x.dump"]).status, 2);
  assert.equal(restore(dir, ["a.dump", "b.dump"]).status, 2);
});

test("backup.sh --dry-run says what it would do and writes nothing", () => {
  const dir = folder();
  const run = backup(dir, ["--dry-run"], { BACKUP_STAMP: "20261125T023000Z", BACKUP_KEEP: "7" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /database corvane on db:5432 as corvane/);
  assert.match(run.stdout, new RegExp(`keep    ${dir}/corvane-20261125T023000Z\\.dump, with a \\.sha256 beside it`));
  assert.match(run.stdout, /the newest 7 dumps stay/);
  assert.deepEqual(readdirSync(dir), []);
});

test("backup.sh --prune keeps the newest BACKUP_KEEP dumps and their checksums", () => {
  const dir = folder();
  for (let day = 1; day <= 9; day += 1) {
    writeFileSync(join(dir, `corvane-${stamp(day)}.dump`), "dump");
    writeFileSync(join(dir, `corvane-${stamp(day)}.dump.sha256`), "sum");
  }
  writeFileSync(join(dir, "other-20261101T023000Z.dump"), "another database's dump");
  writeFileSync(join(dir, "corvane-notes.dump"), "not a dated dump");
  const run = backup(dir, ["--prune"], { BACKUP_KEEP: "3" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /keeping the newest 3 of 9 dumps \(BACKUP_KEEP=3\)/);
  assert.deepEqual(readdirSync(dir).sort(), [
    "corvane-20261107T023000Z.dump",
    "corvane-20261107T023000Z.dump.sha256",
    "corvane-20261108T023000Z.dump",
    "corvane-20261108T023000Z.dump.sha256",
    "corvane-20261109T023000Z.dump",
    "corvane-20261109T023000Z.dump.sha256",
    "corvane-notes.dump",
    "other-20261101T023000Z.dump",
  ]);
});

for (const keep of ["0", "-1", "07", "two"]) {
  test(`backup.sh refuses BACKUP_KEEP="${keep}" with exit 2 and removes nothing`, () => {
    const dir = folder();
    writeFileSync(join(dir, `corvane-${stamp(1)}.dump`), "dump");
    const run = backup(dir, ["--prune"], { BACKUP_KEEP: keep });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /BACKUP_KEEP must be a whole number of at least 1/);
    assert.deepEqual(readdirSync(dir), [`corvane-${stamp(1)}.dump`]);
  });
}

test("backup.sh refuses an empty dump and keeps the older ones", () => {
  const dir = folder();
  const bin = folder();
  writeFileSync(join(bin, "pg_dump"), "#!/bin/sh\nfor arg; do case $arg in --file=*) : > \"${arg#--file=}\" ;; esac; done\n");
  chmodSync(join(bin, "pg_dump"), 0o755);
  writeFileSync(join(dir, `corvane-${stamp(1)}.dump`), "good older dump");
  const run = backup(dir, [], { PATH: `${bin}:${process.env.PATH}`, BACKUP_KEEP: "1", BACKUP_STAMP: stamp(2) });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /empty/);
  assert.deepEqual(readdirSync(dir), [`corvane-${stamp(1)}.dump`]);
});

test("backup.sh refuses a dump of a database with no table data", () => {
  const dir = folder();
  const bin = folder();
  writeFileSync(join(bin, "pg_dump"), "#!/bin/sh\nfor arg; do case $arg in --file=*) echo PGDMP > \"${arg#--file=}\" ;; esac; done\n");
  writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\necho '215; 1259 16389 TABLE public customers corvane'\n");
  chmodSync(join(bin, "pg_dump"), 0o755);
  chmodSync(join(bin, "pg_restore"), 0o755);
  writeFileSync(join(dir, `corvane-${stamp(1)}.dump`), "good older dump");
  const run = backup(dir, [], { PATH: `${bin}:${process.env.PATH}`, BACKUP_KEEP: "1", BACKUP_STAMP: stamp(2) });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /holds no table data; nothing kept, nothing pruned/);
  assert.deepEqual(readdirSync(dir), [`corvane-${stamp(1)}.dump`]);
});

test("schedule.sh and the checker agree on when the next backup runs", () => {
  const cases = [
    ["02:30", Date.parse("2026-11-24T00:00:00Z") / 1000, 9000],
    ["02:30", Date.parse("2026-11-24T02:30:00Z") / 1000, 86400],
    ["02:30", Date.parse("2026-11-24T02:30:01Z") / 1000, 86399],
    ["08:09", Date.parse("2026-11-24T00:00:00Z") / 1000, 29340],
    ["00:00", Date.parse("2026-11-24T23:59:59Z") / 1000, 1],
  ];
  for (const [at, epoch, expected] of cases) {
    const run = runScript(join(SCRIPTS, "schedule.sh"), ["--next-wait", String(epoch)], { BACKUP_AT: at });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(Number(run.stdout.trim()), expected, `${at} from ${epoch}`);
    assert.equal(nextWait(parseAt(at), epoch), expected);
  }
});

for (const at of ["24:00", "2:30", "02:60", "noon"]) {
  test(`schedule.sh refuses BACKUP_AT="${at}" with exit 2`, () => {
    const run = runScript(join(SCRIPTS, "schedule.sh"), ["--next-wait", "0"], { BACKUP_AT: at });
    assert.equal(run.status, 2);
    assert.equal(parseAt(at), null);
  });
}

test("schedule.sh --health is unhealthy before the schedule starts and after a failed backup", () => {
  const state = folder();
  assert.equal(runScript(join(SCRIPTS, "schedule.sh"), ["--health"], { STATE_DIR: state }).status, 1);
  writeFileSync(join(state, "next"), String(Math.floor(Date.now() / 1000) + 3600));
  assert.equal(runScript(join(SCRIPTS, "schedule.sh"), ["--health"], { STATE_DIR: state }).status, 0);
  writeFileSync(join(state, "last"), "failed at 2026-11-24T02:30:00Z (exit 1)");
  assert.equal(runScript(join(SCRIPTS, "schedule.sh"), ["--health"], { STATE_DIR: state }).status, 1);
  writeFileSync(join(state, "last"), "ok at 2026-11-25T02:30:04Z");
  assert.equal(runScript(join(SCRIPTS, "schedule.sh"), ["--health"], { STATE_DIR: state }).status, 0);
});

const COMPOSE = read("compose.yaml");
const VARS = parseEnvFile(read(".env.example"));

test("the stack's backup service is scheduled, retained and runs its scripts", () => {
  const result = checkBackups(parseYaml(COMPOSE), { root: ROOT, vars: VARS });
  assert.deepEqual(messages(result), []);
  assert.equal(result.facts.live, true);
  assert.equal(result.facts.backupAt, "02:30");
  assert.equal(result.facts.keep, 14);
  assert.equal(result.facts.volume, "backups");
  assert.match(result.facts.refusal, /is empty \(0 bytes\)/);
});

test("a stack with no backup service fails", () => {
  const doc = parseYaml(COMPOSE);
  delete doc.services.backup;
  assert.match(messages(checkBackups(doc, { root: ROOT, vars: VARS })).join("\n"), /no backup service is defined/);
});

test("a bad schedule, no retention or dumps off the volume are reported", () => {
  const vars = parseEnvFile(read(".env.example").replace("BACKUP_AT=02:30", "BACKUP_AT=25:00").replace("BACKUP_KEEP=14", "BACKUP_KEEP=0"));
  const doc = parseYaml(COMPOSE.replace("      - backups:/backups\n", "      - /srv/elsewhere:/srv\n"));
  const found = messages(checkBackups(doc, { root: ROOT, vars, live: false })).join("\n");
  assert.match(found, /BACKUP_AT is "25:00"/);
  assert.match(found, /BACKUP_KEEP is "0"/);
  assert.match(found, /\/backups is not on a named volume/);
});

test("the check fails when restore.sh stops refusing empty dumps", () => {
  const copy = folder();
  for (const name of ["env.sh", "backup.sh", "row-counts.sh", "schedule.sh"]) writeFileSync(join(copy, name), read(`backup/${name}`));
  writeFileSync(join(copy, "restore.sh"), read("backup/restore.sh").replace('[ -s "$file" ] || refuse "$file is empty (0 bytes)"', ": no size check"));
  const doc = parseYaml(COMPOSE.replace("      context: backup\n", `      context: ${copy}\n`));
  const found = messages(checkBackups(doc, { root: "/", vars: VARS })).join("\n");
  assert.match(found, /restore\.sh an empty dump gave exit 1 and ".*has no \.sha256 beside it.*", not the empty-dump refusal/);
});
