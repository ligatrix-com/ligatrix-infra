// The files a commit would carry: tracked files plus untracked files git does
// not ignore. Outside a git checkout (a copied folder, an unpacked release) the
// tree is walked and the root .gitignore applied, for the patterns it uses.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

function ignoreRules(root) {
  let text = "";
  try {
    text = readFileSync(join(root, ".gitignore"), "utf8");
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("!"))
    .map((pattern) => {
      const directory = pattern.endsWith("/");
      let body = directory ? pattern.slice(0, -1) : pattern;
      const anchored = body.startsWith("/") || body.includes("/");
      body = body.replace(/^\//, "");
      const source = body.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
      return { directory, anchored, regex: new RegExp(`^${source}$`) };
    });
}

function ignored(rules, path, isDirectory) {
  const name = path.split("/").at(-1);
  return rules.some((rule) => {
    if (rule.directory && !isDirectory) return false;
    return rule.anchored ? rule.regex.test(path) : rule.regex.test(name);
  });
}

/** Returns { files, source } with paths relative to root, sorted. */
export function listFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const files = out.split("\0").filter((file) => file && existsSync(join(root, file)));
    if (files.length > 0 && existsSync(join(root, ".git"))) return { files: files.sort(), source: "git" };
  } catch {
    // not a git checkout: walk the tree
  }
  const rules = ignoreRules(root);
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = relative(root, join(dir, entry.name)).split("\\").join("/");
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (ignored(rules, path, entry.isDirectory())) continue;
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.isFile()) files.push(path);
    }
  };
  walk(root);
  return { files: files.sort(), source: "walk" };
}
