import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext, MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import "./source-loader.mjs";
import { TaskCoordinator } from "../../task-ui/coordinator.ts";
import { TaskLifecycle } from "../../task-ui/lifecycle.ts";
import type { NotificationDetails } from "../src/types.ts";
const { default: agentTasks } = await import("../src/index.ts");

const theme = {
  fg(tone: string, value: string) {
    const code = tone === "success" ? 32 : tone === "warning" ? 33 : tone === "error" ? 31 : tone === "muted" ? 2 : 36;
    return `\x1b[${code}m${value}\x1b[39m`;
  },
  bg(_tone: string, value: string) { return `\x1b[48;2;1;2;3m${value}\x1b[49m`; },
  bold(value: string) { return `\x1b[1m${value}\x1b[22m`; },
} as unknown as Theme;
const taggedTheme = {
  fg(tone: string, value: string) { return `<${tone}>${value}</${tone}>`; },
  bg(_tone: string, value: string) { return `<bg>${value}</bg>`; },
  bold(value: string) { return `<bold>${value}</bold>`; },
} as unknown as Theme;

function plain(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, "").replace(/<\/?(?:accent|muted|success|warning|error|bg|bold)>/g, "");
}
function rows(component: Component, width: number): string[] {
  return component.render(width).map(row => plain(row).trim()).filter(Boolean);
}
function text(component: Component, width = 90): string { return rows(component, width).join("\n"); }

function details(overrides: Partial<NotificationDetails> = {}): NotificationDetails {
  return {
    id: "agent_a", description: "Inspect parser", type: "Explore", status: "completed",
    toolUses: 27, turnCount: 26, maxTurns: 50, totalTokens: 442_800, totalCost: 0.42,
    durationMs: 404_800, outputFile: "/tmp/agent.output", resultPreview: "one\ntwo\nthree\nfour\nfive",
    ...overrides,
  };
}

async function factory(showCost = false) {
  const root = mkdtempSync(join(tmpdir(), "agent-notification-card-"));
  const cwd = join(root, "cwd"), config = join(root, "agent"), sessionFile = join(root, "root.jsonl");
  mkdirSync(cwd); mkdirSync(config); writeFileSync(sessionFile, "");
  writeFileSync(join(config, "agent-tasks.json"), JSON.stringify({ outputTranscript: false, showCost }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = config;
  const renderers = new Map<string, MessageRenderer<NotificationDetails>>();
  const handlers = new Map<string, ((...args: unknown[]) => unknown)[]>();
  const pi = {
    registerTool() {}, registerFlag() {}, registerEntryRenderer() {},
    registerMessageRenderer(type: string, value: MessageRenderer<NotificationDetails>) { renderers.set(type, value); },
    registerCommand() {},
    on(name: string, handler: (...args: unknown[]) => unknown) { const list = handlers.get(name) ?? []; list.push(handler); handlers.set(name, list); },
    events: { emit() {}, on() { return () => {}; } }, sendMessage() {}, appendEntry() {},
    getFlag: () => undefined, getAllTools: () => [], getActiveTools: () => [],
  } as unknown as ExtensionAPI;
  const coordinator = new TaskCoordinator(), lifecycle = new TaskLifecycle(coordinator);
  agentTasks(pi, { coordinator, lifecycle });
  const ctx = { cwd, hasUI: false, mode: "print", ui: { setWidget() {}, setStatus() {}, notify() {} },
    sessionManager: { getSessionId: () => "notification-test", getBranch: () => [], getSessionFile: () => sessionFile }, modelRegistry: {} } as unknown as ExtensionContext;
  for (const handler of handlers.get("session_start") ?? []) await handler(undefined, ctx);
  const renderer = renderers.get("subagent-notification")!;
  assert.ok(renderer);
  const render = (value: NotificationDetails, expanded = false, outputPad = 0, width = 90) => {
    const component = renderer({ role: "custom", customType: "subagent-notification", content: "notification", display: true, details: value, timestamp: 0 }, { expanded, outputPad, keyText: () => "", keyHint: () => "" }, theme);
    assert.ok(component);
    return { component, output: text(component, width) };
  };
  return {
    render, renderer,
    async close() {
      for (const handler of handlers.get("session_shutdown") ?? []) await handler(undefined, ctx);
      coordinator.dispose();
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void it("renders the actual registered completed card with stats and a three-row preview", async () => {
  const f = await factory();
  try {
    const { component, output } = f.render(details());
    assert.match(output, /^subagent\s+Inspect parser\s+completed · 6m45s/m);
    assert.match(output, /Explore · 26\/50 turns · 27 tool uses · 442.8k tokens/);
    assert.equal(output.split("\n").length, 7, "heading, stats, three previews, hint, transcript");
    assert.match(output, /2 more lines, (?:\S+ )?to expand/);
    assert.match(output, /transcript: \/tmp\/agent\.output/);
    assert.doesNotMatch(output, /⎿|✓|✗|\$|tool use\b/);
    assert.match(component.render(90)[0]!, /\x1b\[48;2;1;2;3m/);
    const compact = f.render(details(), false, 2);
    assert.match(plain(compact.component.render(90)[1]!), /^  subagent/, "outputPad indents card content inside the background");
    const expanded = f.render(details(), true);
    assert.match(expanded.output, /one\ntwo\nthree\nfour\nfive/);
    assert.doesNotMatch(expanded.output, /more lines/);
  } finally { await f.close(); }
});

void it("tags completed, steered, error, stopped, aborted and unknown status tones", async () => {
  const f = await factory();
  try {
    for (const [status, tone, label] of [
      ["completed", "success", "completed"], ["steered", "warning", "completed (steered)"],
      ["error", "error", "error"], ["stopped", "error", "stopped"], ["aborted", "error", "aborted"], ["mystery", "muted", "mystery"],
    ]) {
      const rendered = f.renderer({ role: "custom", customType: "subagent-notification", content: "notification", display: true, details: details({ status }), timestamp: 0 }, { expanded: false, outputPad: 0, keyText: () => "", keyHint: () => "" }, taggedTheme)!.render(1000);
      assert.ok(rendered[1]!.includes(`<${tone}>${label}</${tone}>`), `${status} marker uses ${tone}`);
      const previewTone = tone === "error" ? "error" : "muted";
      assert.ok(rendered.some(row => row.includes(`<${previewTone}>one</${previewTone}>`)), `${status} preview uses ${previewTone}`);
    }
  } finally { await f.close(); }
});

void it("omits absent and zero stats, and gates cost on the live setting", async () => {
  const f = await factory();
  try {
    const minimal = f.render(details({ type: undefined, turnCount: 0, toolUses: 0, totalTokens: 0, totalCost: 0, durationMs: 0, outputFile: undefined, resultPreview: "result" })).output;
    assert.equal(minimal.split("\n").length, 2, "heading and result only");
    assert.doesNotMatch(minimal, /Explore|turns|tool uses|tokens|\$|transcript|· \d/);
    assert.doesNotMatch(f.render(details()).output, /\$/);
  } finally { await f.close(); }
  const costly = await factory(true);
  try {
    assert.match(costly.render(details()).output, /442\.8k tokens · ~\$0\.42/);
  } finally { await costly.close(); }
});

void it("stacks group cards and derives the optional cost summary", async () => {
  const f = await factory();
  try {
    const group = details({ others: [details({ id: "agent_b", description: "Second", totalTokens: 200, totalCost: 0.08 })] });
    const collapsed = f.render(group).output;
    assert.equal((collapsed.match(/subagent\s+/g) ?? []).length, 2);
    assert.match(collapsed, /Inspect parser[\s\S]*Second/);
    assert.doesNotMatch(collapsed, /2 agents|\$/);
  } finally { await f.close(); }
  const costly = await factory(true);
  try {
    const group = details({ others: [details({ id: "agent_b", description: "Second", totalTokens: 200, totalCost: 0.08 })] });
    const output = costly.render(group).output;
    assert.match(output, /^2 agents · 443\.0k tokens · ~\$0\.50/m);
    assert.match(plain(costly.render(group, false, 2).component.render(90)[0]!), /^  2 agents/, "summary row follows outputPad");
    assert.ok(output.indexOf("2 agents") < output.indexOf("Inspect parser"));
    assert.equal((output.match(/~\$0\.42/g) ?? []).length, 1);
    assert.equal((output.match(/~\$0\.08/g) ?? []).length, 1);
  } finally { await costly.close(); }
});

void it("strips terminal controls from external text and respects narrow physical widths", async () => {
  const f = await factory();
  try {
    const input = details({ description: "bad\x1b[31m name\x1b]0;title\x07", type: "Ex\x00plore", outputFile: "/tmp/\x1b[2Kbad", resultPreview: "\x1b[31mred\x1b[0m\n界界界界\nlast" });
    for (const width of [1, 2, 8, 20, 40, 90]) {
      for (const expanded of [false, true]) {
        const component = f.render(input, expanded, 0, width).component;
        const rendered = component.render(width);
        assert.ok(rendered.every(row => visibleWidth(plain(row)) <= width), `width ${width}, expanded ${expanded}`);
        assert.doesNotMatch(rendered.map(plain).join("\n"), /\x1b|\x00/);
      }
    }
    const output = f.render(input).output;
    assert.match(output, /bad name/);
    assert.match(output, /Explore/);
    assert.match(output, /transcript: \/tmp\/bad/);
  } finally { await f.close(); }
});
