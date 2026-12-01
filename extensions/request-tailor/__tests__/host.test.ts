import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { stream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { normalizeContext } from "@earendil-works/pi-ai";
import { CONFIG_FILENAME } from "../config.ts";

const sdkRoot = new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { loadExtensions } = await import(new URL("dist/core/extensions/loader.js", sdkRoot).href);

const entry = fileURLToPath(new URL("../../request-tailor.ts", import.meta.url));
const claudeRules = [{
  name: "claude-thinking-binding",
  when: { provider: "^mp-messages$", model: "^claude-" },
  operations: [
    { target: "body", mode: "set", path: "thinking.block_binding.prefix_mismatch_behavior", value: "drop_block", when: { path: "thinking.type", mode: "equals", value: "adaptive" } },
    { target: "body", mode: "append", path: "betas", value: "thinking-binding-controls-2026-08-01", when: { path: "thinking.type", mode: "equals", value: "adaptive" } },
    { target: "headers", mode: "append", path: "x-tailor-tags", value: "claude" },
  ],
}];

function fixture(t: { after: (fn: () => void) => void }, rules: unknown = claudeRules) {
  const dir = mkdtempSync(join(tmpdir(), "request-tailor-host-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  writeFileSync(join(dir, CONFIG_FILENAME), JSON.stringify(rules));
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const model = {
  id: "claude-opus-5-5-working", name: "Fixture", api: "anthropic-messages" as const, provider: "mp-messages",
  baseUrl: "https://offline.invalid", reasoning: true, input: ["text" as const], contextWindow: 200_000, maxTokens: 8192,
  compat: { forceAdaptiveThinking: true }, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const context = normalizeContext({ messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hello" }], timestamp: Date.now() }] });
const ctx = { model } as never;

test("actual host loader rewrites adaptive thinking and emits the final beta header", { timeout: 20_000 }, async t => {
  const cwd = fixture(t);
  const loaded = await loadExtensions([entry], cwd);
  assert.deepEqual(loaded.errors, []);
  const bodyHandlers = loaded.extensions[0]!.handlers.get("before_provider_request")!;
  const headerHandlers = loaded.extensions[0]!.handlers.get("before_provider_headers")!;
  assert.equal(bodyHandlers.length, 1);
  assert.equal(headerHandlers.length, 1);
  let wire: { beta: string | null; tags: string | null; body: { thinking?: unknown; betas?: unknown } } | undefined;
  const requestHeaders: Record<string, string> = { "X-Tailor-Tags": "existing" };
  for (const handler of headerHandlers) await handler({ type: "before_provider_headers", headers: requestHeaders }, ctx);
  const result = await stream(model, context, {
    apiKey: "offline", maxRetries: 0, thinkingEnabled: true, headers: requestHeaders,
    onPayload: async payload => {
      let next: unknown = payload;
      for (const handler of bodyHandlers) next = (await handler({ type: "before_provider_request", payload: next }, ctx)) ?? next;
      return next;
    },
    fetch: async (_url, init) => {
      const headers = new Headers(init?.headers);
      wire = { beta: headers.get("anthropic-beta"), tags: headers.get("x-tailor-tags"), body: JSON.parse(String(init?.body)) as { thinking?: unknown; betas?: unknown } };
      throw new Error("captured offline request");
    },
  }).result();
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage ?? "", /captured offline request/);
  assert.ok(wire);
  assert.equal(wire.beta, "thinking-binding-controls-2026-08-01", JSON.stringify(wire));
  assert.equal(wire.tags, "existing,claude");
  assert.deepEqual(wire.body.thinking, { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  assert.equal(Object.hasOwn(wire.body, "betas"), false);
});

test("actual host loader preserves non-matching requests and supports header append", { timeout: 20_000 }, async t => {
  const cwd = fixture(t);
  const loaded = await loadExtensions([entry], cwd);
  assert.deepEqual(loaded.errors, []);
  const [body] = loaded.extensions[0]!.handlers.get("before_provider_request")!;
  const [headers] = loaded.extensions[0]!.handlers.get("before_provider_headers")!;
  const payload = { model: "claude-opus-5-5-working", thinking: { type: "enabled" } };
  assert.equal(await body!({ type: "before_provider_request", payload }, ctx), undefined);
  assert.deepEqual(payload, { model: "claude-opus-5-5-working", thinking: { type: "enabled" } });
  const event = { type: "before_provider_headers" as const, headers: { "X-Tailor-Tags": "existing", Authorization: "secret" } };
  await headers!(event, ctx);
  assert.deepEqual(event.headers, { "x-tailor-tags": "existing,claude", authorization: "secret" });
});

test("empty config leaves body and headers untouched", async t => {
  const cwd = fixture(t, []);
  const loaded = await loadExtensions([entry], cwd);
  assert.deepEqual(loaded.errors, []);
  const [body] = loaded.extensions[0]!.handlers.get("before_provider_request")!;
  const [headers] = loaded.extensions[0]!.handlers.get("before_provider_headers")!;
  const payload = { model: "claude-opus-5-5-working", thinking: { type: "adaptive" } };
  assert.equal(await body!({ type: "before_provider_request", payload }, ctx), undefined);
  const event = { type: "before_provider_headers" as const, headers: { "X-Test": "one" } };
  await headers!(event, ctx);
  assert.deepEqual(event.headers, { "X-Test": "one" });
});

test("invalid config fails extension loading instead of registering partial rules", async t => {
  const cwd = fixture(t, [{ name: "bad", operations: [{ target: "body", mode: "set", path: "x", value: 1 }, { target: "body", mode: "unknown", path: "y" }] }]);
  const loaded = await loadExtensions([entry], cwd);
  assert.equal(loaded.errors.length, 1);
  assert.match(loaded.errors[0]!.error ?? String(loaded.errors[0]), /request-tailor\.json.*rules\[0\]\.operations\[1\]/);
});
