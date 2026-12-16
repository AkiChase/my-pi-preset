import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setEnabled } from "../config.ts";
import { MEMORY_FILENAME } from "../layout.ts";
import { fixture } from "./helpers.ts";

describe("MemoryStore", () => {
  it("adds, reads, updates, pins, and forgets entries across multi-level topics", async t => {
    const { store } = fixture(t);
    const added = await store.add({
      fact: "Use pnpm with autoInstallPeers=false",
      topic: "build/pnpm",
      detail: "Keeps host SDK peers out of local installs.",
      pinned: true,
    });
    assert.match(added.entry.id, /^mem_[a-f0-9]{8}$/);
    assert.equal(added.entry.topic, "build/pnpm");
    assert.equal(added.entry.pinned, true);
    assert.equal(added.indexNeedsRepair, false);

    const tree = store.tree();
    assert.equal(tree.length, 1);
    assert.equal(tree[0]!.topic, "build/pnpm");
    assert.equal(tree[0]!.entryCount, 1);

    const detail = store.get("build/pnpm");
    assert.ok(detail);
    assert.equal(detail.entries.length, 1);
    assert.equal(detail.entries[0]!.detail, "Keeps host SDK peers out of local installs.");

    const updated = await store.update(added.entry.id, {
      fact: "Use pnpm with autoInstallPeers=false and verifyDepsBeforeRun=false",
      pinned: false,
    });
    assert.equal(updated.ok, true);
    if (updated.ok) {
      assert.equal(updated.entry.pinned, undefined);
      assert.match(updated.entry.fact, /verifyDepsBeforeRun=false/);
    }

    const hits = store.search("verifyDepsBeforeRun");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.entryId, added.entry.id);

    const removed = await store.forget(added.entry.id);
    assert.equal(removed.ok, true);
    assert.equal(store.get("build/pnpm")?.entries.length, 0);
    assert.equal(store.search("verifyDepsBeforeRun").length, 0);
  });

  it("refuses ambiguous keyword forget and succeeds with exact ID", async t => {
    const { store } = fixture(t);
    const a = await store.add({ fact: "Deploy script uses pnpm", topic: "build" });
    await store.add({ fact: "Test script uses pnpm", topic: "build" });

    const ambiguous = await store.forget("pnpm");
    assert.equal(ambiguous.ok, false);
    if (!ambiguous.ok && ambiguous.reason === "ambiguous") {
      assert.equal(ambiguous.matches.length, 2);
    }

    const ok = await store.forget(a.entry.id);
    assert.equal(ok.ok, true);
  });

  it("rolls oldest non-pinned entries to archive on cap and searches archive on demand", async t => {
    const { store } = fixture(t);
    await store.add({ fact: "Pinned core rule", topic: "arch", pinned: true, maxFileChars: 700, compactTriggerChars: 500, nowIso: "2026-12-01T00:00:00.000Z" });
    await store.add({ fact: "Legacy alpha detail", topic: "arch", detail: "X".repeat(350), maxFileChars: 700, compactTriggerChars: 500, nowIso: "2026-12-02T00:00:00.000Z" });
    const third = await store.add({ fact: "Latest gamma rule", topic: "arch", detail: "Y".repeat(250), maxFileChars: 700, compactTriggerChars: 500, nowIso: "2026-12-03T00:00:00.000Z" });
    assert.ok(third.archivedCount >= 1);

    assert.equal(store.search("Legacy alpha", { includeArchive: false }).length, 0);
    const archivedHits = store.search("Legacy alpha", { includeArchive: true });
    assert.equal(archivedHits.length, 1);
    assert.equal(archivedHits[0]!.kind, "archive");

    const treeWithArchive = store.tree({ includeArchive: true });
    assert.ok(treeWithArchive.some(n => n.kind === "archive"));
  });

  it("deduplicates identical facts on compact and recovers missing index entries on reconcile", async t => {
    const { store } = fixture(t);
    await store.add({ fact: "Use node:test for unit tests", topic: "testing" });
    await store.add({ fact: "Use node:test for unit tests", topic: "testing", pinned: true });
    assert.equal(store.get("testing")?.entries.length, 2);

    const compacted = await store.compact("testing");
    assert.equal(compacted.length, 1);
    assert.equal(compacted[0]!.beforeEntries, 2);
    assert.equal(compacted[0]!.afterEntries, 1);
    assert.equal(store.get("testing")?.entries[0]!.pinned, true);

    // Simulate deleted/corrupted MEMORY.md and reconcile from L2 topic file.
    fs.unlinkSync(join(store.directory, MEMORY_FILENAME));
    assert.equal(store.readIndex(), "");
    const rec = await store.reconcile();
    assert.equal(rec.recoveredCount, 1);
    assert.equal(rec.totalTopics, 1);
    assert.match(store.readIndex(), /Use node:test for unit tests/);
  });

  it("rejects mutations when disabled while keeping read/tree/search available", async t => {
    const { agentDir, store } = fixture(t);
    await store.add({ fact: "Readable when disabled", topic: "general" });
    await setEnabled(agentDir, false);

    assert.equal(store.tree().length, 1);
    assert.equal(store.search("Readable").length, 1);
    await assert.rejects(() => store.add({ fact: "Blocked write" }), /disabled/i);
    await assert.rejects(() => store.reconcile(), /disabled/i);
  });
});
