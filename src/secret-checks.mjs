// No secret is committed: .env is ignored and absent, .env.example leaves
// every secret empty, and no file a commit would carry holds a private key,
// a cloud or GitHub key, a password in a connection address, or a literal
// value given to a setting whose name says it is secret.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnvFile } from "./env.mjs";
import { group, item } from "./group.mjs";

const SECRET_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY)$/i;

// Built from pieces so this file does not match its own patterns.
const BEGIN = "-----BEGIN ";
const PATTERNS = [
  { name: "a private key", regex: new RegExp(`${BEGIN}(?:[A-Z]+ )*PRIVATE KEY-----`) },
  { name: "a cloud access key id", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "a GitHub token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "a GitHub token", regex: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { name: "a Slack token", regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "a password inside an address", regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:([^\s@/'"$]{3,})@/i },
];

// Files where KEY=VALUE or KEY: VALUE is a setting being given a value.
const SETTING_FILE = /(^|\/)(\.env[^/]*|[^/]*\.(ya?ml|sh|conf)|Dockerfile[^/]*)$|^bin\//;
const ASSIGNMENT = /^\s*(?:export\s+|ENV\s+|-\s+)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*[:=]\s*(.*)$/;

// A value that names where a secret comes from rather than being one.
function isReference(raw) {
  const value = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (value === "" || value === "''" || value === '""') return true;
  if (/^\$/.test(value) || /^\$\{/.test(value)) return true;
  if (/^(changeme|change-me|example|placeholder|xxx+|<[^>]+>)$/i.test(value)) return true;
  if (/^\/(run|var\/run)\/secrets\//.test(value)) return true;
  return false;
}

/** `files` is the list of paths a commit would carry, relative to root. */
export function checkSecrets(root, files) {
  const result = group("secrets", "Secrets");
  const listed = new Set(files);

  let ignore = "";
  try {
    ignore = readFileSync(join(root, ".gitignore"), "utf8");
  } catch {
    // no .gitignore: reported below
  }
  const ignoresEnv = ignore.split(/\r?\n/).some((line) => /^\/?\.env$/.test(line.trim()));
  item(result, ".gitignore keeps .env out", ignoresEnv ? [] : [{ where: ".gitignore", message: ".env is not listed, so it could be committed" }]);
  item(result, ".env is not committed", listed.has(".env") ? [{ where: ".env", message: ".env is in the files a commit would carry" }] : []);

  const exampleProblems = [];
  if (!listed.has(".env.example")) {
    exampleProblems.push({ where: ".env.example", message: "there is no .env.example listing the settings" });
  } else {
    for (const [key, { value, line }] of parseEnvFile(readFileSync(join(root, ".env.example"), "utf8"))) {
      if (SECRET_NAME.test(key) && value !== "") exampleProblems.push({ where: `.env.example:${line}`, message: `${key} has a value; leave it empty in the example` });
    }
  }
  item(result, ".env.example leaves secrets empty", exampleProblems);

  const problems = [];
  let scanned = 0;
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    scanned += 1;
    const settings = SETTING_FILE.test(file) && file !== ".env.example";
    text.split(/\r?\n/).forEach((line, index) => {
      for (const pattern of PATTERNS) {
        if (pattern.regex.test(line)) problems.push({ where: `${file}:${index + 1}`, message: `holds ${pattern.name}` });
      }
      if (!settings) return;
      const match = ASSIGNMENT.exec(line);
      if (match && SECRET_NAME.test(match[1]) && !isReference(match[2].replace(/\s+#.*$/, ""))) {
        problems.push({ where: `${file}:${index + 1}`, message: `gives ${match[1]} a literal value` });
      }
    });
  }
  result.facts = { scanned };
  if (scanned === 0) problems.push({ where: root, message: "no file was scanned, so nothing was checked" });
  item(result, `no secret in ${scanned} files`, problems, scanned * (PATTERNS.length + 1));
  return result;
}
