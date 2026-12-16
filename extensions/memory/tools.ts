import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  integerString,
  nullableEnum,
  parseControls,
  sentinelString,
} from "../shared/tool-arguments.ts";
import { MAX_DETAIL_CHARS, MAX_FACT_CHARS } from "./layout.ts";
import { MemoryError, fail } from "./policy.ts";
import type { MemoryStore } from "./store.ts";

export interface ToolOrigin { store: MemoryStore; assertActive: () => void }
export type GetOrigin = (cwd: string, signal?: AbortSignal) => ToolOrigin | Promise<ToolOrigin>;

const MAX_RESPONSE_BYTES = 16 * 1024;
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/u;

const result = (text: string, details: unknown, isError = false) => ({
  content: [{ type: "text" as const, text }],
  details,
  ...(isError ? { isError: true } : {}),
});

async function boundary(operation: () => Promise<ReturnType<typeof result>>): Promise<ReturnType<typeof result>> {
  try {
    return await operation();
  } catch (error) {
    const code = error instanceof MemoryError ? error.code : "io";
    // Raw OS / parser errors may contain credentials or untrusted paths. Do not echo them.
    const message = error instanceof MemoryError ? error.message : "Memory operation failed due to a filesystem or permission error.";
    return result(message, { error: code }, true);
  }
}

function checkShortQuery(value: unknown, field: string, maxLen = 200): string {
  if (typeof value !== "string") fail("args", `\`${field}\` must be a string.`);
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > maxLen || CONTROL_RE.test(trimmed)) {
    fail("args", `\`${field}\` must be a non-empty, control-free string of at most ${maxLen} characters.`);
  }
  return trimmed;
}

function checkBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") fail("args", `\`${field}\` must be a boolean.`);
  return value;
}

function parseTreeArgs(raw: unknown): { prefix?: string; includeArchive: boolean } {
  let parsed;
  try {
    parsed = parseControls(raw, ["prefix", "includeArchive"], { prefix: { kind: "nullable" } });
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_tree arguments.");
  }
  const prefix = parsed.values.prefix !== undefined ? checkShortQuery(parsed.values.prefix, "prefix", 160) : undefined;
  const includeArchive = checkBoolean(parsed.values.includeArchive, "includeArchive");
  return { prefix, includeArchive };
}

function parseGetArgs(raw: unknown): { topic: string; includeArchive: boolean } {
  let parsed;
  try {
    parsed = parseControls(raw, ["topic", "includeArchive"], {});
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_get arguments.");
  }
  const topic = checkShortQuery(parsed.values.topic, "topic", 200);
  const includeArchive = checkBoolean(parsed.values.includeArchive, "includeArchive");
  return { topic, includeArchive };
}

function parseSearchArgs(raw: unknown): { query: string; topicPrefix?: string; includeArchive: boolean; limit: number } {
  let parsed;
  try {
    parsed = parseControls(raw, ["query", "topicPrefix", "includeArchive", "limit"], {
      topicPrefix: { kind: "nullable" },
      limit: { kind: "defaultable", integer: { min: 1 } },
    });
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_search arguments.");
  }
  const query = checkShortQuery(parsed.values.query, "query", 200);
  const topicPrefix = parsed.values.topicPrefix !== undefined ? checkShortQuery(parsed.values.topicPrefix, "topicPrefix", 160) : undefined;
  const includeArchive = checkBoolean(parsed.values.includeArchive, "includeArchive");
  const limit = parsed.values.limit !== undefined ? Number(parsed.values.limit) : 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    fail("args", "`limit` must be an integer string from 1 to 50, or \"default\".");
  }
  return { query, topicPrefix, includeArchive, limit };
}

function parseAddArgs(raw: unknown): { fact: string; topic?: string; detail?: string; pinned: boolean } {
  let parsed;
  try {
    parsed = parseControls(raw, ["fact", "topic", "detail", "pinned"], {
      topic: { kind: "defaultable" },
      detail: { kind: "nullable" },
    });
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_add arguments.");
  }
  const fact = typeof parsed.values.fact === "string" ? parsed.values.fact : fail("args", "`fact` must be a non-empty string.");
  const topic = parsed.values.topic !== undefined ? checkShortQuery(parsed.values.topic, "topic", 200) : undefined;
  const detail = parsed.values.detail !== undefined
    ? (typeof parsed.values.detail === "string" ? parsed.values.detail : fail("args", "`detail` must be a string or \"null\"."))
    : undefined;
  const pinned = checkBoolean(parsed.values.pinned, "pinned");
  return { fact, topic, detail, pinned };
}

function parseUpdateArgs(raw: unknown): { id: string; fact?: string; detail?: string; pinned?: boolean } {
  let parsed;
  try {
    parsed = parseControls(raw, ["id", "fact", "detail", "pinned"], {
      fact: { kind: "nullable" },
      detail: { kind: "nullable" },
      pinned: { kind: "nullable" },
    });
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_update arguments.");
  }
  const id = typeof parsed.values.id === "string" ? parsed.values.id.trim() : "";
  if (!/^mem_[a-f0-9]{8}$/.test(id)) fail("args", "`id` must be a valid memory ID (e.g. mem_a1b2c3d4).");
  const fact = parsed.values.fact !== undefined
    ? (typeof parsed.values.fact === "string" ? parsed.values.fact : fail("args", "`fact` must be a string or \"null\"."))
    : undefined;
  const detail = parsed.values.detail !== undefined
    ? (typeof parsed.values.detail === "string" ? parsed.values.detail : fail("args", "`detail` must be a string or \"null\"."))
    : undefined;
  let pinned: boolean | undefined;
  if (parsed.values.pinned !== undefined) {
    if (parsed.values.pinned === "true") pinned = true;
    else if (parsed.values.pinned === "false") pinned = false;
    else fail("args", "`pinned` must be \"true\", \"false\", or \"null\".");
  }
  if (fact === undefined && detail === undefined && pinned === undefined) {
    fail("args", "Provide at least one field to update (`fact`, `detail`, or `pinned`).");
  }
  return { id, fact, detail, pinned };
}

function parseForgetArgs(raw: unknown): { target: string } {
  let parsed;
  try {
    parsed = parseControls(raw, ["target"], {});
  } catch (error) {
    fail("args", error instanceof Error ? error.message : "Invalid memory_forget arguments.");
  }
  return { target: checkShortQuery(parsed.values.target, "target", 200) };
}

export function registerMemoryTools(pi: ExtensionAPI, getOrigin: GetOrigin): void {
  pi.registerTool({
    name: "memory_tree",
    label: "memory_tree",
    description: "List project memory topics (L1 tree) with entry counts, sizes, and latest fact previews. Use \"null\" for prefix to list all topics.",
    promptSnippet: "Browse project memory topic tree (L1).",
    promptGuidelines: [`memory_tree usage:
  - Set prefix to "null" to list all topics, or a topic prefix such as "build" to filter a subtree.
  - Set includeArchive to true only when you also need rolled-over cold archive files.
  Examples:
  - All topics: {"prefix":"null","includeArchive":false}`],
    parameters: Type.Object({
      prefix: sentinelString("Topic prefix filter (e.g. \"build\"), or \"null\" for all topics."),
      includeArchive: Type.Boolean({ description: "Whether to include archived history files." }),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const { prefix, includeArchive } = parseTreeArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      origin.assertActive();
      const nodes = origin.store.tree({ prefix, includeArchive });
      origin.assertActive();
      const kept = [];
      let truncated = false;
      for (const node of nodes) {
        kept.push(node);
        if (Buffer.byteLength(JSON.stringify({ total: nodes.length, truncated: true, nodes: kept })) > MAX_RESPONSE_BYTES) {
          kept.pop();
          truncated = true;
          break;
        }
      }
      const payload = { total: nodes.length, truncated, nodes: kept };
      return result(JSON.stringify(payload), payload);
    }),
  });

  pi.registerTool({
    name: "memory_get",
    label: "memory_get",
    description: "Read a single project memory topic (L2) or archive file by canonical topic path, returning its entries and full Markdown content.",
    promptSnippet: "Read full entries of a project memory topic (L2).",
    parameters: Type.Object({
      topic: Type.String({ minLength: 1, maxLength: 200, description: "Canonical topic path (e.g. \"general\", \"build/pnpm\") or archive path (\"archive/topics/...\")." }),
      includeArchive: Type.Boolean({ description: "Whether to also list related monthly archive file paths." }),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const { topic, includeArchive } = parseGetArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      origin.assertActive();
      const detail = origin.store.get(topic, { includeArchive });
      origin.assertActive();
      if (!detail) return result(`Memory topic not found: ${topic}`, { error: "missing", topic }, true);
      const header = JSON.stringify({
        path: detail.path,
        kind: detail.kind,
        topic: detail.topic,
        entryCount: detail.entries.length,
        charCount: detail.charCount,
        ...(detail.maxChars ? { maxChars: detail.maxChars } : {}),
        ...(detail.compactPending ? { compactPending: true } : {}),
        ...(detail.updatedAt ? { updatedAt: detail.updatedAt } : {}),
        ...(detail.archiveFiles.length > 0 ? { archiveFiles: detail.archiveFiles } : {}),
      });
      return result(`${header}\n\n${detail.content}`, detail);
    }),
  });

  pi.registerTool({
    name: "memory_search",
    label: "memory_search",
    description: "Full-text BM25 search across project memory topics (CJK + ASCII hybrid tokenizer). Returns ranked entry hits with snippets and line numbers.",
    promptSnippet: "Full-text BM25 search across project memory.",
    promptGuidelines: [`memory_search usage:
  - Supports Chinese and English queries across both fact lines and detail bodies.
  - Set topicPrefix to "null" for all topics, and limit to "default" (20) or an integer string from "1" to "50".
  Examples:
  - Search all active memories: {"query":"pnpm workspace","topicPrefix":"null","includeArchive":false,"limit":"default"}`],
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: 200, description: "Search query (Chinese and/or English keywords)." }),
      topicPrefix: sentinelString("Optional topic prefix filter (e.g. \"build\"), or \"null\" for all topics."),
      includeArchive: Type.Boolean({ description: "Whether to also search rolled-over archive files." }),
      limit: integerString(["default"], "Maximum hits as an integer string (1-50), or \"default\" (20)."),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const { query, topicPrefix, includeArchive, limit } = parseSearchArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      origin.assertActive();
      const hits = origin.store.search(query, { topicPrefix, includeArchive, limit });
      origin.assertActive();
      const payload = { total: hits.length, hits };
      return result(JSON.stringify(payload), payload);
    }),
  });

  pi.registerTool({
    name: "memory_add",
    label: "memory_add",
    description: "Add a new durable fact to project memory under a multi-level topic (default \"general\"). Returns the generated mem_<hex> ID. Do not save daily logs, task status, code/Git/AGENTS facts, or secrets.",
    promptSnippet: "Add a durable fact to project memory.",
    promptGuidelines: [`memory_add usage:
  - Keep fact concise and single-line (<= ${MAX_FACT_CHARS} chars); put rationale or how-to-apply in detail (<= ${MAX_DETAIL_CHARS} chars) or "null".
  - Set topic to "default" (stores under "general") or a multi-level slug such as "build/pnpm" (max depth 4).
  - Set pinned to true only for high-priority durable rules that must stay in the L0 startup snapshot.
  Examples:
  - Add memory: {"fact":"Use pnpm with autoInstallPeers=false","topic":"build/pnpm","detail":"Prevents installing host SDK peers.","pinned":true}`],
    parameters: Type.Object({
      fact: Type.String({ minLength: 1, maxLength: MAX_FACT_CHARS, description: `Concise single-line durable fact (<= ${MAX_FACT_CHARS} chars).` }),
      topic: sentinelString("Multi-level topic path (e.g. \"build/pnpm\", max depth 4), or \"default\" for \"general\"."),
      detail: sentinelString(`Optional multi-line detail / rationale (<= ${MAX_DETAIL_CHARS} chars), or "null" when omitted.`),
      pinned: Type.Boolean({ description: "Pin this fact so it stays prioritized in L0 and protected from rollover." }),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const input = parseAddArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      const saved = await origin.store.add(input, origin.assertActive);
      if (saved.indexNeedsRepair) {
        return result(
          `Saved ${saved.entry.id} (${saved.entry.topic}), but the index needs repair. Run /memory reconcile; do not repeat creation.`,
          saved,
          true,
        );
      }
      origin.assertActive();
      const notes = [
        saved.entry.pinned ? "[pinned]" : "",
        saved.archivedCount > 0 ? `(rolled ${saved.archivedCount} old entries to archive)` : "",
        saved.compactPending ? "(topic approaching cap; /memory compact recommended)" : "",
      ].filter(Boolean).join(" ");
      return result(
        `Saved ${saved.entry.id} (${saved.entry.topic})${notes ? ` ${notes}` : ""}: ${saved.entry.fact}`,
        saved,
      );
    }),
  });

  pi.registerTool({
    name: "memory_update",
    label: "memory_update",
    description: "Update an existing project memory entry by its mem_<hex> ID. Set unchanged fields to \"null\".",
    promptSnippet: "Update an existing memory entry by ID.",
    promptGuidelines: [`memory_update usage:
  - Provide the exact mem_<hex> id and at least one changed field among fact, detail, or pinned.
  - Set unchanged fields to "null". pinned accepts "true", "false", or "null".
  Examples:
  - Pin an entry: {"id":"mem_a1b2c3d4","fact":"null","detail":"null","pinned":"true"}`],
    parameters: Type.Object({
      id: Type.String({ pattern: "^mem_[a-f0-9]{8}$", description: "Exact memory ID (e.g. \"mem_a1b2c3d4\")." }),
      fact: sentinelString(`Updated single-line fact (<= ${MAX_FACT_CHARS} chars), or "null" to keep unchanged.`),
      detail: sentinelString(`Updated detail body (<= ${MAX_DETAIL_CHARS} chars), or "null" to keep unchanged.`),
      pinned: nullableEnum(["true", "false"] as const, "Set \"true\" to pin, \"false\" to unpin, or \"null\" to keep unchanged."),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const { id, ...patch } = parseUpdateArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      const updated = await origin.store.update(id, patch, origin.assertActive);
      if (!updated.ok) return result(`Memory not found: ${id}`, updated, true);
      if (updated.indexNeedsRepair) {
        return result(`Updated ${updated.entry.id}, but the index needs repair. Run /memory reconcile.`, updated, true);
      }
      origin.assertActive();
      return result(`Updated ${updated.entry.id} (${updated.entry.topic})${updated.entry.pinned ? " [pinned]" : ""}: ${updated.entry.fact}`, updated);
    }),
  });

  pi.registerTool({
    name: "memory_forget",
    label: "memory_forget",
    description: "Permanently delete a project memory entry by exact mem_<hex> ID or a unique keyword. Returns candidate matches if ambiguous.",
    promptSnippet: "Delete a project memory entry by ID or unique keyword.",
    parameters: Type.Object({
      target: Type.String({ minLength: 1, maxLength: 200, description: "Exact mem_<hex> ID or unique keyword matching one entry." }),
    }, { additionalProperties: false }),
    execute: async (_id, params, signal, _update, ctx) => boundary(async () => {
      const { target } = parseForgetArgs(params);
      const origin = await getOrigin(ctx.cwd, signal);
      const deleted = await origin.store.forget(target, origin.assertActive);
      if (!deleted.ok) {
        if (deleted.reason === "ambiguous") {
          const list = deleted.matches.map(m => `- ${m.id} (${m.topic}): ${m.fact}`).join("\n");
          return result(`Multiple memories match "${target}"; retry with an exact ID:\n${list}`, deleted, true);
        }
        return result(`Memory not found: ${target}`, deleted, true);
      }
      if (deleted.indexNeedsRepair) {
        return result(`Deleted ${deleted.removed.id}, but the index needs repair. Run /memory reconcile.`, deleted, true);
      }
      origin.assertActive();
      return result(`Forgotten ${deleted.removed.id} (${deleted.removed.topic}): ${deleted.removed.fact}`, deleted);
    }),
  });
}

export function closed(): never {
  return fail("closed", "Memory session is closed, uninitialized or has changed; no operation is allowed.");
}
