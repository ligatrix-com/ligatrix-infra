// Checks on backups: compose.yaml runs a backup service on a real daily
// schedule with retention, writing to its own volume, and the restore script
// refuses an empty dump. The last two are run, not read: the scripts are
// started with sh, so a check passes only if the shell code behaves.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interpolate } from "./env.mjs";
import { group, item } from "./group.mjs";
import { lineOf } from "./yaml.mjs";

export const SCRIPTS = ["env.sh", "backup.sh", "restore.sh", "row-counts.sh", "schedule.sh"];

/** "HH:MM" in UTC to seconds after midnight, or null when malformed. */
export function parseAt(text) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? ""));
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 : null;
}

/** Seconds from `epoch` to the next run at `atSeconds`; never 0, as in schedule.sh. */
export function nextWait(atSeconds, epoch) {
  const wait = (((atSeconds - (epoch % 86400)) % 86400) + 86400) % 86400;
  return wait === 0 ? 86400 : wait;
}

function envOf(service, vars) {
  const env = service?.environment ?? {};
  const entries = Array.isArray(env) ? env.map((entry) => String(entry).split(/=(.*)/s, 2)) : Object.entries(env);
  return new Map(entries.map(([key, value]) => [key, interpolate(String(value ?? ""), vars)]));
}

/** Runs a script with sh; returns { status, stdout, stderr }. */
export function runScript(script, args, env = {}) {
  const run = spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME ?? tmpdir(), LC_ALL: "C", ...env },
    timeout: 20000,
  });
  return { status: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "", error: run.error };
}

/**
 * `doc` is the parsed compose.yaml, `vars` the .env.example values, `root`
 * the repository folder. `live: false` skips running the scripts.
 */
export function checkBackups(doc, { root, file = "compose.yaml", vars = new Map(), live = true, now = Date.now() } = {}) {
  const result = group("backups", "Backups");
  const services = doc?.services ?? {};
  const name = Object.keys(services).find((key) => key === "backup") ?? Object.keys(services).find((key) => /backup/i.test(key));
  if (!name) return item(result, "a backup service runs", [{ where: file, message: "no backup service is defined, so nothing is backed up" }]);
  const service = services[name];
  const at = (key, owner = service) => `${file}:${lineOf(owner, key) ?? lineOf(services, name)}`;
  const env = envOf(service, vars);

  const backupAt = env.get("BACKUP_AT") ?? "02:30";
  const atSeconds = parseAt(backupAt);
  item(result, `daily at ${backupAt} UTC`, atSeconds === null ? [{ where: at("environment"), message: `BACKUP_AT is "${backupAt}", not HH:MM from 00:00 to 23:59` }] : []);

  const keepText = env.get("BACKUP_KEEP") ?? "14";
  const keep = /^[1-9]\d*$/.test(keepText) ? Number(keepText) : null;
  item(result, `keeps the newest ${keepText} dumps`, keep === null ? [{ where: at("environment"), message: `BACKUP_KEEP is "${keepText}", not a whole number of 1 or more` }] : []);

  const dir = env.get("BACKUP_DIR") ?? "/backups";
  const volumes = (service.volumes ?? []).map((volume) => (typeof volume === "object" ? `${volume.source}:${volume.target}` : String(volume)));
  const mounted = volumes.find((volume) => volume.split(":")[1] === dir);
  const named = mounted && !/^[./~]/.test(mounted.split(":")[0]) && doc.volumes && Object.hasOwn(doc.volumes, mounted.split(":")[0]);
  item(result, `dumps on the ${mounted ? mounted.split(":")[0] : "(none)"} volume`, named ? [] : [{ where: at("volumes"), message: `${dir} is not on a named volume, so dumps would be lost with the container` }]);

  const dependsOn = Array.isArray(service.depends_on) ? service.depends_on : Object.keys(service.depends_on ?? {});
  const db = Object.keys(services).find((key) => /postgres/.test(String(services[key]?.image ?? "")));
  item(result, `waits for ${db ?? "the database"}`, db && dependsOn.includes(db) ? [] : [{ where: at("depends_on"), message: `${name} does not depend on the database service` }]);

  const context = typeof service.build === "object" ? service.build?.context : service.build;
  const folder = root && context ? join(root, context) : null;
  const missing = folder ? SCRIPTS.filter((script) => !existsSync(join(folder, script))) : SCRIPTS;
  item(result, `${SCRIPTS.length - missing.length} of ${SCRIPTS.length} scripts present`, missing.length ? [{ where: context ?? at("build"), message: `missing ${missing.join(", ")}` }] : [], SCRIPTS.length);

  result.facts = { service: name, backupAt, atSeconds, keep, dir, volume: mounted?.split(":")[0] ?? null, context, live: false };
  if (!live || !folder || missing.length) return result;
  result.facts.live = true;

  const scratch = mkdtempSync(join(tmpdir(), "infra-check-"));
  try {
    const dump = join(scratch, "corvane-20261124T023000Z.dump");
    writeFileSync(dump, "");
    const refused = runScript(join(folder, "restore.sh"), [dump], { BACKUP_DIR: scratch, POSTGRES_DB: "corvane", POSTGRES_USER: "corvane" });
    const said = refused.stderr.trim().split("\n").at(-1) ?? "";
    item(
      result,
      "restore.sh refuses an empty dump",
      refused.status === 1 && /refused: .*is empty \(0 bytes\); nothing was restored/.test(said)
        ? []
        : [{ where: `${context}/restore.sh`, message: `an empty dump gave exit ${refused.status}${refused.error ? ` (${refused.error.message})` : ""} and "${said}", not the empty-dump refusal` }],
    );
    result.facts.refusal = said.replace(scratch, "<dir>");

    if (atSeconds !== null) {
      const epoch = Math.floor(now / 1000);
      const ran = runScript(join(folder, "schedule.sh"), ["--next-wait", String(epoch)], { BACKUP_AT: backupAt, STATE_DIR: scratch });
      const expected = nextWait(atSeconds, epoch);
      item(
        result,
        "schedule.sh agrees on the next run",
        ran.status === 0 && Number(ran.stdout.trim()) === expected
          ? []
          : [{ where: `${context}/schedule.sh`, message: `schedule.sh --next-wait gave ${ran.stdout.trim() || ran.stderr.trim()} (exit ${ran.status}); expected ${expected}` }],
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return result;
}
