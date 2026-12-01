import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_FILENAME, ConfigError, loadConfig, parseConfig } from "../config.ts";

const example = () => [{
  name: "claude",
  when: { provider: "^mp-messages$", model: "^claude-" },
  operations: [
    { target: "body", mode: "set", path: "thinking.block_binding.prefix_mismatch_behavior", value: "drop_block", when: { path: "thinking.type", mode: "equals", value: "adaptive" } },
    { target: "body", mode: "append", path: "betas", value: "thinking-binding-controls-2026-08-01" },
  ],
}];

test("compiles the Claude example and validates provider/model regex", () => {
  const rules = parseConfig(example());
  assert.equal(rules.length, 1);
  assert.equal(rules[0]!.name, "claude");
  assert.ok(rules[0]!.provider!.test("mp-messages"));
  assert.ok(rules[0]!.model!.test("claude-opus-5-5-working"));
  assert.equal(rules[0]!.operations.length, 2);
});

test("ships a synchronized provider-independent Claude rule", () => {
  const shipped = JSON.parse(readFileSync(new URL("../../../request-tailor.json", import.meta.url), "utf8"));
  const preset = JSON.parse(readFileSync(new URL("../../../pi-preset.json", import.meta.url), "utf8"));
  assert.deepEqual(shipped, { rules: preset.files["request-tailor.json"].rules });
  const [rule] = parseConfig(shipped);
  assert.equal(rule!.provider, undefined);
  assert.ok(rule!.model!.test("claude-opus-5-5-working"));
  assert.equal(rule!.model!.test("gpt-6"), false);
});

test("rejects malformed rules with rule and operation locations", () => {
  for (const value of [null, {}, { rules: null }, { rules: [], extra: true }, [{}], [{ name: "x", operations: [] }]]) assert.throws(() => parseConfig(value), ConfigError);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "set", path: "a", value: 1, extra: true }] }]), /rules\[0\]\.operations\[0\].*unknown field/);
  assert.throws(() => parseConfig([{ name: "x", when: { provider: "[" }, operations: [{ target: "body", mode: "delete", path: "a" }] }]), /invalid regex/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "set", path: "a.__proto__.x", value: 1 }] }]), /unsafe JSON path/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "set", path: "a", value: { constructor: {} } }] }]), /unsafe key/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "headers", mode: "set", path: "x", value: 1 }] }]), /string value/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "delete", path: "a", when: { all: [], any: [] } }] }]), /mutually exclusive/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "headers", mode: "set", path: "x", value: "a\r\nbad" }] }]), /single-line/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "headers", mode: "set", path: "x.y", value: "a" }] }]), /header name/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "delete", path: "a", keep_origin: true }] }]), /unknown field/);
  assert.throws(() => parseConfig([{ name: "x", operations: [{ target: "body", mode: "set", path: "a", value: 1, when: { path: "a", mode: "regex", value: "[" } }] }]), /invalid regex/);
});

test("missing config is a no-op and malformed JSON fails closed", t => {
  const dir = mkdtempSync(join(tmpdir(), "request-tailor-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(loadConfig(dir), []);
  writeFileSync(join(dir, CONFIG_FILENAME), "{");
  assert.throws(() => loadConfig(dir), /invalid JSON/);
  writeFileSync(join(dir, CONFIG_FILENAME), JSON.stringify(example()));
  assert.equal(loadConfig(dir).length, 1);
});
