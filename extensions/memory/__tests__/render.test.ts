import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { MEMORY_STARTUP } from "../prompt.ts";
import { renderMemoryStartupCard, type MemoryStartupMessage } from "../render.ts";

const theme = {
  fg: (_tone: string, text: string) => text,
  bg: (_tone: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;

function makeMessage(content: string, outcome: "provided" | "unavailable" = "provided"): MemoryStartupMessage {
  return {
    role: "custom",
    customType: MEMORY_STARTUP,
    content,
    display: true,
    details: { startup: { owner: "project-memory", origin: "origin", parts: ["index"], outcome } },
    timestamp: Date.now(),
  };
}

describe("project memory startup card renderer", () => {
  it("renders a single-line collapsed summary with fact and topic counts and expands to full text", () => {
    const content = [
      "# Project memory startup snapshot",
      "Topics (2): docs (2); agents (1)",
      "- [mem_a1b2c3d4] (docs) First fact",
      "- [mem_e5f60708] (agents) Second \x1b[31mfact\x1b[0m",
    ].join("\n");
    const msg = makeMessage(content);

    const collapsed = renderMemoryStartupCard(msg, { expanded: false, outputPad: 1 }, theme);
    const collapsedNonEmpty = collapsed.render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
    assert.equal(collapsedNonEmpty.length, 1);
    assert.match(collapsedNonEmpty[0]!, /memory\s+startup snapshot\s+loaded · 2 facts · 2 topics/);

    const expanded = renderMemoryStartupCard(msg, { expanded: true, outputPad: 1 }, theme);
    const expandedLines = expanded.render(100);
    for (const line of expandedLines) assert.ok(visibleWidth(line) <= 100);
    const expandedText = expandedLines.map(stripTerminalSequences).join("\n");
    assert.match(expandedText, /# Project memory startup snapshot/);
    assert.match(expandedText, /Second fact/);
    assert.doesNotMatch(expandedLines.join("\n"), /\x1b\[31m/);
  });

  it("renders unavailable outcome and empty snapshots cleanly", () => {
    const unavailable = renderMemoryStartupCard(makeMessage("Memory unavailable", "unavailable"), { expanded: false, outputPad: 1 }, theme);
    const unavailableLines = unavailable.render(80).map(stripTerminalSequences).filter(line => line.trim().length > 0);
    assert.equal(unavailableLines.length, 1);
    assert.match(unavailableLines[0]!, /memory\s+startup snapshot\s+unavailable/);

    const empty = renderMemoryStartupCard(makeMessage("# Project memory\nTopics (0): none"), { expanded: false, outputPad: 1 }, theme);
    const emptyLines = empty.render(80).map(stripTerminalSequences).filter(line => line.trim().length > 0);
    assert.equal(emptyLines.length, 1);
    assert.match(emptyLines[0]!, /loaded · empty/);
  });
});
