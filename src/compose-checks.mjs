// Checks on compose.yaml: how each service runs, and how each image is pinned.

import { interpolate } from "./env.mjs";
import { group, item } from "./group.mjs";
import { lineOf } from "./yaml.mjs";

const SECRET_KEY = /(PASSWORD|SECRET|TOKEN|PRIVATE_KEY|API_KEY)$/i;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const VERSION_TAG = /^v?\d+\.\d+(\.\d+)?([-.+_][0-9A-Za-z.-]+)?$/;

const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

/** The service's environment as [key, value, line] entries, map or list form. */
function environment(service) {
  const env = service.environment;
  if (Array.isArray(env)) {
    return env.map((entry) => {
      const text = String(entry);
      const eq = text.indexOf("=");
      return eq === -1 ? [text, null] : [text.slice(0, eq), text.slice(eq + 1)];
    });
  }
  if (env && typeof env === "object") return Object.entries(env).map(([key, value]) => [key, value, lineOf(env, key)]);
  return [];
}

export function isRootUser(user) {
  if (user === undefined || user === null) return true;
  const name = String(user).split(":")[0].trim();
  return name === "" || name === "root" || name === "0";
}

const hasNoNewPrivileges = (service) =>
  asList(service.security_opt).some((option) => /^no-new-privileges(:true|=true)?$/.test(String(option).trim()));

function healthcheckProblem(service) {
  const check = service.healthcheck;
  if (!check || typeof check !== "object") return "has no healthcheck";
  if (check.disable === true) return "disables its healthcheck";
  const test = asList(check.test);
  if (test.length === 0) return "has a healthcheck with no test";
  if (String(test[0]).toUpperCase() === "NONE") return "disables its healthcheck (NONE)";
  return null;
}

/** Splits an image reference into { name, tag, digest }. */
export function parseImage(reference) {
  let rest = String(reference ?? "").trim();
  let digest = null;
  const at = rest.indexOf("@");
  if (at !== -1) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  let tag = null;
  const colon = rest.lastIndexOf(":");
  if (colon > rest.lastIndexOf("/")) {
    tag = rest.slice(colon + 1);
    rest = rest.slice(0, colon);
  }
  return { name: rest, tag, digest };
}

/**
 * Problems with how an image is pinned. Every image needs a version tag (at
 * least major.minor, never latest); an image pulled from a registry also needs
 * a sha256 digest, so the bytes cannot change under the same tag.
 */
export function pinProblems(reference, { builtHere = false } = {}) {
  const { name, tag, digest } = parseImage(reference);
  const problems = [];
  if (!name) return ["has no image name"];
  if (!tag) problems.push("has no tag, so it means latest");
  else if (tag === "latest") problems.push("is tagged latest");
  else if (!VERSION_TAG.test(tag)) problems.push(`is tagged ${tag}, not a version with at least major.minor`);
  if (digest !== null && !DIGEST.test(digest)) problems.push(`has a malformed digest ${digest}`);
  if (!builtHere && digest === null) problems.push("is not pinned by digest");
  return problems;
}

/** Every service: non-root, read-only, no capabilities, no-new-privileges, healthcheck. */
export function checkServices(doc, { file = "compose.yaml" } = {}) {
  const result = group("services", "Services");
  const services = doc && typeof doc === "object" ? doc.services : null;
  if (!services || typeof services !== "object" || Object.keys(services).length === 0) {
    return item(result, "compose.yaml defines services", [{ where: file, message: "no services are defined" }]);
  }
  const names = Object.keys(services);
  result.facts = { services: names.length, users: {} };
  for (const name of names) {
    const service = services[name] ?? {};
    const where = (key) => `${file}:${lineOf(service, key) ?? lineOf(services, name) ?? 1}`;
    const problems = [];
    const add = (key, message) => problems.push({ where: where(key), message: `${name} ${message}` });

    if (service.user === undefined) add(name, "sets no user, so it runs as the image's default user");
    else if (isRootUser(service.user)) add("user", `runs as root (user: ${service.user})`);
    if (service.read_only !== true) add(service.read_only === undefined ? name : "read_only", "does not set read_only: true");
    const dropped = asList(service.cap_drop).map((cap) => String(cap).toUpperCase());
    if (!dropped.includes("ALL")) add(service.cap_drop === undefined ? name : "cap_drop", "does not drop ALL capabilities");
    if (asList(service.cap_add).length > 0) add("cap_add", `adds capabilities: ${asList(service.cap_add).join(", ")}`);
    if (!hasNoNewPrivileges(service)) add(service.security_opt === undefined ? name : "security_opt", "does not set no-new-privileges:true");
    const health = healthcheckProblem(service);
    if (health) add(service.healthcheck === undefined ? name : "healthcheck", health);
    if (service.privileged === true) add("privileged", "runs privileged");
    for (const key of ["network_mode", "pid", "ipc", "userns_mode"]) {
      if (String(service[key] ?? "") === "host") add(key, `shares the host's ${key.replace("_mode", "")} namespace`);
    }
    if (asList(service.volumes).some((volume) => String(typeof volume === "object" ? volume?.source : volume).includes("docker.sock"))) {
      add("volumes", "mounts the Docker socket");
    }
    for (const [key, value, line] of environment(service)) {
      if (!SECRET_KEY.test(key) || value === null || value === "") continue;
      if (!String(value).trim().startsWith("$")) {
        problems.push({ where: `${file}:${line ?? lineOf(service, "environment")}`, message: `${name} sets ${key} to a literal value; read it from the env file` });
      }
    }
    const image = String(service.image ?? "");
    if (/^(docker\.io\/)?(library\/)?postgres[:@]/.test(image) && !service.build && asList(service.ports).length > 0) {
      add("ports", "publishes the database port; reach it only over the internal network");
    }
    result.facts.users[name] = service.user === undefined ? null : String(service.user);
    item(result, name, problems, 9);
  }
  return result;
}

/**
 * Every image is pinned: services' images by version (and digest when pulled
 * from a registry), and every FROM line of the Dockerfiles they build.
 * `dockerfiles` is a list of { path, text } for the services' build contexts.
 */
export function checkImages(doc, { file = "compose.yaml", vars = new Map(), dockerfiles = [] } = {}) {
  const result = group("images", "Images");
  const services = doc?.services ?? {};
  result.facts = { images: [] };
  for (const [name, service] of Object.entries(services)) {
    const builtHere = Boolean(service?.build);
    const where = `${file}:${lineOf(service, "image") ?? lineOf(services, name) ?? 1}`;
    if (!service?.image) {
      item(result, `${name}: no image`, [{ where, message: `${name} names no image${builtHere ? " tag for what it builds" : ""}` }]);
      continue;
    }
    const reference = interpolate(String(service.image), vars);
    const problems = pinProblems(reference, { builtHere }).map((message) => ({ where, message: `${name}: ${reference} ${message}` }));
    result.facts.images.push({ service: name, reference, builtHere, digest: parseImage(reference).digest !== null });
    item(result, `${name}: ${reference}`, problems);
  }
  for (const dockerfile of dockerfiles) {
    const stages = new Set();
    const problems = [];
    let froms = 0;
    dockerfile.text.split(/\r?\n/).forEach((raw, index) => {
      const match = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(raw);
      if (!match) return;
      froms += 1;
      const [, reference, stage] = match;
      if (stage) stages.add(stage.toLowerCase());
      if (reference === "scratch" || stages.has(reference.toLowerCase())) return;
      const where = `${dockerfile.path}:${index + 1}`;
      if (reference.includes("$")) {
        problems.push({ where, message: `FROM ${reference} takes its image from a build argument; pin it in the file` });
        return;
      }
      for (const message of pinProblems(reference)) problems.push({ where, message: `FROM ${reference} ${message}` });
      result.facts.images.push({ service: dockerfile.path, reference, builtHere: false, digest: parseImage(reference).digest !== null });
    });
    if (froms === 0) problems.push({ where: dockerfile.path, message: "has no FROM line" });
    item(result, `${dockerfile.path}: ${froms} FROM`, problems, Math.max(froms, 1));
  }
  return result;
}
