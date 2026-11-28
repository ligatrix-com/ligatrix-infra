import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listFiles } from "../src/files.mjs";
import { checkSecrets } from "../src/secret-checks.mjs";
import { ROOT, copyStack, messages } from "./helpers.mjs";

// Secret-shaped values are assembled here, so this file holds none itself.
const KEY_BLOCK = `-----BEGIN ${"RSA "}PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n`;
const CLOUD_KEY = ["AK", "IA", "Q3EGRIZONB7XHJ2D"].join("");
const GH_TOKEN = ["gh", "p_", "a".repeat(36)].join("");
const ADDRESS = ["postgres://corvane", "pa55word@db:5432/corvane"].join(":");

function scan(setup) {
  const stack = copyStack();
  try {
    setup?.(stack);
    const { files } = listFiles(stack.dir);
    return { found: messages(checkSecrets(stack.dir, files)), files };
  } finally {
    stack.done();
  }
}

test("the repository commits no secret", () => {
  const { files } = listFiles(ROOT);
  const result = checkSecrets(ROOT, files);
  assert.deepEqual(messages(result), []);
  assert.ok(result.facts.scanned > 30, `scanned ${result.facts.scanned} files`);
});

test("a copied stack is scanned file by file and passes", () => {
  const { found, files } = scan();
  assert.deepEqual(found, []);
  assert.ok(files.includes("compose.yaml"));
  assert.ok(!files.includes(".env"));
});

test("a private key in any file is found", () => {
  const { found } = scan((stack) => stack.write("docs/notes.txt", `keep this safe\n${KEY_BLOCK}`));
  assert.deepEqual(found, ["docs/notes.txt:2 holds a private key"]);
});

test("cloud keys, GitHub tokens and passwords in addresses are found", () => {
  const { found } = scan((stack) =>
    stack.write("docs/setup.md", `aws ${CLOUD_KEY}\ntoken ${GH_TOKEN}\n${ADDRESS}\n`),
  );
  assert.deepEqual(found, ["docs/setup.md:1 holds a cloud access key id", "docs/setup.md:2 holds a GitHub token", "docs/setup.md:3 holds a password inside an address"]);
});

test("a literal value for a secret setting is found in config files only", () => {
  const { found } = scan((stack) => {
    stack.edit("compose.yaml", "      PGHOST: db\n", "      PGHOST: db\n      API_TOKEN: abc123def\n");
    stack.write("docs/example.md", "API_TOKEN=abc123def is how a leak looks\n");
  });
  assert.deepEqual(found, ["compose.yaml:154 gives API_TOKEN a literal value"]);
});

test("references to a secret are not secrets", () => {
  const { found } = scan((stack) =>
    stack.edit("compose.yaml", "      PGHOST: db\n", "      PGHOST: db\n      PGPASSWORD: ${POSTGRES_PASSWORD}\n      OTHER_SECRET: \"\"\n      FILE_SECRET: /run/secrets/db\n"),
  );
  assert.deepEqual(found, []);
});

test("a value in .env.example for a secret is refused", () => {
  const { found } = scan((stack) => stack.edit(".env.example", "POSTGRES_PASSWORD=\n", "POSTGRES_PASSWORD=corvane\n"));
  assert.deepEqual(found, [".env.example:8 POSTGRES_PASSWORD has a value; leave it empty in the example"]);
});

test(".env must be ignored and absent", () => {
  const { found } = scan((stack) => {
    stack.edit(".gitignore", ".env\n", "");
    stack.write(".env", "POSTGRES_PASSWORD=from-a-real-host\n");
  });
  assert.ok(found.includes(".gitignore .env is not listed, so it could be committed"), found.join("\n"));
  assert.ok(found.includes(".env .env is in the files a commit would carry"), found.join("\n"));
  assert.ok(found.includes(".env:1 gives POSTGRES_PASSWORD a literal value"), found.join("\n"));
});

test("files git ignores are not scanned when walking a copy", () => {
  const { files } = scan((stack) => {
    mkdirSync(join(stack.dir, "nginx", "certs"), { recursive: true });
    stack.write("nginx/certs/privkey.pem", KEY_BLOCK);
  });
  assert.ok(!files.some((file) => file.startsWith("nginx/certs/")));
});
