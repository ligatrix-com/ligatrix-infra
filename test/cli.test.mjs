import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { backupPlan } from "../src/plan.mjs";
import { VERSION, run } from "../src/cli.mjs";
import { checkStack } from "../src/check.mjs";
import { ROOT, copyStack, read } from "./helpers.mjs";

function capture(args) {
  const out = [];
  const err = [];
  const code = run(args, { stdout: (text) => out.push(text), stderr: (text) => err.push(text) });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

test("infra check passes on this repository and says how much it checked", () => {
  const { code, stdout } = capture(["check", ROOT]);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /^ok {4}Services {10}4 services/m);
  assert.match(stdout, /^\d{3,} checks passed\.$/m);
  for (const title of ["Services", "Security headers", "nginx settings", "Images", "Secrets", "Backups"]) assert.match(stdout, new RegExp(`^ok {4}${title}`, "m"));
});

test("infra check exits 1 and names the file and line of each problem", () => {
  const stack = copyStack();
  try {
    stack.edit("nginx/conf.d/app.conf", "limit_req zone=api burst=20 nodelay;", 'limit_req zone=api burst=20 nodelay;\n        add_header Cache-Control "no-store" always;');
    const { code, stdout } = capture(["check", stack.dir]);
    assert.equal(code, 1);
    assert.match(stdout, /^FAIL  Security headers/m);
    assert.match(stdout, /nginx\/conf\.d\/app\.conf:60 {2}location \/api\/ \(8443\): its own add_header drops all 5 headers/);
    assert.match(stdout, /^1 problem in \d+ checks\.$/m);
  } finally {
    stack.done();
  }
});

test("infra check --json gives the same result as data", () => {
  const { code, stdout } = capture(["check", ROOT, "--json"]);
  assert.equal(code, 0);
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.groups.map((group) => group.id), ["services", "headers", "nginx", "images", "secrets", "backups"]);
  assert.equal(result.totals.problems, 0);
});

test("a broken nginx include is reported as a failed check, not a crash", () => {
  const stack = copyStack();
  try {
    stack.edit("nginx/conf.d/app.conf", "include /etc/nginx/snippets/tls.conf;", "include /etc/nginx/snippets/missing.conf;");
    const result = checkStack(stack.dir);
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result.groups[1]), /include \/etc\/nginx\/snippets\/missing\.conf matches no file/);
  } finally {
    stack.done();
  }
});

test("infra plan lists the next three runs from a fixed time", () => {
  const { code, stdout } = capture(["plan", ROOT, "--now", "2026-11-24T12:00:00Z"]);
  assert.equal(code, 0);
  assert.match(stdout, /^Backups run daily at 02:30 UTC \(service backup\)\.$/m);
  assert.match(stdout, /2026-11-25T02:30:00Z {2}corvane-20261125T023000Z\.dump\n {2}2026-11-26T02:30:00Z {2}corvane-20261126T023000Z\.dump\n {2}2026-11-27T02:30:00Z/);
  assert.match(stdout, /^backup: dry run, nothing is written$/m);
  assert.match(stdout, /Restore the newest with: \.\/bin\/restore latest/);
});

test("the plan follows BACKUP_AT and BACKUP_KEEP from the env file", () => {
  const stack = copyStack();
  try {
    stack.edit(".env.example", "BACKUP_AT=02:30", "BACKUP_AT=23:15");
    stack.edit(".env.example", "BACKUP_KEEP=14", "BACKUP_KEEP=30");
    const plan = backupPlan(stack.dir, { now: Date.parse("2026-11-24T23:20:00Z") });
    assert.equal(plan.runs[0].at, "2026-11-25T23:15:00Z");
    assert.equal(plan.keep, 30);
    assert.ok(plan.dryRun.some((line) => line.includes("the newest 30 dumps stay")));
  } finally {
    stack.done();
  }
});

test("usage errors exit 2 with the usage text", () => {
  for (const args of [[], ["deploy"], ["check", "--bogus"], ["plan", ".", "--now", "yesterday"], ["check", "a", "b"]]) {
    const { code, stderr } = capture(args);
    assert.equal(code, 2, args.join(" "));
    assert.match(stderr, /usage: infra <command>/);
  }
  assert.equal(capture(["check", join(ROOT, "no-such-folder")]).code, 2);
});

test("--help and --version", () => {
  assert.match(capture(["--help"]).stdout, /^usage: infra/);
  assert.equal(capture(["--version"]).stdout, VERSION);
  assert.equal(VERSION, JSON.parse(read("package.json")).version);
});

test("the bin script runs the same command", () => {
  const run = spawnSync(process.execPath, [join(ROOT, "bin", "infra.mjs"), "check", ROOT], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /checks passed\./);
});

test("npm run example does every step it shows", () => {
  const run = spawnSync(process.execPath, [join(ROOT, "scripts", "example.mjs")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\$ infra check corvane\n(?:.*\n)*?2 problems in \d+ checks\./);
  assert.match(run.stdout, /restore: refused: corvane-20261124T023000Z\.dump is empty \(0 bytes\); nothing was restored/);
  assert.match(run.stdout, /Every step did what it should\.\n$/);
});
