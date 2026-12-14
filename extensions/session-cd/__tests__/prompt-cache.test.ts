import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import type { BuildSystemPromptOptions, ExtensionCommandContext, NormalizedBuildSystemPromptOptions, Skill } from "@earendil-works/pi-coding-agent";
import { registerPromptCachePreservation, SESSION_CD_BASELINE, SESSION_CD_CHANGED } from "../prompt-cache.ts";
import { harness } from "./helpers.ts";

// Test-only introspection of the installed assembler, matching the provider-input test contract.
const { normalizeBuildSystemPromptOptions, buildSystemPromptSections, diffSystemPromptSections } = await import(
  new URL("./core/system-prompt.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href,
) as {
  normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions;
  buildSystemPromptSections(input: BuildSystemPromptOptions): Record<string, string>;
  diffSystemPromptSections(previous: Record<string, string | null>, current: Record<string, string>): Record<string, string | null> | undefined;
};

function skill(cwd: string): Skill {
  return { name: "fixture", description: "fixture", filePath: join(cwd, ".pi", "skills", "fixture", "SKILL.md"), baseDir: join(cwd, ".pi", "skills", "fixture"),
    sourceInfo: { path: join(cwd, ".pi", "skills", "fixture", "SKILL.md"), source: "fixture", scope: "project", origin: "top-level" }, disableModelInvocation: false };
}

function options(cwd: string, content = "SAME_AGENTS_CONTENT"): NormalizedBuildSystemPromptOptions {
  return normalizeBuildSystemPromptOptions({ cwd, customPrompt: "FIXED_POLICY", contextFiles: [{ path: join(cwd, "AGENTS.md"), content }], skills: [skill(cwd)] });
}

function event(opts: NormalizedBuildSystemPromptOptions) {
  return { type: "before_agent_start", messageType: "user", prompt: "test", systemPrompt: "", systemPromptOptions: opts };
}

it("pins cwd, contextFiles, and skills to the persisted baseline with zero system diff", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi);
  const initial = options(h.oldCwd);
  assert.equal(await h.emit("before_agent_start", event(initial), h.ctx), undefined);
  const baseline = h.manager.getBranch().find(entry => entry.type === "custom" && entry.customType === SESSION_CD_BASELINE);
  assert.ok(baseline && baseline.type === "custom");
  assert.equal((baseline.data as { cwd: string }).cwd, h.oldCwd);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });
  const previous = h.manager.getBranch().find(entry => entry.type === "message" && entry.message.role === "system");
  assert.ok(previous && previous.type === "message" && previous.message.role === "system");

  const next = options(h.newCwd);
  const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext) as { message: { customType: string; content: string; display: boolean; details: unknown } };
  assert.equal(next.cwd, h.oldCwd);
  assert.deepEqual(next.contextFiles, initial.contextFiles);
  assert.deepEqual(next.skills, initial.skills);
  assert.equal(diffSystemPromptSections(previous.message.sections ?? {}, buildSystemPromptSections(next)), undefined);
  assert.equal(result.message.customType, SESSION_CD_CHANGED);
  assert.equal(result.message.display, false);
  assert.match(result.message.content, /<cwd-changed>[\s\S]*<\/cwd-changed>/);
  assert.doesNotMatch(result.message.content, /Changed AGENTS.md content|SAME_AGENTS_CONTENT/);
  assert.deepEqual(result.message.details, { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd });

  h.manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details);
  const repeated = options(h.newCwd);
  assert.equal(await h.emit("before_agent_start", event(repeated), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext), undefined);
  assert.equal(repeated.cwd, h.oldCwd);
});

it("includes actually changed AGENTS.md content only in the trailing message", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi);
  const initial = options(h.oldCwd, "OLD_BODY");
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });
  const system = h.manager.getBranch().find(entry => entry.type === "message" && entry.message.role === "system");
  assert.ok(system && system.type === "message" && system.message.role === "system");
  const next = options(h.newCwd, "NEW_AGENTS_BODY");
  const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext) as { message: { content: string } };
  assert.match(result.message.content, /Changed AGENTS\.md content/);
  assert.match(result.message.content, /NEW_AGENTS_BODY/);
  assert.doesNotMatch(result.message.content, /OLD_BODY/);
  assert.equal(diffSystemPromptSections(system.message.sections ?? {}, buildSystemPromptSections(next)), undefined);
});

it("tracks successive transitions on the current branch and pins every one to the original baseline", async t => {
  const h = harness(t, { persisted: false });
  const thirdCwd = join(h.root, "third");
  mkdirSync(thirdCwd);
  registerPromptCachePreservation(h.pi);
  const initial = options(h.oldCwd);
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });
  for (const cwd of [h.newCwd, thirdCwd]) {
    const next = options(cwd);
    const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd } as ExtensionCommandContext) as { message: { customType: string; content: string; display: boolean; details: unknown } };
    assert.equal(next.cwd, h.oldCwd);
    h.manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details);
  }
  const transitions = h.manager.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === SESSION_CD_CHANGED);
  assert.deepEqual(transitions.map(entry => entry.type === "custom_message" ? entry.details : undefined), [
    { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd },
    { version: 1, fromCwd: h.newCwd, toCwd: thirdCwd },
  ]);
});

it("emits cwd-changed when returning to the baseline directory and revisiting a worktree", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi);
  const initial = options(h.oldCwd);
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });

  for (const cwd of [h.newCwd, h.oldCwd, h.newCwd]) {
    const next = options(cwd);
    const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd } as ExtensionCommandContext) as { message: { customType: string; content: string; display: boolean; details: unknown } };
    assert.ok(result?.message, `expected cwd-changed for ${cwd}`);
    assert.equal(next.cwd, h.oldCwd);
    h.manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details);
  }
  const transitions = h.manager.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === SESSION_CD_CHANGED);
  assert.deepEqual(transitions.map(entry => entry.type === "custom_message" ? entry.details : undefined), [
    { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd },
    { version: 1, fromCwd: h.newCwd, toCwd: h.oldCwd },
    { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd },
  ]);
});
