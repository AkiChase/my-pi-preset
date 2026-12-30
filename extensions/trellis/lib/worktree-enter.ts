import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { requestSessionCd } from "../../session-cd.ts";
import { activeTaskTotal, formatActiveTaskCounts, queryActiveTasks } from "../../runtime-tasks/active-task-query.ts";
import { parseControls, rejectInapplicable, requireValue, sentinelString, type ControlSpec } from "../../shared/tool-arguments.ts";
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

const controls: Readonly<Record<string, ControlSpec>> = {
  branch: { kind: "nullable" },
  base: { kind: "defaultable" },
  path: { kind: "defaultable" },
  task: { kind: "nullable" },
  slug: { kind: "nullable" },
  target: { kind: "nullable" },
  resume_prompt: { kind: "defaultable" },
};

function validateTextField(value: unknown, field: string, prompt = false): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || (!prompt && /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error(`\`${field}\` must be ${prompt ? "non-empty text without NUL" : "a non-empty string without control characters"}`);
  }
  return value;
}

export function validateWorktreeEnterParams(input: unknown): WorktreeEnterParams {
  const parsed = parseControls(input, fields, controls);
  const raw = parsed.values;
  if (raw.action !== "create" && raw.action !== "enter") throw new Error('`action` must be "create" or "enter"');
  const resumePrompt = raw.resume_prompt !== undefined ? validateTextField(raw.resume_prompt, "resume_prompt", true) : undefined;
  if (raw.action === "create") {
    rejectInapplicable(parsed, ["target"], "to create");
    const branch = validateTextField(requireValue(parsed, "branch", "for create"), "branch");
    const base = raw.base !== undefined ? validateTextField(raw.base, "base") : undefined;
    const path = raw.path !== undefined ? validateTextField(raw.path, "path") : undefined;
    const task = raw.task !== undefined ? validateTextField(raw.task, "task") : undefined;
    const slug = raw.slug !== undefined ? validateTextField(raw.slug, "slug") : undefined;
    return {
      action: "create",
      branch,
      ...(base !== undefined ? { base } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(task !== undefined ? { task } : {}),
      ...(slug !== undefined ? { slug } : {}),
      ...(resumePrompt !== undefined ? { resume_prompt: resumePrompt } : {}),
    };
  }
  rejectInapplicable(parsed, ["branch", "base", "path", "task", "slug"], "to enter");
  const target = validateTextField(requireValue(parsed, "target", "for enter"), "target");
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
  - Provide every field as a string; never JSON null. Use "null" for fields that do not apply or are unset, and "default" for defaultable fields.
  - action="create" requires branch; base, path and resume_prompt take a value or "default"; task and slug take a value or "null"; target must be "null". The CLI defaults base to origin/<default-branch>, creates the branch with no upstream, runs configured post_create commands, and optionally creates a task.
  - action="enter" requires target (registered worktree path or branch, including the main worktree); resume_prompt takes a value or "default" ("continue"); branch, base, path, task and slug must be "null".
  - Active subagents, workflows, bash or monitor tasks block the operation. Fix the reported blocker and retry; no worktree is created while the gate is blocked.
  Examples:
  - Create and continue: {"action":"create","branch":"feat/login","base":"default","path":"default","task":"Implement login","slug":"null","target":"null","resume_prompt":"Continue implementing login in the new worktree."}
  - Enter existing: {"action":"enter","branch":"null","base":"null","path":"null","task":"null","slug":"null","target":"feat/login","resume_prompt":"Continue the existing work."}`],
    parameters: Type.Object({
      action: StringEnum(["create", "enter"] as const, { description: '"create" makes and enters a new worktree; "enter" resolves an existing worktree.' }),
      branch: sentinelString('Required for create: new branch name; "null" for enter.'),
      base: sentinelString('Create only: base ref, or "default" for origin/<default-branch>; "null" for enter.'),
      path: sentinelString('Create only: target directory, or "default" for worktree.dir/<branch with \'/\' replaced by \'-\'>; "null" for enter.'),
      task: sentinelString('Create only: optional task title to create inside the new worktree, or "null".'),
      slug: sentinelString('Create only: optional task slug used with task, or "null".'),
      target: sentinelString('Enter only: registered worktree path or branch, including the main worktree; "null" for create.'),
      resume_prompt: sentinelString('Non-empty message sent after the session switches, or "default" for "continue".'),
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
