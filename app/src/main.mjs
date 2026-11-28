// Entry point: reads its settings from the environment, listens, and on
// SIGTERM or SIGINT stops taking new connections and lets open requests
// finish before it exits.

import { createApp } from "./server.mjs";

const port = Number(process.env.PORT ?? 3000);
const shutdownMs = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 10000);
const server = createApp({
  version: process.env.APP_VERSION ?? "0.1.0",
  dbHost: process.env.DB_HOST ?? "db",
  dbPort: Number(process.env.DB_PORT ?? 5432),
});

server.keepAliveTimeout = 65000; // longer than nginx's upstream keepalive_timeout
server.listen(port, () => {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level: "info", msg: "listening", port })}\n`);
});

function stop(signal) {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level: "info", msg: "stopping", signal })}\n`);
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(1), shutdownMs).unref();
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);
