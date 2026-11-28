// The infra command. run() takes the arguments and an io object, so the tests
// drive it without spawning a process. Exit codes: 0 all good, 1 a check
// failed, 2 the command could not run (bad arguments, unreadable files).

import { readFileSync } from "node:fs";
import { checkStack } from "./check.mjs";
import { backupPlan } from "./plan.mjs";
import { formatCheck, formatPlan } from "./report.mjs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const USAGE = `usage: infra <command> [dir] [options]

commands:
  check [dir]     check compose.yaml, nginx, images, secrets and backups
  plan [dir]      print the backup schedule and a dry run of the next backup

options:
  --json          print the result as JSON
  --now <time>    plan from this ISO 8601 time instead of the clock
  --help          print this help
  --version       print the version

dir defaults to the current folder.`;

class UsageError extends Error {}

function parse(args) {
  const options = { command: null, dir: ".", json: false, now: null };
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--now") {
      const value = args[(i += 1)];
      if (!value || Number.isNaN(Date.parse(value))) throw new UsageError(`--now needs an ISO 8601 time, got ${value ?? "nothing"}`);
      options.now = Date.parse(value);
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else rest.push(arg);
  }
  [options.command, options.dir = "."] = rest;
  if (rest.length > 2) throw new UsageError(`unexpected argument ${rest[2]}`);
  return options;
}

/** Runs the command; returns the exit code. io: { stdout(text), stderr(text) }. */
export function run(args, io) {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(USAGE);
    return 0;
  }
  if (args.includes("--version")) {
    io.stdout(VERSION);
    return 0;
  }
  let options;
  try {
    options = parse(args);
    if (!options.command) throw new UsageError("no command given");
    if (!["check", "plan"].includes(options.command)) throw new UsageError(`unknown command ${options.command}`);
  } catch (error) {
    io.stderr(`infra: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  try {
    if (options.command === "check") {
      const result = checkStack(options.dir, { now: options.now ?? Date.now() });
      io.stdout(options.json ? JSON.stringify(result, null, 2) : formatCheck(result).join("\n"));
      return result.ok ? 0 : 1;
    }
    const plan = backupPlan(options.dir, { now: options.now ?? Date.now() });
    io.stdout(options.json ? JSON.stringify(plan, null, 2) : formatPlan(plan).join("\n"));
    return 0;
  } catch (error) {
    io.stderr(`infra: ${error.message}`);
    return 2;
  }
}
