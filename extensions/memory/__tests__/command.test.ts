import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerMemoryCommand } from "../command.ts";
import { readEnabled } from "../config.ts";
import { MEMORY_FILENAME } from "../layout.ts";
import { fixture } from "./helpers.ts";
import { fakeLayout } from "./ui-helpers.ts";

function setupCommand(agentDir: string, store: ReturnType<typeof fixture>["store"], cwd: string) {
  let handler: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
  const pi = {
    registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
      if (name === "memory") handler = def.handler;
    },
  } as unknown as ExtensionAPI;
  const reg = registerMemoryCommand(pi, async () => ({ agentDir, store, assertActive: () => {} }), { loadLayout: async () => fakeLayout() });
  const notices: Array<{ message: string; type: string }> = [];
  const run = async (args: string, mode: "print" | "tui" = "print") => {
    const ctx = {
      cwd,
      mode,
      hasUI: true,
      ui: {
        notify(message: string, type = "info") { notices.push({ message, type }); },
      },
    } as unknown as ExtensionContext;
    await handler!(args, ctx);
  };
  return { reg, notices, run };
}

describe("/memory command", () => {
  it("supports tree, search, compact, reconcile, on/off, help, and non-TUI status", async t => {
    const { agentDir, project, store } = fixture(t);
    const { reg, notices, run } = setupCommand(agentDir, store, project.root);
    t.after(() => reg.close());

    await store.add({ fact: "Use pnpm workspace", topic: "build/pnpm" });
    await store.add({ fact: "Use pnpm workspace", topic: "build/pnpm" });

    await run("tree");
    assert.match(notices.at(-1)!.message, /build\/pnpm \(2 entries/);

    await run("search pnpm");
    assert.match(notices.at(-1)!.message, /Use pnpm workspace/);

    await run("compact build/pnpm");
    assert.match(notices.at(-1)!.message, /2→1 entries/);

    fs.unlinkSync(join(store.directory, MEMORY_FILENAME));
    await run("reconcile");
    assert.match(notices.at(-1)!.message, /recovered 1 entries/);

    await run("off");
    assert.equal(readEnabled(agentDir), false);
    await run("on");
    assert.equal(readEnabled(agentDir), true);

    await run("help");
    assert.match(notices.at(-1)!.message, /\/memory compact/);

    await run("", "print");
    assert.match(notices.at(-1)!.message, /1 topics · 1 entries/);
  });
});
