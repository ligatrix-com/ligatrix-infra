// The checks and the backup plan, end to end, on a copy of this stack:
// check it, print the backup plan, then make two mistakes people make (an
// add_header in one location, which silently drops every security header
// there, and a service left running as root) and watch the check refuse
// them, then hand restore.sh an empty dump and watch it refuse that too.
//
// Runs in a temporary folder and exits 1 if any step does not do what it
// should, so CI runs it on every push.

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScript } from "../src/backup-checks.mjs";
import { run } from "../src/cli.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const work = await mkdtemp(join(tmpdir(), "infra-example-"));
const stack = join(work, "corvane");
const io = { stdout: (text) => process.stdout.write(`${text}\n`), stderr: (text) => process.stdout.write(`${text}\n`) };
const SKIP = new Set([".git", "node_modules", ".env", "certs", "backups", "var"]);

function step(args, expected) {
  process.stdout.write(`\n$ infra ${args.join(" ")}\n`);
  const code = run(args, io);
  if (code !== expected) throw new Error(`"infra ${args.join(" ")}" exited ${code}, expected ${expected}`);
}

async function edit(file, from, to) {
  const path = join(stack, file);
  const text = await readFile(path, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file}: expected "${from}" exactly once`);
  await writeFile(path, text.replace(from, to));
}

try {
  await cp(repo, stack, { recursive: true, filter: (source) => !SKIP.has(basename(source)) });
  process.chdir(work);
  await step(["check", "corvane"], 0);
  await step(["plan", "corvane", "--now", "2026-11-24T12:00:00Z"], 0);

  process.stdout.write("\n# Now add one header to /api/ and run the app as root.\n");
  await edit("nginx/conf.d/app.conf", "limit_req zone=api burst=20 nodelay;", 'limit_req zone=api burst=20 nodelay;\n        add_header Cache-Control "no-store" always;');
  await edit("compose.yaml", 'user: "1000:1000"', 'user: "0:0"');
  await step(["check", "corvane"], 1);

  const empty = join(work, "corvane-20261124T023000Z.dump");
  await writeFile(empty, "");
  process.stdout.write("\n$ sh backup/restore.sh corvane-20261124T023000Z.dump   # 0 bytes\n");
  const refused = runScript(join(repo, "backup", "restore.sh"), [empty], { BACKUP_DIR: work, POSTGRES_DB: "corvane", POSTGRES_USER: "corvane" });
  process.stdout.write(refused.stderr.replaceAll(`${work}/`, ""));
  if (refused.status !== 1 || !refused.stderr.includes("is empty (0 bytes)")) {
    throw new Error(`restore.sh on an empty dump exited ${refused.status}, expected a refusal with exit 1`);
  }

  process.stdout.write("\nEvery step did what it should.\n");
} catch (error) {
  process.stderr.write(`\nexample failed: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  process.chdir(repo);
  await rm(work, { recursive: true, force: true });
}
