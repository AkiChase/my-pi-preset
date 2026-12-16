import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fitMemoryIndexToBudget,
  fitTopicDocToBudget,
  formatIndexLine,
  normalizeTopic,
  parseMemoryIndex,
  parseTopicFileMarkdown,
  renderTopicFileMarkdown,
  topicMatchesPrefix,
  topicToArchiveRelativeFile,
  topicToRelativeFile,
} from "../layout.ts";

describe("memory layout", () => {
  it("normalizes flat, multi-level, and prefixed topics safely", () => {
    assert.equal(normalizeTopic(undefined), "general");
    assert.equal(normalizeTopic("  "), "general");
    assert.equal(normalizeTopic("Build Tools"), "build-tools");
    assert.equal(normalizeTopic("build/pnpm"), "build/pnpm");
    assert.equal(normalizeTopic("topics/build/pnpm.md"), "build/pnpm");
    assert.equal(normalizeTopic("memory/topics/a/b/c/d"), "a/b/c/d");
    assert.equal(topicToRelativeFile("build/pnpm"), "memory/topics/build/pnpm.md");
    assert.equal(topicToArchiveRelativeFile("build/pnpm", "2026-12"), "memory/archive/topics/build/pnpm-2026-12.md");
  });

  it("rejects traversal, absolute paths, reserved names, and excessive depth", () => {
    for (const bad of ["../etc/passwd", "/abs/path", "a/./b", "archive/foo", "index", "a/index", "a/b/c/d/e", "foo\0bar"]) {
      assert.throws(() => normalizeTopic(bad), /Invalid|Reserved|exceeds/);
    }
  });

  it("matches topic prefixes accurately", () => {
    assert.equal(topicMatchesPrefix("build/pnpm", "build"), true);
    assert.equal(topicMatchesPrefix("build/pnpm", "build/pnpm"), true);
    assert.equal(topicMatchesPrefix("build-tools", "build"), false);
    assert.equal(topicMatchesPrefix("build/pnpm", "topics/build"), true);
  });

  it("round-trips structured topic Markdown and rolls oldest non-pinned entries to archive on cap", () => {
    const entries = [
      { id: "mem_11111111", date: "2026-10-01", pinned: true, fact: "Pinned architecture rule." },
      { id: "mem_22222222", date: "2026-10-02", pinned: false, fact: "Old fact 1.", detail: "A".repeat(300) },
      { id: "mem_33333333", date: "2026-10-03", pinned: false, fact: "Old fact 2.", detail: "B".repeat(300) },
      { id: "mem_44444444", date: "2026-10-04", pinned: false, fact: "Newest fact." },
    ];
    const fitted = fitTopicDocToBudget(
      { meta: { topic: "build/pnpm", updatedAt: "2026-10-04T00:00:00.000Z", archiveRefs: [] }, title: "build/pnpm", entries },
      { maxChars: 650, triggerChars: 500, archiveRelIfRolled: "memory/archive/topics/build/pnpm-2026-10.md" },
    );
    assert.ok(fitted.markdown.length <= 650);
    assert.ok(fitted.archived.length >= 1);
    assert.equal(fitted.compactPending, true);
    const parsed = parseTopicFileMarkdown(fitted.markdown, "build/pnpm");
    assert.ok(parsed.entries.some(e => e.id === "mem_11111111" && e.pinned), "pinned entry preserved");
    assert.ok(parsed.entries.some(e => e.id === "mem_44444444"), "newest entry preserved");
    assert.deepEqual(parsed.meta.archiveRefs, ["memory/archive/topics/build/pnpm-2026-10.md"]);
    assert.equal(renderTopicFileMarkdown(parsed), fitted.markdown);
  });

  it("fits MEMORY.md to budget while preserving pinned and newest lines", () => {
    const lines = [
      "# Memory",
      "",
      formatIndexLine({ id: "mem_11111111", topic: "core", fact: "Pinned fact", pinned: true, detailFile: "memory/topics/core.md" }),
      formatIndexLine({ id: "mem_22222222", topic: "core", fact: "Oldest regular fact " + "x".repeat(120), detailFile: "memory/topics/core.md" }),
      formatIndexLine({ id: "mem_33333333", topic: "core", fact: "Middle regular fact " + "y".repeat(120), detailFile: "memory/topics/core.md" }),
      formatIndexLine({ id: "mem_44444444", topic: "core", fact: "Newest regular fact", detailFile: "memory/topics/core.md" }),
    ].join("\n");
    const fitted = fitMemoryIndexToBudget(lines, 260);
    assert.ok(fitted.markdown.length <= 260);
    assert.ok(fitted.evictedCount >= 1);
    const parsed = parseMemoryIndex(fitted.markdown);
    assert.ok(parsed.some(e => e.id === "mem_11111111"));
    assert.ok(parsed.some(e => e.id === "mem_44444444"));
  });
});
