import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerMemoryTools } from "../tools.ts";
import { fixture } from "./helpers.ts";

function textOf(res: { content: ReadonlyArray<{ type: string; text?: string }> }): string {
  return res.content.map(c => (c.type === "text" ? c.text ?? "" : "")).join("");
}

function setupTools(store: ReturnType<typeof fixture>["store"], cwd: string) {
  const tools = new Map<string, ToolDefinition>();
  const pi = { registerTool(def: ToolDefinition) { tools.set(def.name, def); } } as unknown as ExtensionAPI;
  registerMemoryTools(pi, async () => ({ store, assertActive: () => {} }));
  const call = async (name: string, params: Record<string, unknown>, signal?: AbortSignal) => {
    const def = tools.get(name)!;
    return def.execute("call-1", params as never, signal, () => {}, { cwd } as never);
  };
  return { tools, call };
}

describe("memory tools", () => {
  it("supports full add -> tree -> get -> search -> update -> forget lifecycle", async t => {
    const { project, store } = fixture(t);
    const { call } = setupTools(store, project.root);

    const added = await call("memory_add", {
      fact: "网关拒绝下划线请求头",
      topic: "api/gateway",
      detail: "请求头名称不能包含下划线，必须使用连字符。",
      pinned: true,
    });
    assert.equal(added.isError, undefined);
    const id = (added.details as { entry: { id: string } }).entry.id;
    assert.match(id, /^mem_[a-f0-9]{8}$/);

    const tree = await call("memory_tree", { prefix: "null", includeArchive: false });
    assert.equal(tree.isError, undefined);
    assert.equal((tree.details as { total: number }).total, 1);

    const got = await call("memory_get", { topic: "api/gateway", includeArchive: true });
    assert.equal(got.isError, undefined);
    assert.match(textOf(got), /必须使用连字符/);

    const searched = await call("memory_search", {
      query: "网关下划线请求头",
      topicPrefix: "null",
      includeArchive: false,
      limit: "default",
    });
    assert.equal(searched.isError, undefined);
    assert.equal((searched.details as { total: number }).total, 1);

    const updated = await call("memory_update", {
      id,
      fact: "null",
      detail: "必须使用连字符（例如 X-Request-Id）。",
      pinned: "false",
    });
    assert.equal(updated.isError, undefined);
    assert.match(textOf(updated), /Updated/);

    const forgotten = await call("memory_forget", { target: id });
    assert.equal(forgotten.isError, undefined);
    assert.match(textOf(forgotten), /Forgotten/);
  });

  it("rejects unknown fields, no-op updates, invalid IDs, and missing topics with isError=true", async t => {
    const { project, store } = fixture(t);
    const { call } = setupTools(store, project.root);

    const extra = await call("memory_tree", { prefix: "null", includeArchive: false, extra: 1 });
    assert.equal(extra.isError, true);

    const noopUpdate = await call("memory_update", { id: "mem_12345678", fact: "null", detail: "null", pinned: "null" });
    assert.equal(noopUpdate.isError, true);

    const badId = await call("memory_update", { id: "bad", fact: "x", detail: "null", pinned: "null" });
    assert.equal(badId.isError, true);

    const missing = await call("memory_get", { topic: "does/not/exist", includeArchive: false });
    assert.equal(missing.isError, true);

    const badLimit = await call("memory_search", { query: "abc", topicPrefix: "null", includeArchive: false, limit: "99" });
    assert.equal(badLimit.isError, true);
  });
});
