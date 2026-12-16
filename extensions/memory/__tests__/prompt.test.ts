import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatIndexLine } from "../layout.ts";
import { buildMemoryPrompt, buildTopicTreeOverview, selectMemoryBodyForPrompt } from "../prompt.ts";
import { fixture } from "./helpers.ts";

describe("memory prompt builder", () => {
  it("returns empty-state startup snapshot when no memories exist", t => {
    const { store } = fixture(t);
    const prompt = buildMemoryPrompt(store);
    assert.match(prompt, /# Project memory startup snapshot/);
    assert.match(prompt, /No memories yet\./);
  });

  it("includes L1 topic overview and L0 facts in startup snapshot", async t => {
    const { store } = fixture(t);
    await store.add({ fact: "Use pnpm workspace", topic: "build/pnpm", pinned: true });
    await store.add({ fact: "UI uses English", topic: "ui/queue" });

    const overview = buildTopicTreeOverview(store);
    assert.ok(overview);
    assert.match(overview, /build\/pnpm \(1\)/);
    assert.match(overview, /ui\/queue \(1\)/);

    const prompt = buildMemoryPrompt(store);
    assert.match(prompt, /Topics \(2\):/);
    assert.match(prompt, /Use pnpm workspace/);
    assert.match(prompt, /UI uses English/);
  });

  it("selects pinned entries first and newest regular entries when over budget", () => {
    const body = [
      formatIndexLine({ id: "mem_11111111", topic: "core", fact: "Pinned critical rule", pinned: true }),
      formatIndexLine({ id: "mem_22222222", topic: "core", fact: "Oldest regular entry " + "a".repeat(160) }),
      formatIndexLine({ id: "mem_33333333", topic: "core", fact: "Middle regular entry " + "b".repeat(160) }),
      formatIndexLine({ id: "mem_44444444", topic: "core", fact: "Newest regular entry" }),
    ].join("\n");

    const selected = selectMemoryBodyForPrompt(body, 360);
    assert.match(selected, /Pinned critical rule/);
    assert.match(selected, /Newest regular entry/);
    assert.match(selected, /older entries omitted/);
    assert.doesNotMatch(selected, /Oldest regular entry/);
  });
});
