import assert from "node:assert/strict";
import { test } from "node:test";
import { checkImages, checkServices, isRootUser, parseImage, pinProblems } from "../src/compose-checks.mjs";
import { parseEnvFile } from "../src/env.mjs";
import { parseYaml } from "../src/yaml.mjs";
import { messages, read } from "./helpers.mjs";

const COMPOSE = read("compose.yaml");
const VARS = parseEnvFile(read(".env.example"));
const services = (text) => messages(checkServices(parseYaml(text)));

/** compose.yaml with `from` (which must appear exactly once) replaced. */
function mutated(from, to) {
  const count = COMPOSE.split(from).length - 1;
  assert.equal(count, 1, `"${from}" should appear once in compose.yaml`);
  return COMPOSE.replace(from, to);
}

test("every service of the stack passes", () => {
  const result = checkServices(parseYaml(COMPOSE));
  assert.deepEqual(messages(result), []);
  assert.equal(result.items.length, 4);
  assert.equal(result.checks, 36);
});

test("a service running as root is reported at its line", () => {
  const found = services(mutated('user: "1000:1000"', 'user: "0:0"'));
  assert.deepEqual(found, ["compose.yaml:64 app runs as root (user: 0:0)"]);
});

test("a service with no user is reported", () => {
  assert.match(services(mutated('    user: "101:101"\n', "")).join("\n"), /nginx sets no user/);
});

test("root is recognised by name and by id", () => {
  for (const user of ["root", "0", "0:0", "root:root", "", undefined]) assert.equal(isRootUser(user), true, String(user));
  for (const user of ["70:70", "1000", "node", "101:101"]) assert.equal(isRootUser(user), false, user);
});

for (const [name, from, to, expected] of [
  ["a writable root file system", "    read_only: true\n    tmpfs:\n      - /tmp\n    networks:\n      - frontend\n    cap_drop", "    tmpfs:\n      - /tmp\n    networks:\n      - frontend\n    cap_drop", /nginx does not set read_only: true/],
  ["capabilities kept", "    cap_drop:\n      - ALL\n    security_opt:\n      - no-new-privileges:true\n    healthcheck:\n      test: [\"CMD\", \"node\"", "    cap_drop:\n      - NET_RAW\n    security_opt:\n      - no-new-privileges:true\n    healthcheck:\n      test: [\"CMD\", \"node\"", /app does not drop ALL capabilities/],
  ["a capability added back", "    user: \"70:70\"\n    init: true\n", "    user: \"70:70\"\n    init: true\n    cap_add:\n      - CHOWN\n", /backup adds capabilities: CHOWN/],
  ["no-new-privileges missing", "      - no-new-privileges:true\n    healthcheck:\n      # Over TCP", "      - label:disable\n    healthcheck:\n      # Over TCP", /db does not set no-new-privileges:true/],
  ["no healthcheck", "    healthcheck:\n      test: [\"CMD\", \"wget\", \"-q\", \"--spider\", \"http://127.0.0.1:8080/nginx-health\"]\n", "    healthz:\n      test: [\"CMD\", \"wget\", \"-q\", \"--spider\", \"http://127.0.0.1:8080/nginx-health\"]\n", /nginx has no healthcheck/],
  ["a disabled healthcheck", "test: [\"CMD\", \"node\", \"src/healthcheck.mjs\"]", "test: [\"NONE\"]", /app disables its healthcheck \(NONE\)/],
  ["a privileged service", "    user: \"70:70\"\n    init: true\n", "    user: \"70:70\"\n    init: true\n    privileged: true\n", /backup runs privileged/],
  ["the host network", "    user: \"70:70\"\n    init: true\n", "    user: \"70:70\"\n    init: true\n    network_mode: host\n", /backup shares the host's network namespace/],
  ["the Docker socket mounted", "      - backups:/backups\n", "      - backups:/backups\n      - /var/run/docker.sock:/var/run/docker.sock\n", /backup mounts the Docker socket/],
  ["a literal password", "      PGHOST: db\n", "      PGHOST: db\n      PGPASSWORD: hunter2-literal\n", /backup sets PGPASSWORD to a literal value/],
  ["the database port published", "    shm_size: 256mb\n", "    shm_size: 256mb\n    ports:\n      - \"5432:5432\"\n", /db publishes the database port/],
]) {
  test(`reports ${name}`, () => {
    assert.match(services(mutated(from, to)).join("\n"), expected);
  });
}

test("a file with no services fails instead of passing empty", () => {
  assert.match(services("name: empty\n").join("\n"), /no services are defined/);
});

test("splits image references", () => {
  assert.deepEqual(parseImage("nginxinc/nginx-unprivileged:1.30.6-alpine3.24@sha256:abc"), { name: "nginxinc/nginx-unprivileged", tag: "1.30.6-alpine3.24", digest: "sha256:abc" });
  assert.deepEqual(parseImage("localhost:5000/app"), { name: "localhost:5000/app", tag: null, digest: null });
});

test("image pins need a version and, when pulled, a digest", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  assert.deepEqual(pinProblems(`postgres:17.12@${digest}`), []);
  assert.deepEqual(pinProblems("corvane-app:0.1.0", { builtHere: true }), []);
  assert.deepEqual(pinProblems("postgres:17.12"), ["is not pinned by digest"]);
  assert.match(pinProblems(`postgres@${digest}`).join(), /has no tag/);
  assert.match(pinProblems(`postgres:latest@${digest}`).join(), /is tagged latest/);
  assert.match(pinProblems(`postgres:17@${digest}`).join(), /not a version with at least major.minor/);
  assert.match(pinProblems(`postgres:alpine@${digest}`).join(), /is tagged alpine/);
  assert.match(pinProblems("postgres:17.12@sha256:short").join(), /malformed digest/);
});

const dockerfiles = () => [
  { path: "app/Dockerfile", text: read("app/Dockerfile") },
  { path: "backup/Dockerfile", text: read("backup/Dockerfile") },
];

test("every image of the stack is pinned, Dockerfiles included", () => {
  const result = checkImages(parseYaml(COMPOSE), { vars: VARS, dockerfiles: dockerfiles() });
  assert.deepEqual(messages(result), []);
  const pulled = result.facts.images.filter((image) => !image.builtHere);
  assert.equal(pulled.length, 5);
  assert.ok(pulled.every((image) => image.digest));
});

test("an image tag taken from the env file is checked after interpolation", () => {
  const vars = parseEnvFile(read(".env.example").replace("APP_TAG=0.1.0", "APP_TAG=latest"));
  const found = messages(checkImages(parseYaml(COMPOSE), { vars, dockerfiles: [] }));
  assert.deepEqual(found, ["compose.yaml:62 app: corvane-order-desk:latest is tagged latest"]);
});

test("an unpinned FROM line is reported at its line, and stage names are not images", () => {
  const text = "FROM node:22 AS build\nRUN true\nFROM build\nFROM ${BASE}\n";
  const found = messages(checkImages({ services: {} }, { dockerfiles: [{ path: "x/Dockerfile", text }] }));
  assert.equal(found.length, 3);
  assert.match(found[0], /^x\/Dockerfile:1 FROM node:22 is tagged 22/);
  assert.match(found[1], /^x\/Dockerfile:1 FROM node:22 is not pinned by digest/);
  assert.match(found[2], /^x\/Dockerfile:4 FROM \$\{BASE\} takes its image from a build argument/);
});
