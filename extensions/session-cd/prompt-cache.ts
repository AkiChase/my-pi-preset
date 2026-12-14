import { realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { ExtensionAPI, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

export const SESSION_CD_BASELINE = "preset.session-cd.baseline.v1";
export const SESSION_CD_CHANGED = "preset.session-cd.cwd-changed.v1";

export interface SessionCdBaseline {
  cwd: string;
  contextFiles: NormalizedBuildSystemPromptOptions["contextFiles"];
  skills: NormalizedBuildSystemPromptOptions["skills"];
}

export interface SessionCdTransition {
  version: 1;
  fromCwd: string;
  toCwd: string;
}

export function canonicalPath(path: string): string {
  try { return realpathSync(path); }
  catch { return resolve(path); }
}

function isBaseline(value: unknown): value is SessionCdBaseline {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.cwd === "string" && Array.isArray(candidate.contextFiles) && Array.isArray(candidate.skills) &&
    candidate.contextFiles.every(file => file && typeof file === "object" && typeof (file as { path?: unknown }).path === "string" && typeof (file as { content?: unknown }).content === "string");
}

function isTransition(value: unknown): value is SessionCdTransition {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.version === 1 && typeof candidate.fromCwd === "string" && typeof candidate.toCwd === "string";
}

function contextKey(cwd: string, path: string): string {
  const normalized = isAbsolute(path) ? relative(cwd, path) : path;
  return normalized.split(sep).join("/");
}

function agentsFiles(files: NormalizedBuildSystemPromptOptions["contextFiles"], cwd: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const file of files) {
    if (basename(file.path).toLowerCase() !== "agents.md") continue;
    result.set(contextKey(cwd, file.path), file.content);
  }
  return result;
}

export function changedAgentsFiles(baseline: SessionCdBaseline, current: NormalizedBuildSystemPromptOptions): Array<{ path: string; content: string }> {
  const before = agentsFiles(baseline.contextFiles, baseline.cwd);
  const after = agentsFiles(current.contextFiles, current.cwd);
  const changed: Array<{ path: string; content: string }> = [];
  for (const [path, content] of after) if (before.get(path) !== content) changed.push({ path, content });
  return changed.sort((left, right) => left.path.localeCompare(right.path));
}

function hasLeadingSystem(entries: readonly unknown[]): boolean {
  const first = entries.find(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    return (entry as { type?: unknown }).type === "message";
  });
  return Boolean(first && (first as { message?: { role?: unknown } }).message?.role === "system");
}

function baselineFrom(entries: readonly unknown[]): SessionCdBaseline | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const custom = entry as { type?: unknown; customType?: unknown; data?: unknown };
    if (custom.type === "custom" && custom.customType === SESSION_CD_BASELINE && isBaseline(custom.data)) return custom.data;
  }
  return undefined;
}

function transitionsFrom(entries: readonly unknown[]): SessionCdTransition[] {
  const transitions: SessionCdTransition[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const custom = entry as { type?: unknown; customType?: unknown; details?: unknown };
    if (custom.type === "custom_message" && custom.customType === SESSION_CD_CHANGED && isTransition(custom.details)) transitions.push(custom.details);
  }
  return transitions;
}

function copyBaseline(options: NormalizedBuildSystemPromptOptions): SessionCdBaseline {
  return {
    cwd: canonicalPath(options.cwd),
    contextFiles: structuredClone(options.contextFiles),
    skills: structuredClone(options.skills),
  };
}

function pin(baseline: SessionCdBaseline, options: NormalizedBuildSystemPromptOptions): void {
  options.cwd = baseline.cwd;
  options.contextFiles = structuredClone(baseline.contextFiles);
  options.skills = structuredClone(baseline.skills);
}

function changedMessage(baseline: SessionCdBaseline, options: NormalizedBuildSystemPromptOptions, fromCwd: string): { content: string; details: SessionCdTransition } {
  const toCwd = canonicalPath(options.cwd);
  const changed = changedAgentsFiles(baseline, options);
  const lines = [
    "<cwd-changed>",
    `Working directory changed from ${fromCwd} to ${toCwd}.`,
    "All relative paths, file tools, and bash commands now execute in the new directory.",
  ];
  if (changed.length > 0) {
    lines.push("", "Changed AGENTS.md content:");
    for (const file of changed) lines.push("", `--- ${file.path} ---`, file.content);
  }
  lines.push("</cwd-changed>");
  return { content: lines.join("\n"), details: { version: 1, fromCwd, toCwd } };
}

/** Pin only prompt construction inputs; runtime tools continue to use the fresh ctx.cwd. */
export function registerPromptCachePreservation(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event, ctx) => {
    const entries = ctx.sessionManager.getBranch();
    const established = hasLeadingSystem(entries);
    let baseline = baselineFrom(entries);
    if (!baseline) {
      baseline = copyBaseline(event.systemPromptOptions);
      try { pi.appendEntry(SESSION_CD_BASELINE, baseline); }
      catch { /* A failed state append must not fail the model turn. */ }
    }
    if (!established) return;

    const toCwd = canonicalPath(ctx.cwd);
    const priorTransitions = transitionsFrom(entries);
    const fromCwd = canonicalPath(priorTransitions.at(-1)?.toCwd ?? baseline.cwd);
    const needsNotice = fromCwd !== toCwd;
    const message = needsNotice ? changedMessage(baseline, event.systemPromptOptions, fromCwd) : undefined;
    if (canonicalPath(baseline.cwd) !== toCwd) pin(baseline, event.systemPromptOptions);
    if (!message) return;
    return { message: { customType: SESSION_CD_CHANGED, content: message.content, display: false, details: message.details } };
  });
}
