// Shared by the tests: the repository's own files, and a throwaway copy of the
// stack that a test can break without touching the real one.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const read = (path) => readFileSync(join(ROOT, path), "utf8");

const SKIP = new Set([".git", "node_modules", ".env", "certs", "backups", "var", "test"]);

/** Copies the stack into a temporary folder; returns { dir, edit, write, done }. */
export function copyStack() {
  const base = mkdtempSync(join(tmpdir(), "infra-test-"));
  const dir = join(base, "stack");
  cpSync(ROOT, dir, { recursive: true, filter: (source) => source === ROOT || !SKIP.has(basename(source)) });
  return {
    dir,
    /** Replaces `from`, which must appear exactly once, with `to`. */
    edit(file, from, to) {
      const path = join(dir, file);
      const text = readFileSync(path, "utf8");
      const count = text.split(from).length - 1;
      if (count !== 1) throw new Error(`${file}: "${from}" appears ${count} times, expected once`);
      writeFileSync(path, text.replace(from, to));
    },
    write(file, text) {
      writeFileSync(join(dir, file), text);
    },
    done() {
      rmSync(base, { recursive: true, force: true });
    },
  };
}

/** Every problem message in a check group, or in a whole result. */
export function messages(target) {
  const groups = target.groups ?? [target];
  return groups.flatMap((group) => group.items.flatMap((item) => item.problems.map((problem) => `${problem.where} ${problem.message}`)));
}
