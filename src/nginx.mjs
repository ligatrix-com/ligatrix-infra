// Reads nginx configuration: a tokenizer and parser for the directive grammar,
// a loader that follows `include` into the repository's own files, and the
// one piece of nginx semantics the header check needs: which add_header
// directives apply to each location. nginx inherits add_header from the
// enclosing level only when a level sets none of its own, so one add_header
// in a location silently drops every header set on its server.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

export class NginxError extends Error {
  constructor(message, file, line) {
    super(`${file}:${line}: ${message}`);
    this.name = "NginxError";
    this.file = file;
    this.line = line;
  }
}

function tokenize(text, file) {
  const tokens = [];
  let line = 1;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") {
      line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === "#") {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (ch === "{" || ch === "}" || ch === ";") {
      tokens.push({ type: ch, line });
      i += 1;
    } else if (ch === '"' || ch === "'") {
      const start = line;
      let value = "";
      i += 1;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === "\\" && i + 1 < text.length) {
          const next = text[i + 1];
          value += next === ch || next === "\\" ? next : `\\${next}`;
          i += 2;
          continue;
        }
        if (text[i] === "\n") line += 1;
        value += text[i];
        i += 1;
      }
      if (i >= text.length) throw new NginxError("unterminated quoted string", file, start);
      i += 1;
      tokens.push({ type: "word", value, quoted: true, line: start });
    } else {
      let value = "";
      while (i < text.length && !/[\s{};]/.test(text[i])) {
        // A "${name}" variable keeps its braces inside the word.
        if (text[i] === "$" && text[i + 1] === "{") {
          const close = text.indexOf("}", i);
          if (close === -1) throw new NginxError("unterminated ${...}", file, line);
          value += text.slice(i, close + 1);
          i = close + 1;
          continue;
        }
        value += text[i];
        i += 1;
      }
      tokens.push({ type: "word", value, quoted: false, line });
    }
  }
  return tokens;
}

/**
 * Parses configuration text into directives:
 *   { name, args: string[], block: directive[] | null, file, line }
 */
export function parseNginx(text, file = "<input>") {
  const tokens = tokenize(text, file);
  let i = 0;
  const parseBlock = (closing) => {
    const directives = [];
    for (;;) {
      const token = tokens[i];
      if (!token) {
        if (closing) throw new NginxError(`block opened here is never closed`, file, closing);
        return directives;
      }
      if (token.type === "}") {
        if (!closing) throw new NginxError("unexpected }", file, token.line);
        i += 1;
        return directives;
      }
      if (token.type !== "word") throw new NginxError(`unexpected ${token.type}`, file, token.line);
      const directive = { name: token.value, args: [], block: null, file, line: token.line };
      i += 1;
      for (;;) {
        const next = tokens[i];
        if (!next) throw new NginxError(`directive "${directive.name}" has no ending ;`, file, directive.line);
        if (next.type === "word") {
          directive.args.push(next.value);
          i += 1;
        } else if (next.type === ";") {
          i += 1;
          break;
        } else if (next.type === "{") {
          i += 1;
          directive.block = parseBlock(next.line);
          break;
        } else {
          throw new NginxError(`directive "${directive.name}" has no ending ;`, file, directive.line);
        }
      }
      directives.push(directive);
    }
  };
  return parseBlock(null);
}

// Files the stock image provides; an include of one of them is left as it is.
const STOCK = new Set(["mime.types", "fastcgi_params", "scgi_params", "uwsgi_params"]);

/**
 * Loads a configuration file and every file it includes. `mounts` maps a
 * container path to a folder in the repository, as compose.yaml mounts them:
 *   loadNginx("nginx/nginx.conf", { mounts: [["/etc/nginx", "nginx"]], root })
 * Returns { directives, files } with includes replaced by their contents.
 */
export function loadNginx(entry, { mounts = [], root = process.cwd() } = {}) {
  const files = [];
  const display = (path) => relative(root, path) || path;
  const resolve = (target) => {
    for (const [inside, outside] of mounts) {
      if (target === inside || target.startsWith(`${inside}/`)) return join(outside, target.slice(inside.length));
    }
    return null;
  };
  const expand = (pattern, from) => {
    const local = pattern.startsWith("/") ? resolve(pattern) : join(dirname(from.path), pattern);
    if (!local) return null;
    const name = basename(local);
    if (!name.includes("*")) {
      try {
        return statSync(local).isFile() ? [local] : [];
      } catch {
        return [];
      }
    }
    const matcher = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`);
    try {
      return readdirSync(dirname(local)).filter((file) => matcher.test(file)).sort().map((file) => join(dirname(local), file));
    } catch {
      return [];
    }
  };
  const load = (path, stack) => {
    if (stack.includes(path)) throw new NginxError(`include loop through ${display(path)}`, display(stack.at(-1)), 0);
    files.push(display(path));
    const directives = parseNginx(readFileSync(path, "utf8"), display(path));
    const walk = (list) =>
      list.flatMap((directive) => {
        if (directive.name === "include" && !directive.block) {
          const target = directive.args[0];
          if (STOCK.has(basename(target ?? ""))) return [{ ...directive, stock: true }];
          const matches = expand(target, { path });
          if (!matches || matches.length === 0) {
            throw new NginxError(`include ${target} matches no file in the repository`, directive.file, directive.line);
          }
          return matches.flatMap((match) => load(match, [...stack, path]));
        }
        return directive.block ? [{ ...directive, block: walk(directive.block) }] : [directive];
      });
    return walk(directives);
  };
  return { directives: load(entry, []), files };
}

/** Directives named `name` directly inside `list`. */
export const own = (list, name) => (list ?? []).filter((directive) => directive.name === name);

/** The first directive named `name` directly inside `list`, or undefined. */
export const first = (list, name) => own(list, name)[0];

function headerMap(list, inherited) {
  const set = own(list, "add_header");
  if (set.length === 0) return inherited;
  const headers = new Map();
  for (const directive of set) {
    const [name = "", value = "", flag] = directive.args;
    headers.set(name.toLowerCase(), { name, value, always: flag === "always", file: directive.file, line: directive.line });
  }
  return headers;
}

/**
 * Every server and location in the http block, with the headers that apply
 * to it once nginx's inheritance rule is applied:
 *   { kind: "server" | "location", server, path, file, line, headers, limitReq }
 */
export function contexts(directives) {
  const http = first(directives, "http");
  if (!http) return [];
  const result = [];
  const httpHeaders = headerMap(http.block, new Map());
  const httpLimits = own(http.block, "limit_req");
  for (const server of own(http.block, "server")) {
    const listen = own(server.block, "listen").map((directive) => directive.args.join(" "));
    const label = `server ${listen.join(", ") || "(no listen)"}`;
    const serverHeaders = headerMap(server.block, httpHeaders);
    const serverLimits = own(server.block, "limit_req").length ? own(server.block, "limit_req") : httpLimits;
    result.push({ kind: "server", server: label, path: null, file: server.file, line: server.line, headers: serverHeaders, limitReq: serverLimits, block: server.block });
    const walk = (list, inheritedHeaders, inheritedLimits) => {
      for (const location of own(list, "location")) {
        const headers = headerMap(location.block, inheritedHeaders);
        const limits = own(location.block, "limit_req").length ? own(location.block, "limit_req") : inheritedLimits;
        result.push({
          kind: "location",
          server: label,
          path: location.args.join(" "),
          file: location.file,
          line: location.line,
          headers,
          limitReq: limits,
          block: location.block,
        });
        walk(location.block, headers, limits);
      }
    };
    walk(server.block, serverHeaders, serverLimits);
  }
  return result;
}

/** Calls fn for every directive in the tree, depth first. */
export function eachDirective(directives, fn) {
  for (const directive of directives) {
    fn(directive);
    if (directive.block) eachDirective(directive.block, fn);
  }
}
