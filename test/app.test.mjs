import assert from "node:assert/strict";
import { request } from "node:http";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { canConnect, createApp } from "../app/src/server.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));

let database;
let databasePort;
let app;
let port;

before(async () => {
  // A stand-in for PostgreSQL: the readiness check only opens a TCP connection.
  database = createServer((socket) => socket.end());
  databasePort = await listen(database);
  app = createApp({
    version: "9.9.9",
    dbHost: "127.0.0.1",
    dbPort: databasePort,
    startedAt: new Date("2026-11-24T12:00:00Z"),
    now: () => new Date("2026-11-24T12:01:30Z"),
    connectTimeoutMs: 500,
  });
  port = await listen(app);
});

after(async () => {
  await close(app);
  if (database.listening) await close(database);
});

function fetchPath(path, method = "GET", target = port) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: target, path, method }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("/healthz answers without the database", async () => {
  const res = await fetchPath("/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { status: "ok" });
  assert.equal(res.headers["cache-control"], "no-store");
});

test("/api/status reports the version, uptime and database", async () => {
  const res = await fetchPath("/api/status");
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { service: "corvane-order-desk", version: "9.9.9", uptimeSeconds: 90, database: "reachable" });
});

test("the page says the company is fictional and shows the database state", async () => {
  const res = await fetchPath("/");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /^text\/html/);
  assert.match(res.body, /Corvane Supply Co\. is a fictional distributor/);
  assert.match(res.body, /accepting connections/);
  assert.match(res.body, /version 9\.9\.9/);
});

test("the stylesheet is served from the same origin", async () => {
  const res = await fetchPath("/static/app.css");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /^text\/css/);
  assert.ok(res.body.length > 100);
});

test("HEAD sends headers and no body", async () => {
  const res = await fetchPath("/healthz", "HEAD");
  assert.equal(res.status, 200);
  assert.equal(res.body, "");
  assert.ok(Number(res.headers["content-length"]) > 0);
});

test("an unknown path is a JSON 404, and other methods a 405 with Allow", async () => {
  const missing = await fetchPath("/nope");
  assert.equal(missing.status, 404);
  assert.deepEqual(JSON.parse(missing.body), { error: "not found" });
  const post = await fetchPath("/api/status", "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");
});

test("/readyz follows the database: 200 while it listens, 503 once it stops", async () => {
  assert.equal((await fetchPath("/readyz")).status, 200);
  await close(database);
  const res = await fetchPath("/readyz");
  assert.equal(res.status, 503);
  assert.deepEqual(JSON.parse(res.body), { status: "not ready", database: "unreachable" });
  assert.match((await fetchPath("/")).body, /not reachable/);
});

test("canConnect never rejects, whatever the address", async () => {
  assert.equal(await canConnect("127.0.0.1", databasePort, 300), false);
  assert.equal(await canConnect("host.invalid", 5432, 300), false);
});
