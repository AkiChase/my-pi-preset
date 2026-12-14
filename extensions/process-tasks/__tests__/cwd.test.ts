import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BackgroundRegistry } from "../state.ts";
import { DEFAULTS } from "../config.ts";
import { createProcessLifecycleParticipant } from "../lifecycle.ts";
import { registerBashTool } from "../tools/bash.ts";
import { bashInput } from "./bash-input.ts";

it("bash execution uses the current tool ctx.cwd, not the definition's initial cwd", async t => {
  const root = mkdtempSync(join(tmpdir(), "process-cwd-test-"));
  const initial = join(root, "initial"), current = join(root, "current");
  mkdirSync(initial); mkdirSync(current);
  const reg = new BackgroundRegistry({ ...DEFAULTS, logDir: join(root, "logs") });
  reg.nonInteractive = true;
  let tool!: Parameters<ExtensionAPI["registerTool"]>[0];
  const pi = { registerTool(definition: typeof tool) { tool = definition; }, sendMessage() {} } as unknown as ExtensionAPI;
  registerBashTool(pi, reg, createBashToolDefinition(initial));
  const ctx = { cwd: current, ui: { notify() {}, setWidget() {}, setStatus() {}, theme: { fg: (_color: string, text: string) => text } } };
  t.after(async () => {
    const lifecycle = createProcessLifecycleParticipant(reg, () => {});
    lifecycle.freeze(); lifecycle.stop(); await lifecycle.drain(); lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  const result = await tool.execute("cwd", bashInput({ command: "pwd" }), undefined, undefined, ctx as never);
  assert.equal(result.isError, undefined);
  assert.match(JSON.stringify(result.structuredContent), new RegExp(current.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(JSON.stringify(result.structuredContent), new RegExp(initial.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
