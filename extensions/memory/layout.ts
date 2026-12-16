/**
 * Shared constants, multi-level topic path normalization, Markdown entry
 * parsing/rendering, and budget fitting for pure-filesystem project memory.
 */
import { posix as pathPosix } from "node:path";
import { fail } from "./policy.ts";

export const MEMORY_FILENAME = "MEMORY.md";
export const MEMORY_DIRNAME = "memory";
export const MEMORY_INDEX_FILENAME = "INDEX.md";
export const TOPICS_SUBDIR = "topics";
export const ARCHIVE_SUBDIR = "archive";

/** Hard per-file character cap for `MEMORY.md` and each active topic file. */
export const MAX_MEMORY_FILE_CHARS = 10_000;
/** Soft threshold (85%) that flags an active topic file for compaction. */
export const MEMORY_COMPACT_TRIGGER_CHARS = 8_500;
/** Maximum nested depth of a topic path (e.g. `a/b/c/d`). */
export const MAX_MEMORY_TOPIC_DEPTH = 4;
/** Maximum single-line fact length in Unicode codepoints. */
export const MAX_FACT_CHARS = 300;
/** Maximum detail body length in Unicode codepoints. */
export const MAX_DETAIL_CHARS = 3_000;
/** Maximum bytes read from a single active or archive file (safety ceiling). */
export const MAX_FILE_READ_BYTES = 256 * 1024;

export const MEMORY_SEED_MARKER = "<!-- pi-project-memory: l0-index -->";
export const MEMORY_SEED = [
  "# Memory",
  "",
  MEMORY_SEED_MARKER,
  "<!-- One concise durable fact per line; full details live under memory/topics/. -->",
  "",
].join("\n");

const RESERVED_TOPIC_ROOTS = new Set([ARCHIVE_SUBDIR, "index"]);

/** Index line format in `MEMORY.md`: `- [mem_<hex>] (<topic>) [pinned]? <fact> (see memory/topics/<...>.md)?` */
export const MEMORY_INDEX_LINE_RE =
  /^- \[(mem_[a-f0-9]+)\]\s+\(([^)]+)\)\s+(?:(\[pinned\])\s+)?(.+?)(?:\s+\(see (memory\/[a-z0-9_/-]+\.md)\))?\s*$/;

const ENTRY_HEADING_RE = /^##\s+(mem_[a-f0-9]+)\s+\(([0-9]{4}-[0-9]{2}-[0-9]{2})\)(?:\s+\[pinned\])?\s*$/;

export interface MemoryIndexEntry {
  id: string;
  topic: string;
  fact: string;
  pinned?: boolean;
  detailFile?: string;
  rawLine: string;
}

export interface TopicFileMeta {
  topic: string;
  updatedAt?: string;
  compactPending?: boolean;
  archiveRefs: string[];
}

export interface TopicFileEntry {
  id: string;
  date: string;
  pinned: boolean;
  fact: string;
  detail?: string;
}

export interface ParsedTopicFile {
  meta: TopicFileMeta;
  title: string;
  entries: TopicFileEntry[];
}

function sanitizeTopicSegment(rawSegment: string): string {
  return rawSegment
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Normalize a flat or multi-level topic identifier into a safe canonical key.
 * Examples:
 *  - `'Build Tools'`      -> `'build-tools'`
 *  - `'build/pnpm'`       -> `'build/pnpm'`
 *  - `'topics/build/pnpm'`-> `'build/pnpm'`
 *  - `'../etc/passwd'`    -> throws MemoryError('name')
 */
export function normalizeTopic(raw: string | undefined): string {
  const trimmed = (raw ?? "general").trim();
  if (!trimmed) return "general";
  if (trimmed.includes("\0") || /[\x00-\x1f\x7f-\x9f]/u.test(trimmed)) {
    fail("name", "Invalid memory topic: control characters are not allowed.");
  }
  const normalizedSlashes = trimmed.replace(/\\+/g, "/");
  if (normalizedSlashes.startsWith("/")) {
    fail("name", `Invalid memory topic (must be relative): ${raw}`);
  }
  const rawSegments = normalizedSlashes.split("/").filter(s => s.length > 0);
  if (rawSegments.length === 0) return "general";

  for (const seg of rawSegments) {
    const s = seg.trim();
    if (s === "." || s === "..") {
      fail("name", `Invalid memory topic (path traversal not allowed): ${raw}`);
    }
  }

  let segments = rawSegments.map(s => sanitizeTopicSegment(s.replace(/\.md$/i, "")));
  if (segments.some(s => !s)) {
    fail("name", `Invalid memory topic segment: ${raw}`);
  }

  if (segments[0] === MEMORY_DIRNAME && segments.length > 1) {
    segments = segments.slice(1);
  }
  if (segments[0] === TOPICS_SUBDIR && segments.length > 1) {
    segments = segments.slice(1);
  }

  if (segments.length === 0) return "general";
  if (RESERVED_TOPIC_ROOTS.has(segments[0]!)) {
    fail("name", `Reserved memory namespace cannot be written directly: ${segments[0]}`);
  }
  if (segments.length > MAX_MEMORY_TOPIC_DEPTH) {
    fail("name", `Memory topic depth exceeds maximum (${MAX_MEMORY_TOPIC_DEPTH}): ${raw}`);
  }
  if (segments[segments.length - 1] === "index") {
    fail("name", `Reserved memory filename 'index' cannot be used as a topic: ${raw}`);
  }

  return segments.join("/");
}

/** Map a canonical topic key to its relative path under `<projectDir>/`: `memory/topics/<topic>.md`. */
export function topicToRelativeFile(canonicalTopic: string): string {
  const normalized = normalizeTopic(canonicalTopic);
  return pathPosix.join(MEMORY_DIRNAME, TOPICS_SUBDIR, `${normalized}.md`);
}

/** Map a canonical topic key to its monthly archive file relative path under `<projectDir>/`. */
export function topicToArchiveRelativeFile(canonicalTopic: string, monthStamp: string): string {
  const normalized = normalizeTopic(canonicalTopic);
  const safeMonth = monthStamp.replace(/[^0-9-]/g, "").slice(0, 7) || "archive";
  return pathPosix.join(MEMORY_DIRNAME, ARCHIVE_SUBDIR, TOPICS_SUBDIR, `${normalized}-${safeMonth}.md`);
}

/** Check whether `topic` equals `prefix` or is nested underneath `prefix/`. */
export function topicMatchesPrefix(topic: string, rawPrefix: string): boolean {
  const trimmed = rawPrefix.trim().replace(/\\+/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!trimmed) return true;
  let normTopic: string;
  try {
    normTopic = normalizeTopic(topic);
  } catch {
    normTopic = topic.trim().toLowerCase();
  }
  if (trimmed === TOPICS_SUBDIR) return true;
  let normPrefix = trimmed;
  if (normPrefix.startsWith(`${MEMORY_DIRNAME}/`)) {
    normPrefix = normPrefix.slice(MEMORY_DIRNAME.length + 1);
  }
  if (normPrefix.startsWith(`${TOPICS_SUBDIR}/`)) {
    normPrefix = normPrefix.slice(TOPICS_SUBDIR.length + 1);
  }
  return normTopic === normPrefix || normTopic.startsWith(`${normPrefix}/`);
}

export function sanitizeSingleLineFact(raw: string): string {
  if (typeof raw !== "string") fail("body", "Memory fact must be a non-empty string.");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(raw)) {
    fail("body", "Memory fact contains unsupported control characters.");
  }
  const line = raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
  if (!line) fail("body", "Memory fact cannot be empty.");
  const chars = Array.from(line);
  return chars.length > MAX_FACT_CHARS ? `${chars.slice(0, MAX_FACT_CHARS - 1).join("")}…` : line;
}

export function sanitizeDetailText(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(raw)) {
    fail("body", "Memory detail contains unsupported control characters.");
  }
  const trimmed = raw.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  return chars.length > MAX_DETAIL_CHARS ? `${chars.slice(0, MAX_DETAIL_CHARS - 1).join("")}…` : trimmed;
}

export function formatIndexLine(entry: { id: string; topic: string; fact: string; pinned?: boolean; detailFile?: string }): string {
  const pinTag = entry.pinned ? "[pinned] " : "";
  return `- [${entry.id}] (${entry.topic}) ${pinTag}${entry.fact}${entry.detailFile ? ` (see ${entry.detailFile})` : ""}`;
}

export function parseMemoryIndex(markdown: string): MemoryIndexEntry[] {
  const out: MemoryIndexEntry[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(MEMORY_INDEX_LINE_RE);
    if (!m) continue;
    const rawTopic = m[2]!;
    let topic = rawTopic;
    try {
      topic = normalizeTopic(rawTopic);
    } catch {
      topic = rawTopic.trim();
    }
    out.push({
      id: m[1]!,
      topic,
      ...(m[3] ? { pinned: true } : {}),
      fact: m[4]!.trim(),
      ...(m[5] ? { detailFile: m[5] } : {}),
      rawLine: line,
    });
  }
  return out;
}

/** Parse a structured topic Markdown file into metadata + entry blocks. */
export function parseTopicFileMarkdown(raw: string, fallbackTopic: string): ParsedTopicFile {
  const meta: TopicFileMeta = {
    topic: fallbackTopic,
    archiveRefs: [],
  };

  let body = raw.replace(/\r\n/g, "\n");
  if (body.startsWith("---\n")) {
    const endIdx = body.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const fm = body.slice(4, endIdx);
      body = body.slice(endIdx + 5);
      for (const line of fm.split("\n")) {
        const sepIdx = line.indexOf(":");
        if (sepIdx <= 0) continue;
        const key = line.slice(0, sepIdx).trim();
        const val = line.slice(sepIdx + 1).trim();
        if (!val) continue;
        if (key === "topic") meta.topic = val;
        else if (key === "updated_at") meta.updatedAt = val;
        else if (key === "compact_pending") meta.compactPending = val === "true";
        else if (key === "archive") {
          for (const ref of val.split(",").map(s => s.trim()).filter(Boolean)) {
            if (!meta.archiveRefs.includes(ref)) meta.archiveRefs.push(ref);
          }
        }
      }
    }
  }

  let title = "";
  const lines = body.split("\n");
  const entries: TopicFileEntry[] = [];
  let current: { id: string; date: string; pinned: boolean; bodyLines: string[] } | null = null;

  const flush = () => {
    if (!current) return;
    const trimmedLines = [...current.bodyLines];
    while (trimmedLines.length > 0 && !trimmedLines[0]!.trim()) trimmedLines.shift();
    while (trimmedLines.length > 0 && !trimmedLines[trimmedLines.length - 1]!.trim()) trimmedLines.pop();
    if (trimmedLines.length > 0) {
      const fact = trimmedLines[0]!.trim();
      const restLines = trimmedLines.slice(1);
      while (restLines.length > 0 && !restLines[0]!.trim()) restLines.shift();
      const detail = restLines.join("\n").trim() || undefined;
      if (fact) {
        entries.push({
          id: current.id,
          date: current.date,
          pinned: current.pinned,
          fact,
          ...(detail ? { detail } : {}),
        });
      }
    }
    current = null;
  };

  for (const line of lines) {
    if (!current) {
      const archiveMatch = line.match(/^>\s*Archived history:\s*(.+)$/);
      if (archiveMatch) {
        for (const ref of archiveMatch[1]!.split(",").map(s => s.trim().replace(/^`|`$/g, "")).filter(Boolean)) {
          if (!meta.archiveRefs.includes(ref)) meta.archiveRefs.push(ref);
        }
        continue;
      }
      if (!title && line.startsWith("# ")) {
        title = line.slice(2).trim();
        continue;
      }
    }
    const headingMatch = line.match(ENTRY_HEADING_RE);
    if (headingMatch) {
      flush();
      current = {
        id: headingMatch[1]!,
        date: headingMatch[2]!,
        pinned: line.includes("[pinned]"),
        bodyLines: [],
      };
      continue;
    }
    if (current) current.bodyLines.push(line);
  }
  flush();

  if (!title) title = meta.topic;
  return { meta, title, entries };
}

function sanitizeFrontmatterValue(val: string): string {
  return val.replace(/[\r\n]+/g, " ").trim();
}

/** Render a structured topic Markdown file deterministically. */
export function renderTopicFileMarkdown(doc: ParsedTopicFile): string {
  const fmLines: string[] = [
    "---",
    `topic: ${sanitizeFrontmatterValue(doc.meta.topic)}`,
  ];
  if (doc.meta.updatedAt) fmLines.push(`updated_at: ${sanitizeFrontmatterValue(doc.meta.updatedAt)}`);
  if (doc.meta.compactPending) fmLines.push("compact_pending: true");
  if (doc.meta.archiveRefs.length > 0) {
    fmLines.push(`archive: ${doc.meta.archiveRefs.map(sanitizeFrontmatterValue).join(", ")}`);
  }
  fmLines.push("---", "");

  const out: string[] = [
    ...fmLines,
    `# ${doc.title.replace(/[\r\n]+/g, " ").trim()}`,
  ];

  if (doc.meta.archiveRefs.length > 0) {
    out.push("", `> Archived history: ${doc.meta.archiveRefs.map(r => `\`${r}\``).join(", ")}`);
  }

  for (const entry of doc.entries) {
    const pinSuffix = entry.pinned ? " [pinned]" : "";
    out.push("", `## ${entry.id} (${entry.date})${pinSuffix}`, entry.fact);
    if (entry.detail?.trim()) {
      out.push("", entry.detail.trim());
    }
  }

  return `${out.join("\n").trimEnd()}\n`;
}

/**
 * Deterministically fit a structured topic document within `maxChars` (default 10,000).
 * Keeps pinned entries and newest entries, rolling oldest non-pinned entries to `archived[]`.
 */
export function fitTopicDocToBudget(
  doc: ParsedTopicFile,
  opts: {
    maxChars?: number;
    triggerChars?: number;
    archiveRelIfRolled?: string;
    clearCompactPending?: boolean;
  } = {},
): {
  doc: ParsedTopicFile;
  markdown: string;
  archived: TopicFileEntry[];
  compactPending: boolean;
} {
  const maxChars = Math.max(512, opts.maxChars ?? MAX_MEMORY_FILE_CHARS);
  const triggerChars = Math.min(maxChars, Math.max(256, opts.triggerChars ?? MEMORY_COMPACT_TRIGGER_CHARS));

  const working: ParsedTopicFile = {
    meta: { ...doc.meta, archiveRefs: [...doc.meta.archiveRefs] },
    title: doc.title,
    entries: doc.entries.map(e => ({ ...e })),
  };
  const archived: TopicFileEntry[] = [];

  let rendered = renderTopicFileMarkdown(working);
  if (rendered.length > maxChars) {
    if (opts.archiveRelIfRolled && !working.meta.archiveRefs.includes(opts.archiveRelIfRolled)) {
      working.meta.archiveRefs.push(opts.archiveRelIfRolled);
    }
    if (!opts.clearCompactPending) working.meta.compactPending = true;
    rendered = renderTopicFileMarkdown(working);

    // Phase 1: Evict oldest non-pinned entries (preserving newest entry).
    while (rendered.length > maxChars && working.entries.length > 1) {
      const evictIdx = working.entries.findIndex((e, idx) => !e.pinned && idx < working.entries.length - 1);
      if (evictIdx === -1) break;
      const [removed] = working.entries.splice(evictIdx, 1);
      if (removed) archived.push(removed);
      rendered = renderTopicFileMarkdown(working);
    }

    // Phase 2: If pinned + newest still exceed maxChars, evict oldest pinned entry (excluding newest).
    while (rendered.length > maxChars && working.entries.length > 1) {
      const [removed] = working.entries.splice(0, 1);
      if (removed) archived.push(removed);
      rendered = renderTopicFileMarkdown(working);
    }

    // Phase 3: If the single remaining entry itself exceeds maxChars, trim its detail then fact.
    if (rendered.length > maxChars && working.entries.length === 1) {
      const only = working.entries[0]!;
      const excess = rendered.length - maxChars;
      if (only.detail && only.detail.length > excess + 8) {
        only.detail = `${only.detail.slice(0, Math.max(0, only.detail.length - excess - 1)).trimEnd()}…`;
        rendered = renderTopicFileMarkdown(working);
      } else if (only.detail) {
        delete only.detail;
        rendered = renderTopicFileMarkdown(working);
      }
      if (rendered.length > maxChars) {
        const factExcess = rendered.length - maxChars;
        only.fact = `${only.fact.slice(0, Math.max(16, only.fact.length - factExcess - 1)).trimEnd()}…`;
        rendered = renderTopicFileMarkdown(working);
      }
    }
  }

  const nextCompactPending = opts.clearCompactPending
    ? false
    : archived.length > 0
      ? true
      : Boolean(working.meta.compactPending) || rendered.length >= triggerChars;

  if (Boolean(working.meta.compactPending) !== nextCompactPending) {
    working.meta.compactPending = nextCompactPending || undefined;
    rendered = renderTopicFileMarkdown(working);
    while (rendered.length > maxChars && working.entries.length > 1) {
      const evictIdx = working.entries.findIndex((e, idx) => !e.pinned && idx < working.entries.length - 1);
      const [removed] = working.entries.splice(evictIdx >= 0 ? evictIdx : 0, 1);
      if (removed) archived.push(removed);
      rendered = renderTopicFileMarkdown(working);
    }
  }

  return { doc: working, markdown: rendered, archived, compactPending: nextCompactPending };
}

/**
 * Keep `MEMORY.md` strictly within `maxChars` (default 10,000) by dropping the
 * oldest non-pinned index lines (full entries remain intact under `memory/topics/`).
 */
export function fitMemoryIndexToBudget(
  rawMarkdown: string,
  maxChars: number = MAX_MEMORY_FILE_CHARS,
): { markdown: string; evictedCount: number } {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n");
  if (normalized.length <= maxChars) {
    return { markdown: normalized.endsWith("\n") ? normalized : `${normalized}\n`, evictedCount: 0 };
  }

  const lines = normalized.split("\n");
  const headerLines: string[] = [];
  const entryLines: Array<{ line: string; pinned: boolean }> = [];
  for (const line of lines) {
    const m = line.match(MEMORY_INDEX_LINE_RE);
    if (m) {
      entryLines.push({ line, pinned: Boolean(m[3]) });
    } else if (entryLines.length === 0) {
      headerLines.push(line);
    }
  }

  while (headerLines.length > 0 && !headerLines[headerLines.length - 1]!.trim()) {
    headerLines.pop();
  }
  const render = () => {
    const body = [...headerLines, ...entryLines.map(e => e.line)].join("\n").trimEnd();
    return `${body}\n`;
  };

  let evictedCount = 0;
  let out = render();
  while (out.length > maxChars && entryLines.length > 1) {
    const idx = entryLines.findIndex((e, i) => !e.pinned && i < entryLines.length - 1);
    if (idx === -1) break;
    entryLines.splice(idx, 1);
    evictedCount++;
    out = render();
  }
  while (out.length > maxChars && entryLines.length > 1) {
    entryLines.splice(0, 1);
    evictedCount++;
    out = render();
  }
  return { markdown: out, evictedCount };
}
