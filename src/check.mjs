// Reads a stack folder (compose.yaml, .env.example, the nginx configuration it
// mounts, the Dockerfiles it builds) and runs every check on it.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkBackups } from "./backup-checks.mjs";
import { checkImages, checkServices } from "./compose-checks.mjs";
import { parseEnvFile } from "./env.mjs";
import { listFiles } from "./files.mjs";
import { group, item } from "./group.mjs";
import { checkHeaders, checkNginxSettings } from "./nginx-checks.mjs";
import { loadNginx } from "./nginx.mjs";
import { checkSecrets } from "./secret-checks.mjs";
import { parseYaml } from "./yaml.mjs";

export const COMPOSE_FILE = "compose.yaml";

/** Loads what the checks read. Throws when compose.yaml cannot be read or parsed. */
export function loadStack(dir) {
  const root = resolve(dir);
  const composePath = join(root, COMPOSE_FILE);
  if (!existsSync(composePath)) throw new Error(`${COMPOSE_FILE} not found in ${root}`);
  const doc = parseYaml(readFileSync(composePath, "utf8"));
  const examplePath = join(root, ".env.example");
  const vars = existsSync(examplePath) ? parseEnvFile(readFileSync(examplePath, "utf8")) : new Map();
  const services = doc?.services ?? {};

  const dockerfiles = [];
  for (const service of Object.values(services)) {
    if (!service?.build) continue;
    const context = typeof service.build === "object" ? service.build.context ?? "." : service.build;
    const name = (typeof service.build === "object" && service.build.dockerfile) || "Dockerfile";
    const path = join(context, name).split("\\").join("/");
    if (existsSync(join(root, path))) dockerfiles.push({ path, text: readFileSync(join(root, path), "utf8") });
    else dockerfiles.push({ path, text: "" });
  }

  // The nginx configuration is found the way the container finds it: through
  // the folders and files compose.yaml mounts into /etc/nginx.
  let nginx = null;
  const proxy = Object.entries(services).find(([, service]) => /(^|\/)nginx(-unprivileged)?[:@]/.test(String(service?.image ?? "")));
  if (proxy) {
    const mounts = [];
    for (const volume of proxy[1].volumes ?? []) {
      const [source, target] = String(typeof volume === "object" ? `${volume.source}:${volume.target}` : volume).split(":");
      if (target?.startsWith("/etc/nginx") && /^\.\.?\//.test(source)) mounts.push([target, join(root, source)]);
    }
    mounts.sort((a, b) => b[0].length - a[0].length);
    const entry = mounts.find(([target]) => target === "/etc/nginx/nginx.conf");
    nginx = { service: proxy[0], mounts, entry: entry ? entry[1] : null };
  }
  return { root, doc, vars, dockerfiles, nginx, files: listFiles(root) };
}

function nginxGroups(stack) {
  if (!stack.nginx?.entry) {
    const missing = group("headers", "Security headers");
    item(missing, "nginx configuration is mounted", [{ where: COMPOSE_FILE, message: "no nginx service mounts an nginx.conf from the repository" }]);
    return [missing];
  }
  try {
    const { directives, files } = loadNginx(stack.nginx.entry, { mounts: stack.nginx.mounts, root: stack.root });
    const headers = checkHeaders(directives);
    headers.facts.files = files;
    return [headers, checkNginxSettings(directives)];
  } catch (error) {
    const failed = group("headers", "Security headers");
    item(failed, "nginx configuration parses", [{ where: error.file ? `${error.file}:${error.line}` : "nginx", message: error.message }]);
    return [failed];
  }
}

/**
 * Runs every check. Returns { root, ok, groups, totals }, where totals counts
 * checks made, items and problems across the groups.
 */
export function checkStack(dir, { live = true, now = Date.now() } = {}) {
  const stack = loadStack(dir);
  const groups = [
    checkServices(stack.doc, { file: COMPOSE_FILE }),
    ...nginxGroups(stack),
    checkImages(stack.doc, { file: COMPOSE_FILE, vars: stack.vars, dockerfiles: stack.dockerfiles }),
    checkSecrets(stack.root, stack.files.files),
    checkBackups(stack.doc, { root: stack.root, file: COMPOSE_FILE, vars: stack.vars, live, now }),
  ];
  const totals = { checks: 0, items: 0, problems: 0 };
  for (const entry of groups) {
    totals.checks += entry.checks;
    totals.items += entry.items.length;
    totals.problems += entry.items.reduce((sum, row) => sum + row.problems.length, 0);
  }
  return { root: stack.root, ok: totals.problems === 0, groups, totals, filesFrom: stack.files.source };
}
