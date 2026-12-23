import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import type { BuildSystemPromptOptions, ExtensionCommandContext, NormalizedBuildSystemPromptOptions, Skill } from "@earendil-works/pi-coding-agent";
import { registerPromptCachePreservation, renderSessionCdChangedCard, SESSION_CD_BASELINE, SESSION_CD_CHANGED, type SessionCdChangedMessage } from "../prompt-cache.ts";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { harness } from "./helpers.ts";

// Test-only introspection of the installed assembler, matching the provider-input test contract.
const { normalizeBuildSystemPromptOptions, buildSystemPromptSections, diffSystemPromptSections } = await import(
  new URL("./core/system-prompt.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href,
) as {
  normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions;
  buildSystemPromptSections(input: BuildSystemPromptOptions): Record<string, string>;
  diffSystemPromptSections(previous: Record<string, string | null>, current: Record<string, string>): Record<string, string | null> | undefined;
};

function skill(cwd: string, name = "fixture", description = "fixture"): Skill {
  return { name, description, filePath: join(cwd, ".pi", "skills", name, "SKILL.md"), baseDir: join(cwd, ".pi", "skills", name),
    sourceInfo: { path: join(cwd, ".pi", "skills", name, "SKILL.md"), source: name, scope: "project", origin: "top-level" }, disableModelInvocation: false };
}

function options(cwd: string, content = "SAME_AGENTS_CONTENT", skills: Skill[] = [skill(cwd)]): NormalizedBuildSystemPromptOptions {
  return normalizeBuildSystemPromptOptions({ cwd, customPrompt: "FIXED_POLICY", contextFiles: [{ path: join(cwd, "AGENTS.md"), content }], skills });
}

function event(opts: NormalizedBuildSystemPromptOptions) {
  return { type: "before_agent_start", messageType: "user", prompt: "test", systemPrompt: "", systemPromptOptions: opts };
}

it("pins cwd, contextFiles, and skills to the persisted baseline with zero system diff", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi, { resolveRepository: () => h.root });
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
  assert.equal(result.message.display, true);
  assert.match(result.message.content, /<cwd-changed>[\s\S]*<\/cwd-changed>/);
  assert.doesNotMatch(result.message.content, /Changed AGENTS.md content|SAME_AGENTS_CONTENT/);
  assert.deepEqual(result.message.details, { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd });

  h.manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details);
  const repeated = options(h.newCwd);
  assert.equal(await h.emit("before_agent_start", event(repeated), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext), undefined);
  assert.equal(repeated.cwd, h.oldCwd);
});

it("includes actually changed context files and skills only in the trailing message for small same-repo diffs", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi, { resolveRepository: () => h.root });
  const initial = options(h.oldCwd, "OLD_BODY");
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });
  const system = h.manager.getBranch().find(entry => entry.type === "message" && entry.message.role === "system");
  assert.ok(system && system.type === "message" && system.message.role === "system");
  const next = options(h.newCwd, "NEW_AGENTS_BODY", [skill(h.newCwd), skill(h.newCwd, "extra-skill", "Extra helper")]);
  const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext) as { message: { content: string } };
  assert.match(result.message.content, /Changed context files:/);
  assert.match(result.message.content, /NEW_AGENTS_BODY/);
  assert.doesNotMatch(result.message.content, /OLD_BODY/);
  assert.match(result.message.content, /Changed skills:/);
  assert.match(result.message.content, /extra-skill: Extra helper/);
  assert.equal(diffSystemPromptSections(system.message.sections ?? {}, buildSystemPromptSections(next)), undefined);
});

it("tracks successive transitions on the current branch and pins every one to the original baseline", async t => {
  const h = harness(t, { persisted: false });
  const thirdCwd = join(h.root, "third");
  mkdirSync(thirdCwd);
  registerPromptCachePreservation(h.pi, { resolveRepository: () => h.root });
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
  registerPromptCachePreservation(h.pi, { resolveRepository: () => h.root });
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

it("reloads system prompt and refreshes baseline on cross-project switches", async t => {
  const h = harness(t, { persisted: false });
  const newRepoWorktree = join(h.root, "new-wt");
  mkdirSync(newRepoWorktree);
  registerPromptCachePreservation(h.pi, {
    resolveRepository: cwd => (cwd === h.oldCwd ? "/repo-a/.git" : "/repo-b/.git"),
  });
  const initial = options(h.oldCwd, "REPO_A_AGENTS", [skill(h.oldCwd, "skill-a", "A")]);
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });

  const next = options(h.newCwd, "REPO_B_AGENTS", [skill(h.newCwd, "skill-b", "B")]);
  const result = await h.emit("before_agent_start", event(next), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext) as { message: { content: string } };
  assert.equal(next.cwd, h.newCwd);
  assert.equal(next.contextFiles[0]?.content, "REPO_B_AGENTS");
  assert.deepEqual(next.skills.map(item => item.name), ["skill-b"]);
  assert.match(result.message.content, /System prompt context and skills were reloaded/);
  assert.doesNotMatch(result.message.content, /REPO_B_AGENTS/);

  h.manager.appendCustomMessageEntry(SESSION_CD_CHANGED, result.message.content, false, { version: 1, fromCwd: h.oldCwd, toCwd: h.newCwd });
  const sameNewRepo = options(newRepoWorktree, "REPO_B_AGENTS", [skill(newRepoWorktree, "skill-b", "B")]);
  await h.emit("before_agent_start", event(sameNewRepo), { ...h.ctx, cwd: newRepoWorktree } as ExtensionCommandContext);
  assert.equal(sameNewRepo.cwd, h.newCwd);
});

it("reloads system prompt when context files or skills are removed or diffs exceed threshold", async t => {
  const h = harness(t, { persisted: false });
  registerPromptCachePreservation(h.pi, { resolveRepository: () => h.root });
  const initial = options(h.oldCwd, "BASE_AGENTS", [skill(h.oldCwd, "keep", "Keep"), skill(h.oldCwd, "drop", "Drop")]);
  await h.emit("before_agent_start", event(initial), h.ctx);
  h.manager.appendMessage({ role: "system", content: "", sections: buildSystemPromptSections(initial), timestamp: Date.now() });

  const removedSkill = options(h.newCwd, "BASE_AGENTS", [skill(h.newCwd, "keep", "Keep")]);
  const removedResult = await h.emit("before_agent_start", event(removedSkill), { ...h.ctx, cwd: h.newCwd } as ExtensionCommandContext) as { message: { content: string } };
  assert.equal(removedSkill.cwd, h.newCwd);
  assert.match(removedResult.message.content, /reloaded/);

  const huge = options(h.oldCwd, "X".repeat(20 * 1024), [skill(h.oldCwd, "keep", "Keep")]);
  const hugeResult = await h.emit("before_agent_start", event(huge), { ...h.ctx, cwd: h.oldCwd } as ExtensionCommandContext) as { message: { content: string } };
  assert.equal(huge.cwd, h.oldCwd);
  assert.match(hugeResult.message.content, /reloaded/);
});

it("renders session-cd changed messages as a 1-line collapsed card and expands to full notice", () => {
  const theme = { fg: (_tone: string, text: string) => text, bg: (_tone: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
  const preserved: SessionCdChangedMessage = {
    role: "custom",
    customType: SESSION_CD_CHANGED,
    content: "<cwd-changed>\nWorking directory changed from /a/repo to /a/worktree.\n</cwd-changed>",
    display: true,
    details: { version: 1, fromCwd: "/a/repo", toCwd: "/a/worktree" },
    timestamp: Date.now(),
  };
  const collapsed = renderSessionCdChangedCard(preserved, { expanded: false, outputPad: 1 }, theme)
    .render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(collapsed.length, 1);
  assert.match(collapsed[0]!, /session-cd\s+repo → worktree\s+cache preserved/);

  const expanded = renderSessionCdChangedCard(preserved, { expanded: true, outputPad: 1 }, theme).render(100);
  for (const line of expanded) assert.ok(visibleWidth(line) <= 100);
  assert.match(expanded.map(stripTerminalSequences).join("\n"), /Working directory changed from \/a\/repo to \/a\/worktree/);

  const refreshed: SessionCdChangedMessage = {
    role: "custom",
    customType: SESSION_CD_CHANGED,
    content: "<cwd-changed>\nSystem prompt context and skills were reloaded for the new working directory.\n</cwd-changed>",
    display: true,
    details: { version: 1, fromCwd: "/org-a/app", toCwd: "/org-b/app" },
    timestamp: Date.now(),
  };
  const refreshedCollapsed = renderSessionCdChangedCard(refreshed, { expanded: false, outputPad: 1 }, theme)
    .render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(refreshedCollapsed.length, 1);
  assert.match(refreshedCollapsed[0]!, /org-a\/app → org-b\/app\s+system refreshed/);
});
