import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerMemoryTools } from "../tools.ts";
import { fixture } from "./helpers.ts";

describe("memory tool schemas under host validateToolArguments", () => {
  it("accepts valid payloads and rejects unknown fields or invalid patterns", t => {
    const { store } = fixture(t);
    const tools = new Map<string, ToolDefinition>();
    const pi = { registerTool(def: ToolDefinition) { tools.set(def.name, def); } } as unknown as ExtensionAPI;
    registerMemoryTools(pi, async () => ({ store, assertActive: () => {} }));

    const asTool = (name: string) => {
      const def = tools.get(name)!;
      return { name: def.name, description: def.description, parameters: def.parameters };
    };

    assert.deepEqual(
      validateToolArguments(asTool("memory_tree"), { type: "toolCall", id: "1", name: "memory_tree", arguments: { prefix: "null", includeArchive: false } }),
      { prefix: "null", includeArchive: false },
    );
    assert.deepEqual(
      validateToolArguments(asTool("memory_search"), { type: "toolCall", id: "2", name: "memory_search", arguments: { query: "pnpm", topicPrefix: "null", includeArchive: false, limit: "10" } }),
      { query: "pnpm", topicPrefix: "null", includeArchive: false, limit: "10" },
    );
    assert.deepEqual(
      validateToolArguments(asTool("memory_add"), { type: "toolCall", id: "3", name: "memory_add", arguments: { fact: "Use pnpm", topic: "default", detail: "null", pinned: false } }),
      { fact: "Use pnpm", topic: "default", detail: "null", pinned: false },
    );
    assert.deepEqual(
      validateToolArguments(asTool("memory_update"), { type: "toolCall", id: "4", name: "memory_update", arguments: { id: "mem_a1b2c3d4", fact: "null", detail: "null", pinned: "true" } }),
      { id: "mem_a1b2c3d4", fact: "null", detail: "null", pinned: "true" },
    );

    assert.throws(() => validateToolArguments(asTool("memory_tree"), { type: "toolCall", id: "5", name: "memory_tree", arguments: { prefix: "null", includeArchive: false, extra: true } }));
    assert.throws(() => validateToolArguments(asTool("memory_update"), { type: "toolCall", id: "6", name: "memory_update", arguments: { id: "not-an-id", fact: "x", detail: "null", pinned: "null" } }));
    assert.throws(() => validateToolArguments(asTool("memory_search"), { type: "toolCall", id: "7", name: "memory_search", arguments: { query: "x", topicPrefix: "null", includeArchive: false, limit: "1.5" } }));
  });
});
