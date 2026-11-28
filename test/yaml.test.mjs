import assert from "node:assert/strict";
import { test } from "node:test";
import { interpolate, parseEnvFile } from "../src/env.mjs";
import { YamlError, lineOf, parseYaml } from "../src/yaml.mjs";
import { read } from "./helpers.mjs";

test("parses the stack's compose.yaml into services", () => {
  const doc = parseYaml(read("compose.yaml"));
  assert.deepEqual(Object.keys(doc.services), ["db", "app", "nginx", "backup"]);
  assert.equal(doc.services.db.read_only, true);
  assert.deepEqual(doc.services.db.cap_drop, ["ALL"]);
  assert.deepEqual(doc.services.app.healthcheck.test, ["CMD", "node", "src/healthcheck.mjs"]);
  assert.equal(doc.networks.backend.internal, true);
});

test("records the line each key was read from", () => {
  const doc = parseYaml("name: x\nservices:\n  web:\n    image: a:1.0\n    user: \"1:1\"\n");
  assert.equal(lineOf(doc, "services"), 2);
  assert.equal(lineOf(doc.services.web, "user"), 5);
});

test("reads scalars the way Compose does", () => {
  const doc = parseYaml("a: true\nb: 12\nc: \"12\"\nd: 'it''s'\ne: null\nf: \"a\\\"b\"\ng: x # comment\nh: {}\ni: [one, \"two\", 3]\n");
  assert.deepEqual(doc, { a: true, b: 12, c: "12", d: "it's", e: null, f: 'a"b', g: "x", h: {}, i: ["one", "two", 3] });
});

test("reads lists of scalars and lists of mappings", () => {
  const doc = parseYaml("ports:\n  - \"80:8080\"\n  - 443:8443\nvolumes:\n  - type: volume\n    source: data\n");
  assert.deepEqual(doc.ports, ["80:8080", "443:8443"]);
  assert.deepEqual(doc.volumes, [{ type: "volume", source: "data" }]);
});

for (const [name, text, fragment] of [
  ["an anchor", "a: &x 1\n", "not supported"],
  ["an alias", "a: *x\n", "not supported"],
  ["a tag", "a: !reset []\n", "not supported"],
  ["a block scalar", "a: |\n  text\n", "not supported"],
  ["a tab in indentation", "a:\n\tb: 1\n", "tab in indentation"],
  ["a duplicate key", "a: 1\na: 2\n", 'duplicate key "a"'],
  ["a second document", "a: 1\n---\nb: 2\n", "multiple documents"],
  ["an unterminated string", 'a: "open\n', "unterminated"],
]) {
  test(`refuses ${name} with its line number`, () => {
    assert.throws(
      () => parseYaml(text),
      (error) => error instanceof YamlError && error.message.includes(fragment) && typeof error.line === "number",
    );
  });
}

test("parses env files and applies Compose interpolation", () => {
  const vars = parseEnvFile("# settings\nA=1\nB=\"two words\"\nexport C=3 # note\nEMPTY=\n");
  assert.equal(vars.get("B").value, "two words");
  assert.equal(vars.get("C").value, "3");
  assert.equal(vars.get("A").line, 2);
  assert.equal(interpolate("x${A}-${MISSING:-d}-${EMPTY:-e}-${EMPTY-f}-$$HOME-$C", vars), "x1-d-e--$HOME-3");
});
