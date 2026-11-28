// The service the stack runs: one page, a JSON status endpoint, a liveness
// check and a readiness check. It has no dependencies; the readiness check
// opens a TCP connection to PostgreSQL and closes it, which is enough to know
// the database container is accepting connections.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { connect } from "node:net";

const STYLES = readFileSync(new URL("../public/app.css", import.meta.url));

/**
 * Resolves true when a TCP connection to host:port opens within timeoutMs.
 * Never rejects.
 */
export function canConnect(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
    ...extra,
  });
  res.end(res.req.method === "HEAD" ? undefined : body);
}

const json = (res, status, value, extra) =>
  send(res, status, "application/json; charset=utf-8", `${JSON.stringify(value)}\n`, { "Cache-Control": "no-store", ...extra });

function page({ version, database }) {
  const reachable = database === "reachable";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Corvane order desk</title>
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
<main>
<h1>Corvane order desk</h1>
<p class="lede">Corvane Supply Co. is a fictional distributor used in this demo.</p>
<dl>
<dt>Service</dt><dd class="ok">running, version ${version}</dd>
<dt>Database</dt><dd class="${reachable ? "ok" : "bad"}">${reachable ? "accepting connections" : "not reachable"}</dd>
</dl>
<p class="note">Served through nginx by a non-root container with a read-only file system.</p>
</main>
</body>
</html>
`;
}

/**
 * Builds the HTTP server. Options:
 *   version   shown on the page and in /api/status
 *   dbHost    PostgreSQL host for the readiness check (default "db")
 *   dbPort    PostgreSQL port (default 5432)
 *   startedAt Date the process started, for uptime
 *   now       clock, for tests
 */
export function createApp(options = {}) {
  const {
    version = "0.1.0",
    dbHost = "db",
    dbPort = 5432,
    startedAt = new Date(),
    now = () => new Date(),
    connectTimeoutMs = 1000,
  } = options;

  const database = async () => ((await canConnect(dbHost, dbPort, connectTimeoutMs)) ? "reachable" : "unreachable");

  return createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (req.method !== "GET" && req.method !== "HEAD") {
      return json(res, 405, { error: "method not allowed" }, { Allow: "GET, HEAD" });
    }
    try {
      switch (path) {
        case "/":
          return send(res, 200, "text/html; charset=utf-8", page({ version, database: await database() }), {
            "Cache-Control": "no-store",
          });
        case "/static/app.css":
          return send(res, 200, "text/css; charset=utf-8", STYLES, { "Cache-Control": "public, max-age=3600" });
        case "/healthz":
          return json(res, 200, { status: "ok" });
        case "/readyz": {
          const state = await database();
          return json(res, state === "reachable" ? 200 : 503, { status: state === "reachable" ? "ready" : "not ready", database: state });
        }
        case "/api/status":
          return json(res, 200, {
            service: "corvane-order-desk",
            version,
            uptimeSeconds: Math.max(0, Math.round((now() - startedAt) / 1000)),
            database: await database(),
          });
        default:
          return json(res, 404, { error: "not found" });
      }
    } catch {
      return json(res, 500, { error: "internal error" });
    }
  });
}
