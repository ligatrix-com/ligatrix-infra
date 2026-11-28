// The backup plan for a stack: when the next backups run, what they are
// called, how many are kept, and what backup.sh itself says it would do,
// captured from its --dry-run.

import { join } from "node:path";
import { nextWait, parseAt, runScript } from "./backup-checks.mjs";
import { interpolate } from "./env.mjs";
import { loadStack } from "./check.mjs";

const stampOf = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

export class PlanError extends Error {}

/**
 * Returns { service, backupAt, keep, dir, volume, prefix, runs, dryRun, restore }
 * for the stack in `dir`, as of `now` (a Date or epoch ms).
 */
export function backupPlan(dir, { now = Date.now(), runs: count = 3 } = {}) {
  const stack = loadStack(dir);
  const services = stack.doc?.services ?? {};
  const name = Object.keys(services).find((key) => /backup/i.test(key));
  if (!name) throw new PlanError("compose.yaml defines no backup service");
  const service = services[name];

  // What the container sees: the env file's values, then the service's own
  // environment on top, as Compose applies them.
  const env = {};
  for (const [key, { value }] of stack.vars) env[key] = value;
  for (const [key, value] of Object.entries(service.environment ?? {})) env[key] = interpolate(String(value ?? ""), stack.vars);

  const backupAt = env.BACKUP_AT ?? "02:30";
  const atSeconds = parseAt(backupAt);
  if (atSeconds === null) throw new PlanError(`BACKUP_AT is "${backupAt}", not HH:MM`);
  const keep = Number(env.BACKUP_KEEP ?? 14);
  const prefix = env.BACKUP_PREFIX || env.PGDATABASE || env.POSTGRES_DB || env.POSTGRES_USER || "postgres";
  const backupDir = env.BACKUP_DIR ?? "/backups";

  const start = Math.floor(new Date(now).getTime() / 1000);
  const runs = [];
  let at = start + nextWait(atSeconds, start);
  for (let i = 0; i < count; i += 1) {
    const date = new Date(at * 1000);
    runs.push({ at: date.toISOString().replace(".000Z", "Z"), file: `${prefix}-${stampOf(date)}.dump` });
    at += 86400;
  }

  const context = typeof service.build === "object" ? service.build.context : service.build;
  const script = join(stack.root, context ?? "backup", "backup.sh");
  // The password is left out: a dry run connects to nothing.
  const { POSTGRES_PASSWORD: _password, ...visible } = env;
  const dry = runScript(script, ["--dry-run"], { ...visible, BACKUP_STAMP: stampOf(new Date(Date.parse(runs[0].at))) });
  if (dry.status !== 0) throw new PlanError(`backup.sh --dry-run exited ${dry.status}: ${dry.stderr.trim()}`);

  const volume = (service.volumes ?? []).map(String).find((volume) => volume.split(":")[1] === backupDir)?.split(":")[0] ?? null;
  return {
    service: name,
    backupAt,
    keep,
    dir: backupDir,
    volume,
    prefix,
    runs,
    covers: `${keep} nightly dumps, about ${keep} days back`,
    dryRun: dry.stdout.trimEnd().split("\n"),
    restore: "./bin/restore latest",
  };
}
