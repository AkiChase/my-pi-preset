import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { SessionManager, type BeforeAgentStartEvent, type ExtensionAPI, type ExtensionContext, type NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import memory from "../../memory.ts";
import { MEMORY_STARTUP } from "../prompt.ts";

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { env: gitEnv, stdio: "pipe" });
const initRepo = (path: string) => { mkdirSync(path, { recursive: true }); git(path, "init"); git(path, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture"); };

it("same-repo worktrees share the startup key while another repository re-injects", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "memory-worktree-startup-")));
  const agentDir = join(root, "agent"); mkdirSync(agentDir);
  const repo = join(root, "repo"), worktree = join(root, "worktree"), otherRepo = join(root, "other");
  initRepo(repo); git(repo, "worktree", "add", "--detach", worktree); initRepo(otherRepo);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });

  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  const pi = {
    on(name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) { handlers.set(name, handler); return () => {}; },
    registerCommand() {}, registerTool() {}, appendEntry() { throw new Error("unexpected append"); },
  } as unknown as ExtensionAPI;
  memory(pi);
  const manager = SessionManager.inMemory(repo);
  const context = (cwd: string) => ({ cwd, sessionManager: manager, hasUI: false } as unknown as ExtensionContext);
  const start = (cwd: string) => handlers.get("session_start")!({}, context(cwd)) as Promise<void>;
  const before = (cwd: string) => {
    const options: NormalizedBuildSystemPromptOptions = { cwd, sections: { peer: "keep" }, appendSystemPrompt: "", selectedTools: [], hiddenTools: [],
      toolSnippets: {}, toolGuidelines: {}, promptGuidelines: [], contextFiles: [], skills: [] };
    return handlers.get("before_agent_start")!({ type: "before_agent_start", messageType: "user", prompt: "test", systemPrompt: "", systemPromptOptions: options } satisfies BeforeAgentStartEvent, context(cwd)) as { message?: { customType: string; content: string; display: boolean; details: unknown } } | undefined;
  };

  await start(repo);
  const first = before(repo);
  assert.equal(first?.message?.customType, MEMORY_STARTUP);
  const firstOrigin = (first!.message!.details as { startup: { origin: string } }).startup.origin;
  manager.appendCustomMessageEntry(first!.message!.customType, first!.message!.content, first!.message!.display, first!.message!.details);

  await start(worktree);
  assert.equal(before(worktree), undefined, "same git-common-dir identity deduplicates the startup index");
  assert.equal(readdirSync(join(agentDir, "memory", "projects")).length, 1);

  await start(otherRepo);
  const second = before(otherRepo);
  assert.equal(second?.message?.customType, MEMORY_STARTUP);
  const secondOrigin = (second!.message!.details as { startup: { origin: string } }).startup.origin;
  assert.notEqual(secondOrigin, firstOrigin);
  assert.equal(readdirSync(join(agentDir, "memory", "projects")).length, 2);
});
