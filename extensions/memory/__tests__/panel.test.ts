import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { MemoryPanel, type PanelAction, type PanelSnapshot } from "../panel.ts";
import { fakeLayout, fakeTui, testTheme } from "./ui-helpers.ts";

function sampleSnapshot(): PanelSnapshot {
  return {
    project: "fixture",
    enabled: true,
    includeArchive: false,
    nodes: [
      {
        path: "memory/topics/build/pnpm.md",
        kind: "topic",
        topic: "build/pnpm",
        title: "build/pnpm",
        entryCount: 2,
        charCount: 420,
        maxChars: 10_000,
        updatedAt: "2026-12-16T00:00:00.000Z",
        preview: "Use pnpm workspace without packageManager pin",
      },
      {
        path: "memory/topics/ui/panel.md",
        kind: "topic",
        topic: "ui/panel",
        title: "ui/panel",
        entryCount: 1,
        charCount: 9_000,
        maxChars: 10_000,
        compactPending: true,
        updatedAt: "2026-12-16T01:00:00.000Z",
        preview: "Always use native ScrollView",
      },
    ],
  };
}

describe("MemoryPanel", () => {
  it("renders topic tree, filters, toggles archive, opens detail, and respects width bounds", () => {
    const actions: PanelAction[] = [];
    const layout = fakeLayout();
    const tui = fakeTui(16, 80);
    const panel = new MemoryPanel({
      snapshot: sampleSnapshot(),
      theme: testTheme(),
      tui: tui as never,
      layout,
      onAction: a => actions.push(a),
    });

    const lines = panel.render(80);
    assert.equal(lines.length, 16);
    for (const line of lines) assert.ok(visibleWidth(line) <= 80);
    const plain = stripTerminalSequences(lines.join("\n"));
    assert.match(plain, /build\/pnpm/);
    assert.match(plain, /ui\/panel/);

    // Filter with `/`
    panel.handleInput("/");
    panel.handleInput("p");
    panel.handleInput("n");
    panel.handleInput("p");
    panel.handleInput("m");
    panel.handleInput("\r");
    assert.equal(panel.getState().query, "pnpm");
    assert.equal(panel.getState().selectedTopic, "build/pnpm");

    // Clear filter with `c`
    panel.handleInput("c");
    assert.equal(panel.getState().query, "");

    // Toggle archive with `a`
    panel.handleInput("a");
    assert.deepEqual(actions.at(-1), { kind: "refresh", includeArchive: true });
    panel.update({ ...sampleSnapshot(), includeArchive: true });

    // Open detail with Enter
    panel.handleInput("\r");
    assert.deepEqual(actions.at(-1), { kind: "detail", topic: "build/pnpm" });
    panel.showDetail({
      topic: "build/pnpm",
      detail: {
        path: "memory/topics/build/pnpm.md",
        kind: "topic",
        topic: "build/pnpm",
        title: "build/pnpm",
        charCount: 420,
        maxChars: 10_000,
        content: "# build/pnpm\n\n## mem_11111111 (2026-12-16) [pinned]\nUse pnpm workspace",
        entries: [{ id: "mem_11111111", date: "2026-12-16", pinned: true, fact: "Use pnpm workspace" }],
        archiveFiles: [],
      },
    });
    assert.equal(panel.getState().page, "detail");
    const detailPlain = stripTerminalSequences(panel.render(80).join("\n"));
    assert.match(detailPlain, /Use pnpm workspace/);

    // Back with Escape, close with Escape
    panel.handleInput("\x1b");
    assert.equal(panel.getState().page, "list");
    panel.handleInput("\x1b");
    assert.deepEqual(actions.at(-1), { kind: "close" });
  });

  it("handles narrow widths and missing detail gracefully", () => {
    const layout = fakeLayout();
    const tui = fakeTui(6, 22);
    const panel = new MemoryPanel({
      snapshot: sampleSnapshot(),
      theme: testTheme(),
      tui: tui as never,
      layout,
      onAction: () => {},
    });
    for (const line of panel.render(22)) assert.ok(visibleWidth(line) <= 22);
    panel.showDetail({ topic: "gone", missing: true, error: "not found" });
    assert.equal(panel.getState().page, "list");
    assert.match(stripTerminalSequences(panel.render(40).join("\n")), /no longer exists/);
  });
});
