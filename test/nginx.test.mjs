import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { checkHeaders, checkNginxSettings } from "../src/nginx-checks.mjs";
import { NginxError, contexts, loadNginx, parseNginx } from "../src/nginx.mjs";
import { ROOT, messages, read } from "./helpers.mjs";

const HEADERS = read("nginx/snippets/security-headers.conf");
const MOUNTS = [["/etc/nginx", join(ROOT, "nginx")]];

const config = (body, http = "") => parseNginx(`events {}\nhttp {\n${http}\n${body}\n}\n`, "test.conf");
const withHeaders = (body, http = "server_tokens off;") => config(body.replaceAll("HEADERS", HEADERS), http);

test("parses directives, blocks, quotes and comments with line numbers", () => {
  const [events, http] = parseNginx('events {}\nhttp {\n  # a comment\n  add_header X-A "a; b" always;\n}\n', "t.conf");
  assert.equal(events.name, "events");
  const header = http.block[0];
  assert.deepEqual(header.args, ["X-A", "a; b", "always"]);
  assert.equal(header.line, 4);
});

test("refuses a block that is never closed and a missing semicolon", () => {
  assert.throws(() => parseNginx("http {\n  server_tokens off;\n", "t.conf"), NginxError);
  assert.throws(() => parseNginx("server_tokens off\n}", "t.conf"), NginxError);
});

test("loads the stack's configuration through its includes", () => {
  const { directives, files } = loadNginx(join(ROOT, "nginx/nginx.conf"), { mounts: MOUNTS, root: ROOT });
  assert.ok(files.includes("nginx/conf.d/app.conf"));
  assert.ok(files.includes("nginx/snippets/security-headers.conf"));
  const found = contexts(directives).filter((context) => context.kind === "location").map((context) => context.path);
  assert.deepEqual(found, ["= /nginx-health", "/", "~ ^/(healthz|readyz)$", "/api/", "/"]);
});

test("an include that matches no file is an error, not a skip", () => {
  assert.throws(() => loadNginx(join(ROOT, "nginx/nginx.conf"), { mounts: [], root: ROOT }), /matches no file/);
});

test("every location of the stack sends every required header", () => {
  const { directives } = loadNginx(join(ROOT, "nginx/nginx.conf"), { mounts: MOUNTS, root: ROOT });
  const result = checkHeaders(directives);
  assert.deepEqual(messages(result), []);
  assert.equal(result.items.length, 5);
  assert.equal(result.checks, 25);
});

test("a location with its own add_header loses the server's headers", () => {
  const directives = withHeaders("server {\n listen 8443 ssl;\n HEADERS\n location / { }\n location /api/ {\n  add_header Cache-Control no-store always;\n }\n}");
  const found = messages(checkHeaders(directives));
  assert.equal(found.length, 1);
  assert.match(found[0], /location \/api\/ \(8443\): its own add_header drops all 5 headers/);
});

test("inherits headers from http when a server sets none", () => {
  const directives = withHeaders("server {\n listen 8080;\n location / { }\n}", `server_tokens off;\n${HEADERS}`);
  assert.deepEqual(messages(checkHeaders(directives)), []);
});

test("a header without always is reported, since error pages would lack it", () => {
  const directives = withHeaders("server {\n listen 8443 ssl;\n HEADERS\n}".replace("HEADERS", HEADERS.replace('"nosniff" always', '"nosniff"')));
  assert.match(messages(checkHeaders(directives)).join("\n"), /X-Content-Type-Options lacks "always"/);
});

for (const [name, from, to, expected] of [
  ["a short HSTS max-age", "max-age=63072000", "max-age=600", /max-age=600 is under one year/],
  ["a CSP without frame-ancestors", " frame-ancestors 'none';", "", /has no frame-ancestors/],
  ["X-Content-Type-Options other than nosniff", '"nosniff"', '"sniff"', /is sniff, not nosniff/],
  ["an unsafe Referrer-Policy", '"strict-origin-when-cross-origin"', '"unsafe-url"', /unsafe-url sends full addresses/],
  ["a missing Permissions-Policy", /add_header Permissions-Policy[^\n]*\n/, "", /drops Permissions-Policy/],
]) {
  test(`reports ${name}`, () => {
    const headers = HEADERS.replace(from, to);
    assert.notEqual(headers, HEADERS, "the mutation must change the headers");
    const directives = config(`server {\n listen 8443 ssl;\n ${headers}\n}`, "server_tokens off;");
    assert.match(messages(checkHeaders(directives)).join("\n"), expected);
  });
}

test("refuses to pass when there is nothing to check", () => {
  const result = checkHeaders(parseNginx("events {}\nhttp {}\n", "t.conf"));
  assert.match(messages(result).join("\n"), /no server or location was found/);
});

test("the stack's nginx settings pass", () => {
  const { directives } = loadNginx(join(ROOT, "nginx/nginx.conf"), { mounts: MOUNTS, root: ROOT });
  const result = checkNginxSettings(directives);
  assert.deepEqual(messages(result), []);
  assert.deepEqual(result.facts.api, [{ location: "/api/", zone: "api", rate: "10r/s", burst: 20 }]);
});

const settings = (http, server = "location /api/ { limit_req zone=api burst=5; }") =>
  messages(checkNginxSettings(config(`server {\n listen 8443 ssl;\n ${server}\n}`, `ssl_protocols TLSv1.2 TLSv1.3;\nlimit_req_zone $binary_remote_addr zone=api:1m rate=5r/s;\nlog_format plain '$remote_addr $uri $status';\naccess_log /dev/stdout plain;\n${http}`))).join("\n");

test("server_tokens must be off", () => {
  assert.match(settings(""), /server_tokens is not off/);
  assert.equal(settings("server_tokens off;"), "");
});

test("the API location must be rate limited by a defined zone", () => {
  assert.match(settings("server_tokens off;", "location /api/ { }"), /location \/api\/ has no limit_req/);
  assert.match(settings("server_tokens off;", "location /api/ { limit_req zone=nope; }"), /names zone nope, which no limit_req_zone defines/);
  assert.match(settings("server_tokens off;", "location / { }"), /no location serves \/api\//);
});

test("a log format may not record request headers, cookies or query strings", () => {
  const header = "$http_" + "referer";
  assert.match(settings(`server_tokens off;\nlog_format leaky '$remote_addr ${header}';`), /log_format leaky records \$http_referer/);
  assert.match(settings("server_tokens off;\nlog_format q '$request_uri $cookie_sid';"), /records \$request_uri, \$cookie_sid/);
  assert.match(settings("server_tokens off;\naccess_log /var/log/access.log;"), /built-in combined format/);
});

test("old TLS versions are refused", () => {
  assert.match(settings("server_tokens off;\nssl_protocols TLSv1 TLSv1.2;"), /ssl_protocols allows TLSv1\b/);
});
