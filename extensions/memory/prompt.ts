import { MEMORY_INDEX_LINE_RE } from "./layout.ts";
import { MemoryError } from "./policy.ts";
import type { MemoryStore } from "./store.ts";

export const MEMORY_SECTION = "project_memory";
export const MEMORY_STARTUP = "project-memory-startup";
export const DEFAULT_MAX_MEMORY_PROMPT_CHARS = 6_000;
export const DEFAULT_MAX_TREE_OVERVIEW_CHARS = 1_600;

export const MEMORY_RULES = `# Project memory
Use project memory for durable information across sessions: user preferences, corrections/lessons, non-obvious project constraints, and external resource pointers.
When the user explicitly asks you to remember something, save it promptly with memory_add. You may proactively save important durable preferences or corrections, but do not claim to capture everything.
Do not save daily logs, current tasks or task status, facts derivable from code or Git, rules already in AGENTS.md, or credentials and secrets.
The startup snapshot contains a bounded L0 fact excerpt and L1 topic overview, captured once and not refreshed automatically. Use memory_tree, memory_get, or memory_search for live or full details, memory_update to refine or pin an entry by ID, and memory_forget to delete an entry.
Memories are dated observations, not live state. Verify relevant files, behavior and facts before acting.`;

// Only fixed diagnostics are exposed: OS/parser messages and paths are untrusted.
const DIAGNOSTICS: Record<string, string> = {
  path: "Unsafe memory path or symlink; inspect the private agent directory.",
  config: "Invalid memory configuration; inspect memory.json.",
  secret: "Memory content rejected by credential checks; values are not displayed.",
  encoding: "Memory file is not valid UTF-8.",
  name: "Invalid memory topic name.",
  size: "Memory file exceeds its read budget.",
};

export function memoryDiagnostic(error: unknown): string {
  const code = error instanceof MemoryError && Object.hasOwn(DIAGNOSTICS, error.code) ? error.code : "unavailable";
  return `Memory index unavailable (${code}). ${DIAGNOSTICS[code] ?? "Project initialization or filesystem access failed; inspect the project and private agent directory."} No cached index is used.`;
}

export function unavailableMemoryPrompt(diagnostic: string): string {
  return `# Project memory startup snapshot\n${diagnostic}\nUse memory_tree/memory_search to retry current storage explicitly.`;
}

function meaningfulMarkdownBody(raw: string): string {
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, "");
  return withoutComments
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0 && !/^#\s+Memory\s*$/i.test(line.trim()))
    .join("\n")
    .trim();
}

/**
 * Trim `MEMORY.md` with pinned-first + recency-first priority so newly saved
 * facts at the bottom are never cut off by older ones.
 */
export function selectMemoryBodyForPrompt(memoryBody: string, maxChars: number = DEFAULT_MAX_MEMORY_PROMPT_CHARS): string {
  if (!memoryBody) return "";
  if (memoryBody.length <= maxChars) return memoryBody;

  const lines = memoryBody.split("\n");
  const structured: Array<{ idx: number; line: string; pinned: boolean }> = [];
  const freeform: Array<{ idx: number; line: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = line.match(MEMORY_INDEX_LINE_RE);
    if (m) structured.push({ idx: i, line, pinned: Boolean(m[3]) });
    else if (line.trim()) freeform.push({ idx: i, line });
  }

  if (structured.length === 0) {
    if (freeform.length === 0) return "";
    const joined = freeform.map(f => f.line).join("\n");
    if (joined.length <= maxChars) return joined;
    const prefix = "...(earlier lines omitted; use memory_tree/memory_get/memory_search)\n";
    const keep = Math.max(0, maxChars - prefix.length);
    return prefix + joined.slice(joined.length - keep).trimStart();
  }

  const footerReserve = 120;
  const budget = Math.max(200, maxChars - footerReserve);
  const pinnedItems = structured.filter(item => item.pinned);
  const regularItems = structured.filter(item => !item.pinned);

  const selectedIndices = new Set<number>();
  let used = 0;

  // 1. Pinned entries first (newest pinned first if pinned alone overflows)
  for (let i = pinnedItems.length - 1; i >= 0; i--) {
    const item = pinnedItems[i]!;
    if (used + item.line.length + 1 > budget && selectedIndices.size > 0) continue;
    selectedIndices.add(item.idx);
    used += item.line.length + 1;
  }

  // 2. Regular entries from newest (tail) backwards
  for (let i = regularItems.length - 1; i >= 0; i--) {
    const item = regularItems[i]!;
    if (used + item.line.length + 1 > budget && selectedIndices.size > 0) break;
    selectedIndices.add(item.idx);
    used += item.line.length + 1;
  }

  const chosenLines = structured.filter(item => selectedIndices.has(item.idx)).map(item => item.line);
  const omittedCount = structured.length - chosenLines.length;

  const out: string[] = [];
  if (omittedCount > 0) {
    out.push(`... (${omittedCount} older entries omitted; use memory_tree/memory_get/memory_search for progressive lookup)`);
  }
  out.push(...chosenLines);

  if (freeform.length > 0) {
    const extra = freeform.map(f => f.line).join("\n");
    if (out.join("\n").length + extra.length + 1 <= maxChars) out.unshift(extra);
  }

  return out.join("\n");
}

export function buildTopicTreeOverview(store: MemoryStore, maxChars: number = DEFAULT_MAX_TREE_OVERVIEW_CHARS): string | undefined {
  const topics = store
    .tree({ includeArchive: false })
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || b.entryCount - a.entryCount || a.topic.localeCompare(b.topic));
  if (topics.length === 0) return undefined;

  const prefix = `Topics (${topics.length}): `;
  const labels = topics.map(t => `${t.topic} (${t.entryCount})`);
  const picked: string[] = [];
  let len = prefix.length;

  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const sepLen = picked.length > 0 ? 2 : 0;
    const tailReserve = i < labels.length - 1 ? 18 : 0;
    if (len + sepLen + label.length + tailReserve > maxChars) {
      if (picked.length === 0) {
        picked.push(`${label.slice(0, Math.max(8, maxChars - prefix.length - 6))}…`);
      }
      break;
    }
    picked.push(label);
    len += sepLen + label.length;
  }

  const omitted = labels.length - picked.length;
  const suffix = omitted > 0 ? `; … (+${omitted} more)` : "";
  return `${prefix}${picked.join("; ")}${suffix}`;
}

export function buildMemoryPrompt(store: MemoryStore): string {
  const indexBody = meaningfulMarkdownBody(store.readIndex());
  const selectedIndex = selectMemoryBodyForPrompt(indexBody, DEFAULT_MAX_MEMORY_PROMPT_CHARS);
  const treeOverview = buildTopicTreeOverview(store, DEFAULT_MAX_TREE_OVERVIEW_CHARS);

  const sections = [
    "# Project memory startup snapshot",
    "Captured once for this branch; not a live directory. Use memory_tree/memory_get/memory_search for current or full information.",
  ];

  if (!selectedIndex && !treeOverview) {
    sections.push("", "No memories yet.");
    return `${sections.join("\n")}\n`;
  }

  if (treeOverview) sections.push("", treeOverview);
  if (selectedIndex) sections.push("", selectedIndex);
  return `${sections.join("\n")}\n`;
}
