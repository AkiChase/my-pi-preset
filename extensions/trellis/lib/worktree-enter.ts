import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { requestSessionCd } from "../../session-cd.ts";
import { activeTaskTotal, formatActiveTaskCounts, queryActiveTasks } from "../../runtime-tasks/active-task-query.ts";
import { canonicalPath } from "./config.ts";

const PYTHON = process.env.TRELLIS_PYTHON || (process.platform === "win32" ? "python" : "python3");
const DEFAULT_RESUME_PROMPT = "continue";

type WorktreeEnterParams = {
  action: "create" | "enter";
  branch?: string;
  base?: string;
  path?: string;
  task?: string;
  slug?: string;
  target?: string;
  resume_prompt?: string;
};

type WorktreeList = {
  worktrees?: Array<{ path?: unknown; branch?: unknown; main?: unknown }>;
};

const fields = ["action", "branch", "base", "path", "task", "slug", "target", "resume_prompt"] as const;

function optionalText(input: Record<string, unknown>, field: string, prompt = false): string | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || (!prompt && /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error(`\`${field}\` must be ${prompt ? "non-empty text without NUL" : "a non-empty string without control characters"}`);
  }
  return value;
}

export function validateWorktreeEnterParams(input: unknown): WorktreeEnterParams {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("trellis_worktree_enter input must be an object");
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!fields.includes(key as typeof fields[number])) throw new Error(`Field '${key}' is not accepted by this tool. Remove it.`);
  if (raw.action !== "create" && raw.action !== "enter") throw new Error('`action` must be "create" or "enter"');
  const resumePrompt = optionalText(raw, "resume_prompt", true);
  if (raw.action === "create") {
    if (raw.target !== undefined) throw new Error('`target` does not apply to create; use `branch`');
    const branch = optionalText(raw, "branch");
    if (!branch) throw new Error('`branch` is required for create');
    return {
      action: "create",
      branch,
      ...(optionalText(raw, "base") !== undefined ? { base: optionalText(raw, "base") } : {}),
      ...(optionalText(raw, "path") !== undefined ? { path: optionalText(raw, "path") } : {}),
      ...(optionalText(raw, "task") !== undefined ? { task: optionalText(raw, "task") } : {}),
      ...(optionalText(raw, "slug") !== undefined ? { slug: optionalText(raw, "slug") } : {}),
      ...(resumePrompt !== undefined ? { resume_prompt: resumePrompt } : {}),
    };
  }
  for (const field of ["branch", "base", "path", "task", "slug"] as const) {
    if (raw[field] !== undefined) throw new Error(`\`${field}\` does not apply to enter; use \`target\``);
  }
  const target = optionalText(raw, "target");
  if (!target) throw new Error('`target` is required for enter');
  return { action: "enter", target, ...(resumePrompt !== undefined ? { resume_prompt: resumePrompt } : {}) };
}

function runWorktree(root: string, args: string[]): Promise<Record<string, unknown>> {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_OPTIONAL_LOCKS") delete env[key];
  return new Promise((done, reject) => {
    execFile(PYTHON, [resolve(root, ".trellis/scripts/worktree.py"), ...args], {
      cwd: root,
      env,
      timeout: 600_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const output = typeof stdout === "string" ? stdout : String(stdout ?? "");
      if (error && typeof (error as { code?: unknown }).code !== "number") {
        reject(new Error(`worktree.py could not complete: ${String(stderr || error.message || error)}`));
        return;
      }
      const start = output.indexOf("{");
      let value: Record<string, unknown> | undefined;
      if (start >= 0) {
        try { value = JSON.parse(output.slice(start)) as Record<string, unknown>; } catch { /* report the process failure below */ }
      }
      if (error || !value || value.ok !== true) {
        const detail = typeof value?.error === "string" ? value.error : String(stderr || output || error?.message || error);
        reject(new Error(`worktree.py ${args[0]} failed: ${detail.trim()}`));
        return;
      }
      done(value);
    });
  });
}

function existingDirectory(path: string): string {
  try {
    const target = realpathSync(path);
    if (!statSync(target).isDirectory()) throw new Error("not a directory");
    return target;
  } catch (error) {
    throw new Error(`Worktree target is not an existing directory: ${path} (${String(error)})`);
  }
}

async function resolveTarget(root: string, target: string): Promise<string> {
  const result = await runWorktree(root, ["list", "--json"]);
  const rows = Array.isArray(result.worktrees) ? result.worktrees as WorktreeList["worktrees"] : [];
  const path = isAbsolute(target) ? target : resolve(root, target);
  const canonical = canonicalPath(path);
  const byPath = rows?.find(row => typeof row?.path === "string" && canonicalPath(row.path) === canonical);
  if (byPath && typeof byPath.path === "string") return existingDirectory(byPath.path);
  const byBranch = rows?.filter(row => row?.branch === target);
  if (byBranch?.length === 1 && typeof byBranch[0]?.path === "string") return existingDirectory(byBranch[0].path);
  if (byBranch && byBranch.length > 1) throw new Error(`Branch ${target} is checked out in multiple worktrees`);
  throw new Error(`No registered worktree matches path or branch: ${target}`);
}

export function registerWorktreeEnterTool(pi: ExtensionAPI): void {
  let pending: { targetDir: string; resumePrompt?: string } | undefined;
  let closed = false;

  pi.registerTool({
    name: "trellis_worktree_enter",
    label: "Trellis Worktree Enter",
    description: "Create a Git worktree or enter an existing worktree, then switch this session in place and continue there. Call this tool alone, never in parallel with other tools, because it terminates the current turn before switching.",
    promptSnippet: "Create or enter a worktree and continue this session there",
    promptGuidelines: [`trellis_worktree_enter usage:
  - Call this tool alone. Do not call it in parallel with any other tool; successful execution returns terminate: true and the session switches only after the current agent settles.
  - action="create" requires branch and accepts optional base, path, task, slug and resume_prompt. The CLI defaults base to origin/<default-branch>, creates the branch with no upstream, runs configured post_create commands, and optionally creates a task.
  - action="enter" requires target, either a registered worktree path or branch; the main worktree is allowed. Optional resume_prompt is sent after the in-place switch (defaults to "continue").
  - Active subagents, workflows, bash or monitor tasks block the operation. Fix the reported blocker and retry; no worktree is created while the gate is blocked.
  Examples:
  - Create and continue: {"action":"create","branch":"feat/login","task":"Implement login","resume_prompt":"Continue implementing login in the new worktree."}
  - Enter existing: {"action":"enter","target":"feat/login","resume_prompt":"Continue the existing work."}`],
    parameters: Type.Object({
      action: Type.String({ enum: ["create", "enter"], description: '"create" makes and enters a new worktree; "enter" resolves an existing worktree.' }),
      branch: Type.Optional(Type.String({ description: "Required for create: new branch name." })),
      base: Type.Optional(Type.String({ description: "Create only: base ref; defaults to origin/<default-branch>." })),
      path: Type.Optional(Type.String({ description: "Create only: target directory; defaults to worktree.dir/<branch with '/' replaced by '-'>." })),
      task: Type.Optional(Type.String({ description: "Create only: optional task title to create inside the new worktree." })),
      slug: Type.Optional(Type.String({ description: "Create only: optional task slug used with task." })),
      target: Type.Optional(Type.String({ description: "Enter only: registered worktree path or branch, including the main worktree." })),
      resume_prompt: Type.Optional(Type.String({ description: 'Optional non-empty message sent after the session switches; defaults to "continue".' })),
    }, { additionalProperties: false }),
    executionMode: "sequential",
    async execute(_id, input, signal, _update, ctx) {
      if (closed) throw new Error("Host session shut down; reload before entering a worktree");
      const args = validateWorktreeEnterParams(input);
      signal?.throwIfAborted();
      if (pending) throw new Error("A worktree switch is already queued for this agent turn");
      let counts;
      try { counts = await queryActiveTasks(pi); }
      catch (error) { throw new Error(`Cannot switch worktrees while runtime task state is unknown: ${String(error)}`); }
      if (activeTaskTotal(counts) > 0) {
        throw new Error(`Cannot switch worktrees while runtime tasks are active (${formatActiveTaskCounts(counts)}). Stop or await them, then retry`);
      }
      signal?.throwIfAborted();
      let targetDir: string;
      if (args.action === "create") {
        const cliArgs = ["create", "--branch", args.branch!, "--confirm", "--json"];
        for (const [field, flag] of [["base", "--base"], ["path", "--path"], ["task", "--task"], ["slug", "--slug"]] as const) {
          if (args[field] !== undefined) cliArgs.push(flag, args[field]);
        }
        const result = await runWorktree(ctx.cwd, cliArgs);
        if (typeof result.worktreePath !== "string") throw new Error("worktree.py create returned no worktreePath");
        targetDir = existingDirectory(result.worktreePath);
      } else {
        targetDir = await resolveTarget(ctx.cwd, args.target!);
      }
      signal?.throwIfAborted();
      if (canonicalPath(ctx.cwd) === canonicalPath(targetDir)) {
        return {
          content: [{ type: "text", text: `Already in ${targetDir}; no session switch needed.` }],
          details: { action: args.action, targetDir, noop: true },
        };
      }
      pending = { targetDir, resumePrompt: args.resume_prompt ?? DEFAULT_RESUME_PROMPT };
      return {
        content: [{ type: "text", text: `Queued in-place session switch to ${targetDir}. The current turn will end; execution continues there after agent_settled.` }],
        details: { action: args.action, targetDir },
        terminate: true,
      };
    },
  });

  pi.on("agent_settled", (_event, ctx) => {
    if (closed || !pending) return;
    const request = pending;
    pending = undefined;
    void requestSessionCd(pi, request).catch(error => {
      try { ctx.ui.notify(`Worktree switch failed: ${String(error)}`, "error"); } catch { /* session-cd remains authoritative */ }
    });
  });
  pi.on("session_shutdown", () => { closed = true; pending = undefined; });
}
