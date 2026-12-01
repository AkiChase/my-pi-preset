import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../config.ts";
import { applyRules, normalizeHeaders } from "../engine.ts";

const scope = { provider: "mp-messages", model: "claude-opus-5-5-working" };
const rules = (operations: unknown[], when: unknown = {}) => parseConfig([{ name: "test", when, operations }]);
const run = (input: Record<string, unknown>, operations: unknown[], target: "body" | "headers" = "body") => applyRules(input, target, rules(operations), scope);

test("applies ordered operations and later conditions see earlier changes", () => {
  const input = { thinking: { type: "enabled" }, betas: ["existing"] };
  const result = run(input, [
    { target: "body", mode: "set", path: "thinking.type", value: "adaptive" },
    { target: "body", mode: "set", path: "thinking.block_binding.prefix_mismatch_behavior", value: "drop_block", when: { path: "thinking.type", mode: "equals", value: "adaptive" } },
    { target: "body", mode: "append", path: "betas", value: "new" },
    { target: "body", mode: "append", path: "betas", value: "new" },
  ]);
  assert.equal(result.changed, true);
  assert.deepEqual(result.value, { thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }, betas: ["existing", "new"] });
  assert.deepEqual(input, { thinking: { type: "enabled" }, betas: ["existing"] });
});

test("provider and model regex gate the whole rule", () => {
  const configured = rules([{ target: "body", mode: "set", path: "x", value: 1 }], { provider: "^mp-messages$", model: "^claude-" });
  assert.equal(applyRules({}, "body", configured, scope).changed, true);
  assert.equal(applyRules({}, "body", configured, { ...scope, provider: "other" }).changed, false);
  assert.equal(applyRules({}, "body", configured, { ...scope, model: "gpt" }).changed, false);
});

test("supports all/any and every comparison mode", () => {
  const input = { name: "claude-test", count: 3, nullable: null, list: [1] };
  const conditions = [
    { path: "name", mode: "prefix", value: "claude" }, { path: "name", mode: "suffix", value: "test" },
    { path: "name", mode: "contains", value: "de-" }, { path: "name", mode: "regex", value: "^claude-[a-z]+$" },
    { path: "count", mode: "gt", value: 2 }, { path: "count", mode: "gte", value: 3 },
    { path: "count", mode: "lt", value: 4 }, { path: "count", mode: "lte", value: 3 },
    { path: "nullable", mode: "equals", value: null }, { path: "list", mode: "equals", value: [1] },
    { path: "missing", mode: "not_exists" }, { path: "count", mode: "exists" },
  ];
  for (const when of conditions) assert.equal(run(input, [{ target: "body", mode: "set", path: "hit", value: true, when }]).value.hit, true, JSON.stringify(when));
  assert.equal(run({ name: 42 }, [{ target: "body", mode: "set", path: "hit", value: true, when: { path: "name", mode: "regex", value: "42" } }]).changed, false);
  assert.equal(run(input, [{ target: "body", mode: "set", path: "hit", value: true, when: { all: [{ path: "count", mode: "gt", value: 2 }, { path: "name", mode: "prefix", value: "gpt" }] } }]).changed, false);
  assert.equal(run(input, [{ target: "body", mode: "set", path: "hit", value: true, when: { any: [{ path: "count", mode: "gt", value: 2 }, { path: "name", mode: "prefix", value: "gpt" }] } }]).value.hit, true);
});

test("supports merge, copy, move, delete, replace and keep_origin", () => {
  const result = run({ a: { x: 1 }, text: "a-b-a", list: ["a", "b"] }, [
    { target: "body", mode: "merge", path: "a", value: { y: 2 } },
    { target: "body", mode: "copy", from: "a.x", to: "copy" },
    { target: "body", mode: "move", from: "a.y", to: "moved" },
    { target: "body", mode: "delete", path: "copy" },
    { target: "body", mode: "replace", path: "text", from: "a", to: "x" },
    { target: "body", mode: "regex_replace", path: "text", from: "x-", to: "y" },
    { target: "body", mode: "remove", path: "list", value: "a" },
    { target: "body", mode: "set", path: "a.x", value: 9, keep_origin: true },
    { target: "body", mode: "set", path: "missing", value: 3, keep_origin: true },
  ]);
  assert.deepEqual(result.value, { a: { x: 1 }, moved: 2, text: "yb-x", list: ["b"], missing: 3 });
});

test("supports array prepend/append and string operations", () => {
  assert.deepEqual(run({ a: [2] }, [
    { target: "body", mode: "prepend", path: "a", value: 1 }, { target: "body", mode: "append", path: "a", value: 3 },
  ]).value.a, [1, 2, 3]);
  assert.deepEqual(run({ a: "b" }, [{ target: "body", mode: "prepend", path: "a", value: "a" }, { target: "body", mode: "append", path: "a", value: "c" }]).value.a, "abc");
});

test("normalizes and edits headers case-insensitively without duplicate beta values", () => {
  const input = normalizeHeaders({ "Anthropic-Beta": "one,two", Authorization: "secret" });
  const result = run(input, [
    { target: "headers", mode: "append", path: "anthropic-beta", value: "two,three" },
    { target: "headers", mode: "set", path: "X-Test", value: "yes" },
    { target: "headers", mode: "delete", path: "AUTHORIZATION" },
  ], "headers");
  assert.deepEqual(result.value, { "anthropic-beta": "one,two,three", "x-test": "yes" });
  assert.deepEqual(input, { "anthropic-beta": "one,two", authorization: "secret" });
});

test("append creates a missing body array and a missing header", () => {
  assert.deepEqual(run({}, [{ target: "body", mode: "append", path: "betas", value: "beta" }]).value, { betas: ["beta"] });
  assert.deepEqual(run({}, [{ target: "headers", mode: "append", path: "x-test", value: "one" }], "headers").value, { "x-test": "one" });
});

test("skips invalid runtime types without changing input", () => {
  const input = { a: 1, list: [] };
  const result = run(input, [
    { target: "body", mode: "copy", from: "missing", to: "x" },
    { target: "body", mode: "append", path: "a", value: "x" },
    { target: "body", mode: "remove", path: "list", value: "missing" },
    { target: "body", mode: "set", path: "list.3", value: "x" },
  ]);
  assert.deepEqual(result.value, input);
  assert.equal(result.changed, false);
});
