// Checks on the nginx configuration: the security headers on every server and
// location (after nginx's add_header inheritance), the version kept out of
// responses, the rate limit on the API, what the access log records, and TLS.

import { group, item } from "./group.mjs";
import { contexts, eachDirective, first, own } from "./nginx.mjs";

const MIN_HSTS = 31536000;

/** The headers every response must carry, each with a test of its value. */
export const REQUIRED_HEADERS = [
  {
    name: "Strict-Transport-Security",
    test(value) {
      const maxAge = /max-age=(\d+)/i.exec(value);
      if (!maxAge) return "has no max-age";
      if (Number(maxAge[1]) < MIN_HSTS) return `max-age=${maxAge[1]} is under one year (${MIN_HSTS})`;
      return null;
    },
  },
  {
    name: "Content-Security-Policy",
    test(value) {
      if (!/(^|;)\s*default-src\s/i.test(value)) return "has no default-src";
      if (!/(^|;)\s*frame-ancestors\s/i.test(value)) return "has no frame-ancestors";
      if (/frame-ancestors\s+\*/i.test(value)) return "lets any site frame the page (frame-ancestors *)";
      return null;
    },
  },
  { name: "X-Content-Type-Options", test: (value) => (value.toLowerCase() === "nosniff" ? null : `is ${value}, not nosniff`) },
  {
    name: "Referrer-Policy",
    test: (value) => (/^(unsafe-url|no-referrer-when-downgrade)$/i.test(value.trim()) ? `${value} sends full addresses to other sites` : value.trim() ? null : "is empty"),
  },
  { name: "Permissions-Policy", test: (value) => (value.trim() ? null : "is empty") },
];

// Variables that put request headers, cookies or the query string in a log line.
const LOGGED_SECRETS = /\$(http_[a-z0-9_]+|cookie_[a-z0-9_]+|arg_[a-z0-9_]+|args|query_string|request_uri|request_body|request|sent_http_set_cookie)\b/gi;

const where = (directive) => `${directive.file}:${directive.line}`;
const port = (context) => /^server (\S+)/.exec(context.server)?.[1] ?? "?";
const describe = (context) => (context.kind === "server" ? `server ${port(context)}` : `location ${context.path} (${port(context)})`);

/** Required headers on every location, and on every server with no locations. */
export function checkHeaders(directives) {
  const result = group("headers", "Security headers");
  const all = contexts(directives);
  const servers = all.filter((context) => context.kind === "server");
  const locations = all.filter((context) => context.kind === "location");
  const targets = [
    ...locations,
    ...servers.filter((server) => !locations.some((location) => location.server === server.server)),
  ];
  result.facts = { servers: servers.length, locations: locations.length, headers: REQUIRED_HEADERS.map((header) => header.name) };
  if (targets.length === 0) {
    return item(result, "nginx serves something", [{ where: "nginx", message: "no server or location was found, so no header could be checked" }]);
  }
  for (const context of targets) {
    const problems = [];
    const at = `${context.file}:${context.line}`;
    const missing = REQUIRED_HEADERS.filter((required) => !context.headers.has(required.name.toLowerCase())).map((required) => required.name);
    if (missing.length) {
      const what = missing.length === REQUIRED_HEADERS.length ? `all ${missing.length} headers` : missing.join(", ");
      const ownHeaders = own(context.block, "add_header").length > 0;
      problems.push({ where: at, message: ownHeaders ? `${describe(context)}: its own add_header drops ${what}` : `${describe(context)} does not send ${what}` });
    }
    for (const required of REQUIRED_HEADERS) {
      const header = context.headers.get(required.name.toLowerCase());
      if (!header) continue;
      if (!header.always) {
        problems.push({ where: `${header.file}:${header.line}`, message: `${required.name} lacks "always", so error responses go without it (${describe(context)})` });
      }
      const fault = required.test(header.value);
      if (fault) problems.push({ where: `${header.file}:${header.line}`, message: `${required.name} ${fault}` });
    }
    item(result, describe(context), problems, REQUIRED_HEADERS.length);
  }
  return result;
}

/** server_tokens off, a rate limit on /api/, a log with no headers, TLS 1.2+. */
export function checkNginxSettings(directives) {
  const result = group("nginx", "nginx settings");
  const http = first(directives, "http");
  if (!http) return item(result, "nginx.conf has an http block", [{ where: "nginx.conf", message: "no http block" }]);

  const tokens = first(http.block, "server_tokens");
  item(result, "server_tokens off", tokens?.args[0] === "off" ? [] : [{ where: tokens ? where(tokens) : where(http), message: "server_tokens is not off, so responses name the nginx version" }]);
  eachDirective(http.block, (directive) => {
    if (directive.name === "server_tokens" && directive !== tokens && directive.args[0] !== "off") {
      item(result, "server_tokens off below http", [{ where: where(directive), message: `server_tokens ${directive.args[0]} turns the version back on` }]);
    }
  });

  const zones = new Map();
  for (const directive of own(http.block, "limit_req_zone")) {
    const zone = directive.args.find((arg) => arg.startsWith("zone="))?.slice(5).split(":")[0];
    const rate = directive.args.find((arg) => arg.startsWith("rate="))?.slice(5);
    if (zone) zones.set(zone, rate ?? "?");
  }
  const api = contexts(directives).filter((context) => context.kind === "location" && /^(=\s*|\^~\s*)?\/api(\/|$)/.test(context.path));
  result.facts = { zones: Object.fromEntries(zones), api: [] };
  if (api.length === 0) {
    item(result, "rate limit on /api/", [{ where: where(http), message: "no location serves /api/, so its rate limit cannot be checked" }]);
  }
  for (const location of api) {
    const problems = [];
    if (location.limitReq.length === 0) problems.push({ where: `${location.file}:${location.line}`, message: `${location.server} location ${location.path} has no limit_req` });
    for (const limit of location.limitReq) {
      const zone = limit.args.find((arg) => arg.startsWith("zone="))?.slice(5);
      const burst = limit.args.find((arg) => arg.startsWith("burst="))?.slice(6) ?? "0";
      if (!zones.has(zone)) problems.push({ where: where(limit), message: `limit_req names zone ${zone}, which no limit_req_zone defines` });
      else result.facts.api.push({ location: location.path, zone, rate: zones.get(zone), burst: Number(burst) });
    }
    item(result, `rate limit on ${location.path}`, problems);
  }

  const formats = new Map(own(http.block, "log_format").map((directive) => [directive.args[0], directive]));
  const formatProblems = [];
  for (const [name, directive] of formats) {
    const found = new Set([...directive.args.slice(1).join(" ").matchAll(LOGGED_SECRETS)].map((match) => `$${match[1]}`));
    if (found.size) formatProblems.push({ where: where(directive), message: `log_format ${name} records ${[...found].join(", ")}: request headers, cookies or query strings` });
  }
  item(result, "log formats record no headers or query strings", formatProblems, Math.max(formats.size, 1));
  const logProblems = [];
  let logs = 0;
  eachDirective(http.block, (directive) => {
    if (directive.name !== "access_log") return;
    logs += 1;
    if (directive.args[0] === "off") return;
    const format = directive.args[1];
    if (!format || !formats.has(format)) {
      logProblems.push({ where: where(directive), message: `access_log ${directive.args[0]} uses ${format ? `format ${format}, which is not defined here` : "the built-in combined format, which records headers and the full address"}` });
    }
  });
  if (logs === 0) logProblems.push({ where: where(http), message: "no access_log is set, so nginx logs in the combined format" });
  item(result, "access logs use a checked format", logProblems, Math.max(logs, 1));

  const tlsProblems = [];
  let protocolLines = 0;
  eachDirective(http.block, (directive) => {
    if (directive.name !== "ssl_protocols") return;
    protocolLines += 1;
    const old = directive.args.filter((arg) => !/^TLSv1\.[23]$/.test(arg));
    if (old.length) tlsProblems.push({ where: where(directive), message: `ssl_protocols allows ${old.join(", ")}` });
  });
  const listensTls = contexts(directives).some((context) => context.kind === "server" && /\bssl\b/.test(context.server));
  if (listensTls && protocolLines === 0) tlsProblems.push({ where: where(http), message: "a server listens with ssl but ssl_protocols is not set" });
  item(result, "TLS 1.2 and 1.3 only", tlsProblems, Math.max(protocolLines, 1));
  return result;
}
