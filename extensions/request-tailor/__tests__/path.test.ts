import assert from "node:assert/strict";
import { test } from "node:test";
import { deletePath, getPath, parsePath, setPath } from "../path.ts";

test("parses safe object and array paths", () => {
  assert.deepEqual(parsePath("thinking.block_binding.prefix_mismatch_behavior"), ["thinking", "block_binding", "prefix_mismatch_behavior"]);
  assert.deepEqual(parsePath("tools.0.name"), ["tools", "0", "name"]);
  assert.deepEqual(parsePath("items.-1"), ["items", "-1"]);
  assert.deepEqual(parsePath("anthropic-beta"), ["anthropic-beta"]);
  for (const path of ["", ".a", "a.", "a..b", "a.*", "a.-2", "__proto__.x", "a.constructor.x", "a[0]"]) assert.equal(parsePath(path), undefined, path);
});

test("gets, creates, updates and deletes nested paths", () => {
  const root: Record<string, unknown> = {};
  assert.equal(setPath(root, parsePath("thinking.block_binding.prefix_mismatch_behavior")!, "drop_block"), true);
  assert.deepEqual(getPath(root, parsePath("thinking.block_binding")!), { found: true, value: { prefix_mismatch_behavior: "drop_block" } });
  setPath(root, parsePath("tools.0.name")!, "read");
  assert.deepEqual(root.tools, [{ name: "read" }]);
  assert.equal(setPath(root, parsePath("tools.2.name")!, "write"), false);
  assert.deepEqual(getPath(root, parsePath("tools.-1.name")!), { found: true, value: "read" });
  assert.equal(deletePath(root, parsePath("tools.0")!), true);
  assert.deepEqual(root.tools, []);
  assert.equal(deletePath(root, parsePath("missing")!), false);
});

test("does not traverse inherited properties or replace scalar parents", () => {
  const root = { a: 1 };
  assert.equal(getPath(root, parsePath("toString")!).found, false);
  setPath(root, parsePath("a.b")!, 2);
  assert.deepEqual(root, { a: { b: 2 } });
});
