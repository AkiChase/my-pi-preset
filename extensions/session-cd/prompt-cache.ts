import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { ExtensionAPI, MessageRenderer, NormalizedBuildSystemPromptOptions, Skill, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { clean, wrap } from "../beautify/layout.ts";
import { createNotificationCard, type NotificationCardOptions } from "../beautify/notification-card.ts";
import { component } from "../beautify/tools/shared.ts";

export const SESSION_CD_BASELINE = "preset.session-cd.baseline.v1";
export const SESSION_CD_CHANGED = "preset.session-cd.cwd-changed.v1";
const MAX_DIFF_ITEMS = 4;
const MAX_DIFF_BYTES = 16 * 1024;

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

export interface ContextFileDiff {
  path: string;
  content: string;
}

export interface SkillDiff {
  name: string;
  description: string;
  filePath: string;
  disableModelInvocation: boolean;
}

export type ContextRefreshDecision =
  | { mode: "path-only" }
  | { mode: "diff"; changedFiles: ContextFileDiff[]; changedSkills: SkillDiff[] }
  | { mode: "reload"; reason: "cross-project" | "removed-context" | "removed-skill" | "large-diff" | "uncomparable" };

export interface PromptCacheOptions {
  resolveRepository?: (cwd: string) => string | undefined;
}

export function gitCommonDir(cwd: string): string | undefined {
  try {
    const output = execFileSync("git", ["-C", cwd, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!output) return undefined;
    return canonicalPath(isAbsolute(output) ? output : resolve(cwd, output));
  } catch {
    return undefined;
  }
}

function normalizedPath(cwd: string, path: string): string {
  if (!isAbsolute(path)) return path.split(sep).join("/");
  const rel = relative(cwd, path);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.split(sep).join("/");
  return canonicalPath(path).split(sep).join("/");
}

function contextFileMap(files: NormalizedBuildSystemPromptOptions["contextFiles"], cwd: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const file of files) result.set(normalizedPath(cwd, file.path), file.content);
  return result;
}

function skillSignature(skill: Skill, cwd: string): string {
  return JSON.stringify({
    name: skill.name,
    description: skill.description,
    filePath: normalizedPath(cwd, skill.filePath),
    disableModelInvocation: Boolean(skill.disableModelInvocation),
  });
}

function skillMap(skills: NormalizedBuildSystemPromptOptions["skills"], cwd: string): Map<string, { skill: Skill; sig: string }> {
  const result = new Map<string, { skill: Skill; sig: string }>();
  for (const skill of skills) result.set(skill.name, { skill, sig: skillSignature(skill, cwd) });
  return result;
}

export function classifyContextRefresh(
  baseline: SessionCdBaseline,
  current: NormalizedBuildSystemPromptOptions,
  resolveRepository: (cwd: string) => string | undefined = gitCommonDir,
): ContextRefreshDecision {
  try {
    const baseCwd = canonicalPath(baseline.cwd);
    const nextCwd = canonicalPath(current.cwd);
    if (baseCwd !== nextCwd) {
      const baseRepo = resolveRepository(baseCwd);
      const nextRepo = resolveRepository(nextCwd);
      if (!baseRepo || !nextRepo || baseRepo !== nextRepo) return { mode: "reload", reason: "cross-project" };
    }

    const beforeFiles = contextFileMap(baseline.contextFiles, baseCwd);
    const afterFiles = contextFileMap(current.contextFiles, nextCwd);
    for (const path of beforeFiles.keys()) {
      if (!afterFiles.has(path)) return { mode: "reload", reason: "removed-context" };
    }
    const changedFiles: ContextFileDiff[] = [];
    for (const [path, content] of afterFiles) {
      if (beforeFiles.get(path) !== content) changedFiles.push({ path, content });
    }
    changedFiles.sort((left, right) => left.path.localeCompare(right.path));

    const beforeSkills = skillMap(baseline.skills, baseCwd);
    const afterSkills = skillMap(current.skills, nextCwd);
    for (const name of beforeSkills.keys()) {
      if (!afterSkills.has(name)) return { mode: "reload", reason: "removed-skill" };
    }
    const changedSkills: SkillDiff[] = [];
    for (const [name, entry] of afterSkills) {
      if (beforeSkills.get(name)?.sig !== entry.sig) {
        changedSkills.push({
          name,
          description: entry.skill.description,
          filePath: entry.skill.filePath,
          disableModelInvocation: Boolean(entry.skill.disableModelInvocation),
        });
      }
    }
    changedSkills.sort((left, right) => left.name.localeCompare(right.name));

    if (changedFiles.length === 0 && changedSkills.length === 0) return { mode: "path-only" };

    const totalItems = changedFiles.length + changedSkills.length;
    const totalBytes =
      changedFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0) +
      changedSkills.reduce((sum, item) => sum + Buffer.byteLength(`${item.name}\n${item.description}\n${item.filePath}`, "utf8"), 0);
    if (totalItems > MAX_DIFF_ITEMS || totalBytes > MAX_DIFF_BYTES) return { mode: "reload", reason: "large-diff" };

    return { mode: "diff", changedFiles, changedSkills };
  } catch {
    return { mode: "reload", reason: "uncomparable" };
  }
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

function changedMessage(
  fromCwd: string,
  toCwd: string,
  decision: ContextRefreshDecision,
): { content: string; details: SessionCdTransition } {
  const lines = [
    "<cwd-changed>",
    `Working directory changed from ${fromCwd} to ${toCwd}.`,
    "All relative paths, file tools, and bash commands now execute in the new directory.",
  ];
  if (decision.mode === "diff") {
    if (decision.changedFiles.length > 0) {
      lines.push("", "Changed context files:");
      for (const file of decision.changedFiles) lines.push("", `--- ${file.path} ---`, file.content);
    }
    if (decision.changedSkills.length > 0) {
      lines.push("", "Changed skills:");
      for (const item of decision.changedSkills) {
        lines.push(`- ${item.name}: ${item.description} (${item.filePath})`);
      }
    }
  } else if (decision.mode === "reload") {
    lines.push("System prompt context and skills were reloaded for the new working directory.");
  }
  lines.push("</cwd-changed>");
  return { content: lines.join("\n"), details: { version: 1, fromCwd, toCwd } };
}

export type SessionCdChangedMessage = Parameters<MessageRenderer<unknown>>[0];

function messageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
      ? (part as { text: string }).text
      : ""))
    .join("");
}

function shortDirLabel(path: string, segments = 1): string {
  const parts = clean(path).split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return clean(path) || "/";
  return parts.slice(-segments).join("/");
}

function dirTransitionSummary(details: unknown): string {
  if (!isTransition(details)) return "directory changed";
  const fromBase = basename(clean(details.fromCwd)) || clean(details.fromCwd);
  const toBase = basename(clean(details.toCwd)) || clean(details.toCwd);
  if (fromBase !== toBase) return `${fromBase} → ${toBase}`;
  return `${shortDirLabel(details.fromCwd, 2)} → ${shortDirLabel(details.toCwd, 2)}`;
}

/** Compact 1-line collapsed card for /cd directory transitions; expands to full injected notice. */
export function renderSessionCdChangedCard(
  message: SessionCdChangedMessage,
  options: NotificationCardOptions,
  theme: Theme,
): Component {
  const text = messageContentText(message.content);
  const refreshed = text.includes("System prompt context and skills were reloaded");
  return createNotificationCard({
    identity: "session-cd",
    summary: dirTransitionSummary(message.details),
    marker: refreshed ? { label: "system refreshed", tone: "warning" } : { label: "cache preserved", tone: "muted" },
    body: (expanded) => component(width => expanded && text ? wrap(text, width).map(row => theme.fg("muted", row)) : []),
  }, options, theme);
}

/** Pin prompt construction inputs only when context stays compatible; reload system prompt on cross-project or large shifts. */
export function registerPromptCachePreservation(pi: ExtensionAPI, cacheOptions: PromptCacheOptions = {}): void {
  const resolveRepository = cacheOptions.resolveRepository ?? gitCommonDir;
  pi.registerMessageRenderer?.(SESSION_CD_CHANGED, (message, options, theme) => renderSessionCdChangedCard(message, options, theme));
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
    const decision = classifyContextRefresh(baseline, event.systemPromptOptions, resolveRepository);

    if (decision.mode === "reload") {
      const refreshed = copyBaseline(event.systemPromptOptions);
      try { pi.appendEntry(SESSION_CD_BASELINE, refreshed); }
      catch { /* A failed state append must not fail the model turn. */ }
      if (!needsNotice) return;
      const message = changedMessage(fromCwd, toCwd, decision);
      return { message: { customType: SESSION_CD_CHANGED, content: message.content, display: true, details: message.details } };
    }

    const message = needsNotice ? changedMessage(fromCwd, toCwd, decision) : undefined;
    if (canonicalPath(baseline.cwd) !== toCwd) pin(baseline, event.systemPromptOptions);
    if (!message) return;
    return { message: { customType: SESSION_CD_CHANGED, content: message.content, display: true, details: message.details } };
  });
}
