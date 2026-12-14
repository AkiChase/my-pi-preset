import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { ExtensionCommandContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeTaskTotal, formatActiveTaskCounts, queryActiveTasks, type ActiveTaskCounts } from "./active-tasks.ts";
import { canonicalPath } from "./prompt-cache.ts";
import { atomicReplaceSessionBytes, atomicRestoreSessionBytes, rewrittenSessionBytes, validateSessionFile, type SessionFileSnapshot } from "./session-file.ts";

export type SessionCdResult =
  | { kind: "noop"; cwd: string }
  | { kind: "switched"; fromCwd: string; toCwd: string };

export interface SessionCdRequest {
  targetDir: string;
  resumePrompt?: string;
}

export interface SessionCdDependencies {
  queryActiveTasks?: (pi: ExtensionAPI) => Promise<ActiveTaskCounts>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function targetDirectory(input: string, cwd: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Usage: /cd <directory>");
  const expanded = trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? resolve(homedir(), trimmed.slice(2)) : trimmed;
  if (!isAbsolute(expanded)) return resolve(cwd, expanded);
  return resolve(expanded);
}

function validateTarget(input: string, cwd: string): string {
  const target = targetDirectory(input, cwd);
  let canonical: string;
  try { canonical = realpathSync(target); }
  catch { throw new Error(`Target directory does not exist or cannot be read: ${target}`); }
  try { if (!statSync(canonical).isDirectory()) throw new Error("not a directory"); }
  catch { throw new Error(`Target is not a directory: ${canonical}`); }
  return canonical;
}

async function rollback(snapshot: SessionFileSnapshot, originalBytes: Buffer, previousCwd: string): Promise<string[]> {
  const failures: string[] = [];
  try { atomicRestoreSessionBytes(snapshot, originalBytes); }
  catch (error) { failures.push(`session restore failed: ${errorText(error)}`); }
  try { process.chdir(previousCwd); }
  catch (error) { failures.push(`cwd restore failed: ${errorText(error)}`); }
  return failures;
}

/** The only session rewrite/switch owner. All preflight completes before the first write. */
export async function performSessionCd(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  request: SessionCdRequest,
  dependencies: SessionCdDependencies = {},
): Promise<SessionCdResult> {
  if (!ctx.isIdle()) throw new Error("Wait until the current session is idle before changing directory");
  const counts = await (dependencies.queryActiveTasks ?? queryActiveTasks)(pi);
  if (activeTaskTotal(counts) > 0) {
    throw new Error(`Cannot change directory while runtime tasks are active (${formatActiveTaskCounts(counts)}). Stop or wait for them, then retry.`);
  }
  const target = validateTarget(request.targetDir, ctx.cwd);
  const current = canonicalPath(ctx.cwd);
  if (current === target) return { kind: "noop", cwd: target };

  const snapshot = validateSessionFile(ctx);
  const originalBytes = snapshot.bytes;
  const rewritten = rewrittenSessionBytes(snapshot, target);
  const previousCwd = process.cwd();
  atomicReplaceSessionBytes(snapshot, rewritten);
  let headerWritten = true;
  try {
    process.chdir(target);
    let freshSeen = false;
    const result = await ctx.switchSession(snapshot.path, {
      withSession: async fresh => {
        freshSeen = true;
        // This callback crosses the native resume boundary: expected failures must never reject it.
        try { fresh.ui.notify(`Working directory changed to ${target}`, "info"); }
        catch { /* Notification failure does not invalidate the replacement session. */ }
        if (request.resumePrompt !== undefined && request.resumePrompt.length > 0) {
          try {
            queueMicrotask(() => {
              void Promise.resolve()
                .then(() => fresh.sendUserMessage(request.resumePrompt!, { expandPromptTemplates: true }))
                .catch(error => {
                  try { fresh.ui.notify(`Could not continue after directory switch: ${errorText(error)}`, "error"); }
                  catch { /* The replacement session remains usable. */ }
                });
            });
          } catch { /* Scheduling failure does not reject native session replacement. */ }
        }
      },
    });
    if (result.cancelled) throw new Error("Session switch was cancelled");
    if (!freshSeen) throw new Error("Session switch did not provide a replacement context");
    headerWritten = false;
    return { kind: "switched", fromCwd: current, toCwd: target };
  } catch (error) {
    const failures = headerWritten ? await rollback(snapshot, originalBytes, previousCwd) : [];
    const suffix = failures.length > 0 ? ` Rollback incomplete: ${failures.join("; ")}.` : "";
    throw new Error(`${errorText(error)}.${suffix}`);
  }
}
