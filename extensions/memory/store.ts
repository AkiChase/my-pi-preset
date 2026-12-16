import * as fs from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, posix as pathPosix, relative, sep } from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import type { ProjectIdentity } from "./identity.ts";
import { readEnabled } from "./config.ts";
import { withLock } from "./lock.ts";
import { PublishedError, assertInsideRoot, atomicReplace, boundedRead, safeDirectory, safeFile, utf8 } from "./paths.ts";
import type { ReplaceHook } from "./paths.ts";
import { checkSecrets, fail } from "./policy.ts";
import {
  ARCHIVE_SUBDIR,
  MAX_FILE_READ_BYTES,
  MAX_MEMORY_FILE_CHARS,
  MEMORY_COMPACT_TRIGGER_CHARS,
  MEMORY_DIRNAME,
  MEMORY_FILENAME,
  MEMORY_INDEX_FILENAME,
  MEMORY_INDEX_LINE_RE,
  MEMORY_SEED,
  TOPICS_SUBDIR,
  fitMemoryIndexToBudget,
  fitTopicDocToBudget,
  formatIndexLine,
  normalizeTopic,
  parseMemoryIndex,
  parseTopicFileMarkdown,
  renderTopicFileMarkdown,
  sanitizeDetailText,
  sanitizeSingleLineFact,
  topicMatchesPrefix,
  topicToArchiveRelativeFile,
  topicToRelativeFile,
  type MemoryIndexEntry,
  type ParsedTopicFile,
  type TopicFileEntry,
} from "./layout.ts";
import { parseHybridSearchQuery, scoreMemoryDocsBm25, type SearchableMemoryDoc } from "./search.ts";

export interface AddMemoryInput {
  fact: string;
  topic?: string;
  detail?: string;
  pinned?: boolean;
  maxFileChars?: number;
  compactTriggerChars?: number;
  nowIso?: string;
}

export interface AddMemoryResult {
  entry: MemoryIndexEntry;
  detailFile: string;
  archivedCount: number;
  compactPending: boolean;
  indexNeedsRepair: boolean;
}

export interface UpdateMemoryInput {
  fact?: string;
  detail?: string;
  pinned?: boolean;
  maxFileChars?: number;
  nowIso?: string;
}

export type UpdateMemoryResult =
  | { ok: true; entry: MemoryIndexEntry; detailFile: string; indexNeedsRepair: boolean }
  | { ok: false; reason: "not_found" };

export type ForgetMemoryResult =
  | { ok: true; removed: MemoryIndexEntry; indexNeedsRepair: boolean }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "ambiguous"; matches: MemoryIndexEntry[] };

export interface MemoryTreeNode {
  path: string;
  kind: "topic" | "archive";
  topic: string;
  title: string;
  entryCount: number;
  charCount: number;
  maxChars?: number;
  compactPending?: boolean;
  updatedAt?: string;
  preview?: string;
}

export interface MemoryTopicDetail {
  path: string;
  kind: "topic" | "archive";
  topic: string;
  title: string;
  charCount: number;
  maxChars?: number;
  compactPending?: boolean;
  updatedAt?: string;
  content: string;
  entries: TopicFileEntry[];
  archiveFiles: string[];
}

export interface MemorySearchHit {
  path: string;
  kind: "index" | "topic" | "archive";
  topic: string;
  entryId?: string;
  line: number;
  snippet: string;
  score: number;
}

export interface CompactTopicResult {
  topic: string;
  relPath: string;
  beforeEntries: number;
  afterEntries: number;
  archivedEntries: number;
  beforeChars: number;
  afterChars: number;
  archiveRelPath?: string;
}

export interface ReconcileResult {
  recoveredCount: number;
  totalTopics: number;
}

const ENTRY_HEADING_SCAN_RE = /^##\s+(mem_[a-f0-9]+)\s*(?:\((\d{4}-\d{2}-\d{2})\))?/;

function toPosixRel(root: string, absPath: string): string {
  return relative(root, absPath).split(sep).join("/");
}

function summarizeTitleFromMarkdown(raw: string, fallback: string): string {
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("# ")) return line.slice(2).trim() || fallback;
  }
  return fallback;
}

interface SearchCandidateChunk {
  doc: SearchableMemoryDoc;
  path: string;
  kind: MemorySearchHit["kind"];
  topic: string;
  entryId?: string;
  lines: Array<{ lineNo: number; text: string }>;
}

function pickBestSnippetLine(
  chunkLines: Array<{ lineNo: number; text: string }>,
  parsedQuery: ReturnType<typeof parseHybridSearchQuery>,
): { line: number; snippet: string } {
  let best = chunkLines[0] ?? { lineNo: 1, text: "" };
  let bestScore = -1;
  for (const item of chunkLines) {
    const trimmed = item.text.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let score = 0;
    if (parsedQuery.rawLower.length >= 2 && lower.includes(parsedQuery.rawLower)) score += 10;
    for (const term of parsedQuery.terms) {
      if (lower.includes(term)) score += 2;
    }
    if (!trimmed.startsWith("## mem_")) score += 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return { line: best.lineNo, snippet: best.text.trim().slice(0, 200) };
}

function splitMarkdownIntoSearchChunks(
  node: MemoryTreeNode,
  raw: string,
  kindBonus: number,
): SearchCandidateChunk[] {
  const lines = raw.split(/\r?\n/);
  const chunks: SearchCandidateChunk[] = [];
  let startIdx = 0;
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]?.trim() === "---") {
        startIdx = i + 1;
        break;
      }
    }
  }

  let currentEntryId: string | undefined;
  let currentDate: string | undefined;
  let currentLines: Array<{ lineNo: number; text: string }> = [];
  let chunkSeq = 0;

  const flushStructured = () => {
    const nonEmpty = currentLines.filter(l => l.text.trim().length > 0);
    if (nonEmpty.length === 0) return;
    const bodyText = nonEmpty.map(l => l.text).join("\n");
    const headingText = nonEmpty.find(l => !l.text.trim().startsWith("## mem_"))?.text ?? nonEmpty[0]!.text;
    const docId = currentEntryId ? `${node.path}#${currentEntryId}` : `${node.path}#chunk_${chunkSeq++}`;
    chunks.push({
      doc: {
        id: docId,
        text: `${node.title}\n${bodyText}`,
        headingText: `${node.title} ${headingText}`,
        kindBonus,
        dateStr: currentDate ?? node.updatedAt,
      },
      path: node.path,
      kind: node.kind,
      topic: node.topic,
      ...(currentEntryId ? { entryId: currentEntryId } : {}),
      lines: nonEmpty,
    });
  };

  let sawMemHeading = false;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]!;
    const m = line.match(ENTRY_HEADING_SCAN_RE);
    if (m) {
      if (sawMemHeading) {
        flushStructured();
      } else {
        const meaningful = currentLines.filter(l => {
          const t = l.text.trim();
          return t && !t.startsWith("# ") && !t.startsWith("<!--") && !t.startsWith("> Archived history:");
        });
        if (meaningful.length > 0) {
          currentLines = meaningful;
          flushStructured();
        }
      }
      sawMemHeading = true;
      currentEntryId = m[1];
      currentDate = m[2];
      currentLines = [{ lineNo: i + 1, text: line }];
    } else if (sawMemHeading) {
      currentLines.push({ lineNo: i + 1, text: line });
    } else if (line.startsWith("## ") && currentLines.some(l => l.text.trim())) {
      flushStructured();
      currentEntryId = undefined;
      currentDate = undefined;
      currentLines = [{ lineNo: i + 1, text: line }];
    } else {
      currentLines.push({ lineNo: i + 1, text: line });
    }
  }
  flushStructured();
  return chunks;
}

export class MemoryStore {
  readonly directory: string;
  readonly agentDir: string;
  readonly project: ProjectIdentity;
  private readonly beforeReplace?: ReplaceHook;

  constructor(agentDir: string, project: ProjectIdentity, beforeReplace?: ReplaceHook) {
    this.agentDir = agentDir;
    this.project = project;
    this.beforeReplace = beforeReplace;
    if (!/^[A-Za-z0-9_-]+-[a-f0-9]{64}$/.test(project.id)) fail("path", "Invalid project identity.");
    this.directory = join(agentDir, "memory", "projects", project.id);
  }

  initialize(assertActive: () => void = () => {}): void {
    assertActive();
    safeDirectory(this.agentDir);
    readEnabled(this.agentDir);
    assertActive();
    safeDirectory(this.directory, true);
    for (const dir of [join(this.agentDir, "memory"), join(this.agentDir, "memory", "projects"), this.directory]) {
      fs.chmodSync(safeDirectory(dir), 0o700);
    }
  }

  private readTextIfExists(absPath: string): string | undefined {
    assertInsideRoot(this.directory, absPath);
    if (!safeFile(absPath)) return undefined;
    return utf8(boundedRead(absPath, MAX_FILE_READ_BYTES));
  }

  private writeIfChanged(absPath: string, content: string, kind: "topic" | "index" | "archive"): void {
    assertInsideRoot(this.directory, absPath);
    const existing = this.readTextIfExists(absPath);
    if (existing === content) return;
    safeDirectory(dirname(absPath), true);
    atomicReplace(absPath, content, kind, this.beforeReplace);
  }

  private walkMarkdownFiles(baseDir: string, maxDepth = 5): string[] {
    if (!fs.existsSync(baseDir)) return [];
    assertInsideRoot(this.directory, baseDir);
    const results: string[] = [];

    const visit = (dir: string, depth: number) => {
      if (depth > maxDepth) return;
      safeDirectory(dir);
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (ent.name.startsWith(".")) continue;
        const full = join(dir, ent.name);
        if (ent.isSymbolicLink()) fail("path", "Memory directory contains a symlink.");
        if (ent.isDirectory()) {
          visit(full, depth + 1);
        } else if (ent.isFile() && ent.name.endsWith(".md")) {
          safeFile(full);
          results.push(full);
        }
      }
    };

    visit(baseDir, 0);
    return results.sort();
  }

  /** Read raw L0 `MEMORY.md` if present, without mutating disk. */
  readIndex(): string {
    safeDirectory(this.directory);
    return this.readTextIfExists(join(this.directory, MEMORY_FILENAME)) ?? "";
  }

  /** Progressive L1 discovery: list all topic (and optionally archive) files. */
  tree(opts: { prefix?: string; includeArchive?: boolean } = {}): MemoryTreeNode[] {
    safeDirectory(this.directory);
    const memRoot = join(this.directory, MEMORY_DIRNAME);
    if (!fs.existsSync(memRoot)) return [];
    assertInsideRoot(this.directory, memRoot);

    const nodes: MemoryTreeNode[] = [];
    const prefix = opts.prefix?.trim();

    const topicsDir = join(memRoot, TOPICS_SUBDIR);
    if (fs.existsSync(topicsDir)) {
      for (const abs of this.walkMarkdownFiles(topicsDir, 5)) {
        const rel = toPosixRel(this.directory, abs);
        if (pathPosix.basename(rel) === MEMORY_INDEX_FILENAME) continue;
        const topic = rel.slice(`${MEMORY_DIRNAME}/${TOPICS_SUBDIR}/`.length).replace(/\.md$/i, "");
        if (prefix && !topicMatchesPrefix(topic, prefix)) continue;
        const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
        const parsed = parseTopicFileMarkdown(raw, topic);
        nodes.push({
          path: rel,
          kind: "topic",
          topic,
          title: parsed.title,
          entryCount: parsed.entries.length,
          charCount: raw.length,
          maxChars: MAX_MEMORY_FILE_CHARS,
          compactPending: parsed.meta.compactPending || raw.length >= MEMORY_COMPACT_TRIGGER_CHARS,
          updatedAt: parsed.meta.updatedAt,
          preview: parsed.entries[parsed.entries.length - 1]?.fact,
        });
      }
    }

    if (opts.includeArchive) {
      const archiveDir = join(memRoot, ARCHIVE_SUBDIR);
      if (fs.existsSync(archiveDir)) {
        for (const abs of this.walkMarkdownFiles(archiveDir, 5)) {
          const rel = toPosixRel(this.directory, abs);
          const topic = rel.slice(MEMORY_DIRNAME.length + 1).replace(/\.md$/i, "");
          if (prefix && !topic.toLowerCase().includes(prefix.toLowerCase().replace(/^memory\//, ""))) continue;
          const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
          const parsed = parseTopicFileMarkdown(raw, topic);
          nodes.push({
            path: rel,
            kind: "archive",
            topic,
            title: summarizeTitleFromMarkdown(raw, pathPosix.basename(rel, ".md")),
            entryCount: parsed.entries.length,
            charCount: raw.length,
          });
        }
      }
    }

    return nodes;
  }

  /** Progressive L2 read: fetch full content and parsed entries for one topic or archive file. */
  get(topicOrPath: string, opts: { includeArchive?: boolean } = {}): MemoryTopicDetail | undefined {
    safeDirectory(this.directory);
    const memRoot = join(this.directory, MEMORY_DIRNAME);
    const trimmed = topicOrPath.trim().replace(/\\+/g, "/").replace(/^\/+/, "");
    if (!trimmed || trimmed.includes("\0") || trimmed.split("/").some(s => s === ".." || s === ".")) {
      fail("name", `Invalid memory topic path: ${topicOrPath}`);
    }

    const withoutMemPrefix = trimmed.startsWith(`${MEMORY_DIRNAME}/`)
      ? trimmed.slice(MEMORY_DIRNAME.length + 1)
      : trimmed;

    if (withoutMemPrefix.startsWith(`${ARCHIVE_SUBDIR}/`)) {
      const withExt = withoutMemPrefix.endsWith(".md") ? withoutMemPrefix : `${withoutMemPrefix}.md`;
      const abs = assertInsideRoot(this.directory, join(memRoot, withExt));
      if (!safeFile(abs)) return undefined;
      const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
      const topic = withExt.replace(/\.md$/i, "");
      const parsed = parseTopicFileMarkdown(raw, topic);
      return {
        path: `${MEMORY_DIRNAME}/${withExt}`,
        kind: "archive",
        topic,
        title: summarizeTitleFromMarkdown(raw, pathPosix.basename(withExt, ".md")),
        charCount: raw.length,
        content: raw,
        entries: parsed.entries,
        archiveFiles: [],
      };
    }

    const canonical = normalizeTopic(withoutMemPrefix);
    const rel = topicToRelativeFile(canonical);
    const abs = assertInsideRoot(this.directory, join(this.directory, rel));
    if (!safeFile(abs)) return undefined;

    const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
    const parsed = parseTopicFileMarkdown(raw, canonical);

    const archiveFiles = [...parsed.meta.archiveRefs];
    if (opts.includeArchive) {
      const archivePrefix = `${MEMORY_DIRNAME}/${ARCHIVE_SUBDIR}/${TOPICS_SUBDIR}/${canonical}-`;
      const archiveDir = join(memRoot, ARCHIVE_SUBDIR);
      if (fs.existsSync(archiveDir)) {
        for (const aAbs of this.walkMarkdownFiles(archiveDir, 5)) {
          const aRel = toPosixRel(this.directory, aAbs);
          if (aRel.startsWith(archivePrefix) && !archiveFiles.includes(aRel)) archiveFiles.push(aRel);
        }
      }
    }

    return {
      path: rel,
      kind: "topic",
      topic: canonical,
      title: parsed.title,
      charCount: raw.length,
      maxChars: MAX_MEMORY_FILE_CHARS,
      compactPending: parsed.meta.compactPending || raw.length >= MEMORY_COMPACT_TRIGGER_CHARS,
      updatedAt: parsed.meta.updatedAt,
      content: raw,
      entries: parsed.entries,
      archiveFiles,
    };
  }

  /** Progressive L2/L3 entry-level BM25 full-text search across active topics and optional cold archive. */
  search(
    query: string,
    opts: { topicPrefix?: string; includeArchive?: boolean; limit?: number } = {},
  ): MemorySearchHit[] {
    safeDirectory(this.directory);
    const parsedQuery = parseHybridSearchQuery(query);
    if (parsedQuery.terms.length === 0) return [];
    const limit = opts.limit && opts.limit > 0 ? Math.min(opts.limit, 50) : 20;

    const nodes = this.tree({ prefix: opts.topicPrefix, includeArchive: opts.includeArchive });
    const candidates: SearchCandidateChunk[] = [];
    const chunkById = new Map<string, SearchCandidateChunk>();
    const seenEntryIds = new Set<string>();

    for (const node of nodes) {
      const abs = assertInsideRoot(this.directory, join(this.directory, node.path));
      if (!safeFile(abs)) continue;
      const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
      const kindBonus = node.kind === "topic" ? 3.2 : 0.8;
      for (const chunk of splitMarkdownIntoSearchChunks(node, raw, kindBonus)) {
        if (chunk.entryId) seenEntryIds.add(chunk.entryId);
        candidates.push(chunk);
        chunkById.set(chunk.doc.id, chunk);
      }
    }

    // Fallback: also search MEMORY.md lines whose entryId is not present in topic files.
    const indexRaw = this.readIndex();
    if (indexRaw) {
      const lines = indexRaw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i]!.match(MEMORY_INDEX_LINE_RE);
        if (!m) continue;
        const entryId = m[1]!;
        if (seenEntryIds.has(entryId)) continue;
        if (opts.topicPrefix && !topicMatchesPrefix(m[2]!, opts.topicPrefix)) continue;
        const fact = m[4]!.trim();
        const docId = `${MEMORY_FILENAME}#${entryId}`;
        const chunk: SearchCandidateChunk = {
          doc: { id: docId, text: `${m[2]!} ${fact}`, headingText: fact, kindBonus: 2.2 },
          path: MEMORY_FILENAME,
          kind: "index",
          topic: m[2]!,
          entryId,
          lines: [{ lineNo: i + 1, text: fact }],
        };
        candidates.push(chunk);
        chunkById.set(docId, chunk);
      }
    }

    const scored = scoreMemoryDocsBm25(parsedQuery, candidates.map(c => c.doc));
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

    const hits: MemorySearchHit[] = [];
    const emittedEntryIds = new Set<string>();
    for (const res of scored) {
      const chunk = chunkById.get(res.id);
      if (!chunk) continue;
      if (chunk.entryId) {
        if (emittedEntryIds.has(chunk.entryId)) continue;
        emittedEntryIds.add(chunk.entryId);
      }
      const best = pickBestSnippetLine(chunk.lines, parsedQuery);
      hits.push({
        path: chunk.path,
        kind: chunk.kind,
        topic: chunk.topic,
        ...(chunk.entryId ? { entryId: chunk.entryId } : {}),
        line: best.line,
        snippet: best.snippet,
        score: res.score,
      });
      if (hits.length >= limit) break;
    }

    return hits;
  }

  private appendArchivedEntriesUnlocked(
    canonicalTopic: string,
    archived: readonly TopicFileEntry[],
    monthStamp: string,
    reason: string,
    nowIso: string,
  ): string | undefined {
    if (archived.length === 0) return undefined;
    const archiveRel = topicToArchiveRelativeFile(canonicalTopic, monthStamp);
    const archiveAbs = assertInsideRoot(this.directory, join(this.directory, archiveRel));
    const prev = (this.readTextIfExists(archiveAbs) ?? `# Archive: ${canonicalTopic} (${monthStamp})`).trimEnd();
    const stamp = nowIso.slice(0, 16).replace("T", " ");
    const blocks = archived.map(e => {
      const pinTag = e.pinned ? " [pinned]" : "";
      const detailBlock = e.detail?.trim() ? `\n\n${e.detail.trim()}` : "";
      return `## ${e.id} (${e.date})${pinTag}\n${e.fact}${detailBlock}`;
    });
    const section = `\n\n<!-- archived ${stamp}Z | reason=${reason} | count=${archived.length} -->\n\n${blocks.join("\n\n")}\n`;
    safeDirectory(dirname(archiveAbs), true);
    atomicReplace(archiveAbs, `${prev}${section}`, "archive", this.beforeReplace);
    return archiveRel;
  }

  private refreshIndexesUnlocked(): void {
    const memRoot = join(this.directory, MEMORY_DIRNAME);
    if (!fs.existsSync(memRoot)) return;
    const topicsDir = join(memRoot, TOPICS_SUBDIR);
    const archiveDir = join(memRoot, ARCHIVE_SUBDIR);

    const topicRows: Array<{
      topic: string;
      dirKey: string;
      entryCount: number;
      charCount: number;
      updatedAt: string;
      preview: string;
    }> = [];
    const topicDirsMap = new Map<string, typeof topicRows>();

    if (fs.existsSync(topicsDir)) {
      for (const abs of this.walkMarkdownFiles(topicsDir, 5)) {
        const rel = toPosixRel(this.directory, abs);
        if (pathPosix.basename(rel) === MEMORY_INDEX_FILENAME) continue;
        const underTopics = rel.slice(`${MEMORY_DIRNAME}/${TOPICS_SUBDIR}/`.length);
        const topic = underTopics.replace(/\.md$/i, "");
        const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
        const parsed = parseTopicFileMarkdown(raw, topic);
        const latest = parsed.entries[parsed.entries.length - 1];
        const dirKey = pathPosix.dirname(underTopics);
        const row = {
          topic,
          dirKey: dirKey === "." ? "" : dirKey,
          entryCount: parsed.entries.length,
          charCount: raw.length,
          updatedAt: parsed.meta.updatedAt?.slice(0, 16).replace("T", " ") ?? "-",
          preview: latest ? latest.fact.slice(0, 80) : "(empty)",
        };
        topicRows.push(row);
        if (row.dirKey) {
          const list = topicDirsMap.get(row.dirKey) ?? [];
          list.push(row);
          topicDirsMap.set(row.dirKey, list);
        }
      }

      for (const [dirKey, rows] of topicDirsMap.entries()) {
        const subLines = [
          `# Topic Index: ${dirKey}`,
          "",
          "<!-- Auto-generated L1 topic index. -->",
          "",
          ...rows.map(r => `- \`${r.topic}\` (${r.entryCount} entries, ${r.charCount}/${MAX_MEMORY_FILE_CHARS} chars, updated ${r.updatedAt}): ${r.preview}`),
          "",
        ];
        this.writeIfChanged(join(topicsDir, dirKey, MEMORY_INDEX_FILENAME), subLines.join("\n"), "index");
      }
    }

    const archiveFiles = fs.existsSync(archiveDir)
      ? this.walkMarkdownFiles(archiveDir, 5).map(abs => toPosixRel(this.directory, abs))
      : [];

    const rootIndexLines = [
      "# Memory Index",
      "",
      "<!-- Auto-generated L1 progressive navigation index. -->",
      "",
      `## Topics (${topicRows.length})`,
      ...(topicRows.length > 0
        ? topicRows.map(r => `- \`${r.topic}\` (${r.entryCount} entries, ${r.charCount}/${MAX_MEMORY_FILE_CHARS} chars): ${r.preview}`)
        : ["- (none)"]),
      "",
      `## Archived History (${archiveFiles.length})`,
      ...(archiveFiles.length > 0
        ? archiveFiles.slice(-20).map(f => `- \`${f}\``)
        : ["- (none)"]),
      "",
    ];
    this.writeIfChanged(join(memRoot, MEMORY_INDEX_FILENAME), rootIndexLines.join("\n"), "index");
  }

  private reconcileUnlocked(maxFileChars?: number): ReconcileResult {
    const memRoot = join(this.directory, MEMORY_DIRNAME);
    const topicsDir = join(memRoot, TOPICS_SUBDIR);
    if (!fs.existsSync(topicsDir)) return { recoveredCount: 0, totalTopics: 0 };

    const memoryPath = join(this.directory, MEMORY_FILENAME);
    const candidates: Array<{ id: string; topic: string; fact: string; pinned?: boolean; detailFile: string }> = [];
    let totalTopics = 0;

    for (const abs of this.walkMarkdownFiles(topicsDir, 5)) {
      if (pathPosix.basename(abs) === MEMORY_INDEX_FILENAME) continue;
      totalTopics++;
      const rel = toPosixRel(this.directory, abs);
      const topic = rel.slice(`${MEMORY_DIRNAME}/${TOPICS_SUBDIR}/`.length).replace(/\.md$/i, "");
      const parsed = parseTopicFileMarkdown(utf8(boundedRead(abs, MAX_FILE_READ_BYTES)), topic);
      for (const entry of parsed.entries) {
        candidates.push({
          id: entry.id,
          topic,
          fact: entry.fact,
          pinned: entry.pinned,
          detailFile: rel,
        });
      }
    }

    const existingRaw = this.readTextIfExists(memoryPath) ?? MEMORY_SEED;
    const existingEntries = parseMemoryIndex(existingRaw);
    const knownIds = new Set(existingEntries.map(e => e.id));
    const missingLines: string[] = [];
    for (const entry of candidates) {
      if (knownIds.has(entry.id)) continue;
      knownIds.add(entry.id);
      missingLines.push(formatIndexLine(entry));
    }

    if (missingLines.length > 0) {
      const combined = `${existingRaw.trimEnd()}\n${missingLines.join("\n")}\n`;
      atomicReplace(memoryPath, fitMemoryIndexToBudget(combined, maxFileChars).markdown, "index", this.beforeReplace);
    }
    this.refreshIndexesUnlocked();
    return { recoveredCount: missingLines.length, totalTopics };
  }

  async add(input: AddMemoryInput, assertActive: () => void = () => {}): Promise<AddMemoryResult> {
    const fact = sanitizeSingleLineFact(input.fact);
    const detail = sanitizeDetailText(input.detail);
    checkSecrets(fact);
    if (detail) checkSecrets(detail);
    const topic = normalizeTopic(input.topic);
    const detailFile = topicToRelativeFile(topic);
    const detailPath = assertInsideRoot(this.directory, join(this.directory, detailFile));
    const memoryPath = join(this.directory, MEMORY_FILENAME);
    const nowIso = input.nowIso ?? new Date().toISOString();
    const dateStamp = nowIso.slice(0, 10);
    const monthStamp = nowIso.slice(0, 7);

    return this.mutate(assertActive, () => {
      const existingIndex = this.readTextIfExists(memoryPath) ?? MEMORY_SEED;
      const id = `mem_${randomBytes(4).toString("hex")}`;
      const existingRaw = this.readTextIfExists(detailPath);
      const existingDoc: ParsedTopicFile = existingRaw !== undefined
        ? parseTopicFileMarkdown(existingRaw, topic)
        : { meta: { topic, updatedAt: nowIso, archiveRefs: [] }, title: topic, entries: [] };

      existingDoc.meta.updatedAt = nowIso;
      existingDoc.entries.push({
        id,
        date: dateStamp,
        pinned: input.pinned === true,
        fact,
        ...(detail ? { detail } : {}),
      });

      const archiveRel = topicToArchiveRelativeFile(topic, monthStamp);
      const fitted = fitTopicDocToBudget(existingDoc, {
        maxChars: input.maxFileChars,
        triggerChars: input.compactTriggerChars,
        archiveRelIfRolled: archiveRel,
      });

      if (fitted.archived.length > 0) {
        this.appendArchivedEntriesUnlocked(topic, fitted.archived, monthStamp, "file-cap-rollover", nowIso);
      }

      assertActive();
      let publicationUncertain = false;
      try {
        safeDirectory(dirname(detailPath), true);
        atomicReplace(detailPath, fitted.markdown, "topic", this.beforeReplace);
      } catch (error) {
        if (!(error instanceof PublishedError)) throw error;
        publicationUncertain = true;
      }

      const archivedIds = new Set(fitted.archived.map(e => e.id));
      const filteredIndex = archivedIds.size > 0
        ? existingIndex.split(/\r?\n/).filter(l => {
            const m = l.match(MEMORY_INDEX_LINE_RE);
            return !m || !archivedIds.has(m[1]!);
          }).join("\n")
        : existingIndex;

      const line = formatIndexLine({ id, topic, fact, pinned: input.pinned === true, detailFile });
      const fittedIndex = fitMemoryIndexToBudget(`${filteredIndex.trimEnd()}\n${line}\n`, input.maxFileChars);

      let indexNeedsRepair = publicationUncertain;
      try {
        assertActive();
        atomicReplace(memoryPath, fittedIndex.markdown, "index", this.beforeReplace);
        this.refreshIndexesUnlocked();
      } catch {
        indexNeedsRepair = true;
      }

      return {
        entry: { id, topic, fact, ...(input.pinned === true ? { pinned: true } : {}), detailFile, rawLine: line },
        detailFile,
        archivedCount: fitted.archived.length,
        compactPending: fitted.compactPending,
        indexNeedsRepair,
      };
    });
  }

  async update(id: string, patch: UpdateMemoryInput, assertActive: () => void = () => {}): Promise<UpdateMemoryResult> {
    const needle = id.trim();
    if (!needle) return { ok: false, reason: "not_found" };
    const nextFact = patch.fact !== undefined ? sanitizeSingleLineFact(patch.fact) : undefined;
    const nextDetail = patch.detail !== undefined ? sanitizeDetailText(patch.detail) : undefined;
    if (nextFact) checkSecrets(nextFact);
    if (nextDetail) checkSecrets(nextDetail);
    const nowIso = patch.nowIso ?? new Date().toISOString();
    const monthStamp = nowIso.slice(0, 7);

    return this.mutate(assertActive, () => {
      const memoryPath = join(this.directory, MEMORY_FILENAME);
      const indexRaw = this.readTextIfExists(memoryPath) ?? "";
      const indexEntries = parseMemoryIndex(indexRaw);
      const indexMatch = indexEntries.find(e => e.id === needle);

      let targetTopic = indexMatch?.topic;
      let targetAbs: string | undefined;
      if (targetTopic) {
        const rel = topicToRelativeFile(targetTopic);
        const abs = assertInsideRoot(this.directory, join(this.directory, rel));
        if (safeFile(abs)) targetAbs = abs;
      }
      if (!targetAbs) {
        const topicsDir = join(this.directory, MEMORY_DIRNAME, TOPICS_SUBDIR);
        if (fs.existsSync(topicsDir)) {
          for (const abs of this.walkMarkdownFiles(topicsDir, 5)) {
            if (pathPosix.basename(abs) === MEMORY_INDEX_FILENAME) continue;
            const raw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
            if (!raw.includes(`## ${needle} (`)) continue;
            targetAbs = abs;
            const rel = toPosixRel(this.directory, abs);
            targetTopic = rel.slice(`${MEMORY_DIRNAME}/${TOPICS_SUBDIR}/`.length).replace(/\.md$/i, "");
            break;
          }
        }
      }

      if (!targetTopic) return { ok: false as const, reason: "not_found" as const };
      const relPath = topicToRelativeFile(targetTopic);
      const absPath = targetAbs ?? assertInsideRoot(this.directory, join(this.directory, relPath));
      const existingRaw = this.readTextIfExists(absPath);
      const doc: ParsedTopicFile = existingRaw !== undefined
        ? parseTopicFileMarkdown(existingRaw, targetTopic)
        : { meta: { topic: targetTopic, archiveRefs: [] }, title: targetTopic, entries: [] };

      let topicEntry = doc.entries.find(e => e.id === needle);
      if (!topicEntry && indexMatch) {
        topicEntry = { id: indexMatch.id, date: nowIso.slice(0, 10), pinned: Boolean(indexMatch.pinned), fact: indexMatch.fact };
        doc.entries.push(topicEntry);
      }
      if (!topicEntry) return { ok: false as const, reason: "not_found" as const };

      if (nextFact !== undefined) topicEntry.fact = nextFact;
      if (patch.detail !== undefined) {
        if (nextDetail) topicEntry.detail = nextDetail;
        else delete topicEntry.detail;
      }
      if (patch.pinned !== undefined) topicEntry.pinned = patch.pinned;
      doc.meta.updatedAt = nowIso;

      const archiveRel = topicToArchiveRelativeFile(targetTopic, monthStamp);
      const fitted = fitTopicDocToBudget(doc, { maxChars: patch.maxFileChars, archiveRelIfRolled: archiveRel });
      if (fitted.archived.length > 0) {
        this.appendArchivedEntriesUnlocked(targetTopic, fitted.archived, monthStamp, "file-cap-rollover", nowIso);
      }

      assertActive();
      let publicationUncertain = false;
      try {
        safeDirectory(dirname(absPath), true);
        atomicReplace(absPath, fitted.markdown, "topic", this.beforeReplace);
      } catch (error) {
        if (!(error instanceof PublishedError)) throw error;
        publicationUncertain = true;
      }

      const updatedLine = formatIndexLine({
        id: topicEntry.id,
        topic: targetTopic,
        fact: topicEntry.fact,
        pinned: topicEntry.pinned,
        detailFile: relPath,
      });

      let indexNeedsRepair = publicationUncertain;
      try {
        assertActive();
        if (indexRaw) {
          const archivedIds = new Set(fitted.archived.map(e => e.id));
          const targetEvicted = archivedIds.has(needle);
          let replaced = false;
          const lines = indexRaw
            .split(/\r?\n/)
            .filter(line => {
              const m = line.match(MEMORY_INDEX_LINE_RE);
              return !m || !archivedIds.has(m[1]!);
            })
            .map(line => {
              const m = line.match(MEMORY_INDEX_LINE_RE);
              if (m && m[1] === needle) {
                replaced = true;
                return updatedLine;
              }
              return line;
            });
          const nextRaw = replaced || targetEvicted
            ? `${lines.join("\n").trimEnd()}\n`
            : `${lines.join("\n").trimEnd()}\n${updatedLine}\n`;
          atomicReplace(memoryPath, fitMemoryIndexToBudget(nextRaw, patch.maxFileChars).markdown, "index", this.beforeReplace);
        }
        this.refreshIndexesUnlocked();
      } catch {
        indexNeedsRepair = true;
      }

      return {
        ok: true as const,
        entry: { id: topicEntry.id, topic: targetTopic, fact: topicEntry.fact, ...(topicEntry.pinned ? { pinned: true } : {}), detailFile: relPath, rawLine: updatedLine },
        detailFile: relPath,
        indexNeedsRepair,
      };
    });
  }

  async forget(idOrQuery: string, assertActive: () => void = () => {}): Promise<ForgetMemoryResult> {
    const needle = idOrQuery.trim();
    if (!needle) return { ok: false, reason: "not_found" };
    const memoryPath = join(this.directory, MEMORY_FILENAME);

    return this.mutate(assertActive, () => {
      const raw = this.readTextIfExists(memoryPath) ?? "";
      const entries = parseMemoryIndex(raw);
      let target = entries.find(e => e.id === needle);
      if (!target) {
        const lowered = needle.toLowerCase();
        const matches = entries.filter(e =>
          e.id.toLowerCase().includes(lowered) || e.fact.toLowerCase().includes(lowered),
        );
        if (matches.length > 1) return { ok: false as const, reason: "ambiguous" as const, matches };
        target = matches[0];
      }

      if (!target && /^mem_[a-f0-9]+$/i.test(needle)) {
        const topicsDir = join(this.directory, MEMORY_DIRNAME, TOPICS_SUBDIR);
        if (fs.existsSync(topicsDir)) {
          for (const abs of this.walkMarkdownFiles(topicsDir, 5)) {
            if (pathPosix.basename(abs) === MEMORY_INDEX_FILENAME) continue;
            const fileRaw = utf8(boundedRead(abs, MAX_FILE_READ_BYTES));
            if (!fileRaw.includes(`## ${needle} (`)) continue;
            const rel = toPosixRel(this.directory, abs);
            const topic = rel.slice(`${MEMORY_DIRNAME}/${TOPICS_SUBDIR}/`.length).replace(/\.md$/i, "");
            const parsed = parseTopicFileMarkdown(fileRaw, topic);
            const found = parsed.entries.find(e => e.id === needle);
            if (found) {
              target = {
                id: found.id,
                topic,
                fact: found.fact,
                ...(found.pinned ? { pinned: true } : {}),
                detailFile: rel,
                rawLine: formatIndexLine({ id: found.id, topic, fact: found.fact, pinned: found.pinned, detailFile: rel }),
              };
              break;
            }
          }
        }
      }

      if (!target) return { ok: false as const, reason: "not_found" as const };

      // Remove from topic file first so forgotten facts cannot resurface.
      const topicAbs = assertInsideRoot(this.directory, join(this.directory, topicToRelativeFile(target.topic)));
      const topicRaw = this.readTextIfExists(topicAbs);
      if (topicRaw !== undefined) {
        const doc = parseTopicFileMarkdown(topicRaw, target.topic);
        const nextEntries = doc.entries.filter(e => e.id !== target!.id);
        if (nextEntries.length !== doc.entries.length) {
          doc.entries = nextEntries;
          doc.meta.updatedAt = new Date().toISOString();
          const fitted = fitTopicDocToBudget(doc, { clearCompactPending: doc.entries.length === 0 });
          atomicReplace(topicAbs, fitted.markdown, "topic", this.beforeReplace);
        }
      }

      let indexNeedsRepair = false;
      try {
        assertActive();
        if (raw) {
          let removedOnce = false;
          const kept = raw.split(/\r?\n/).filter(line => {
            if (!removedOnce && line === target!.rawLine) {
              removedOnce = true;
              return false;
            }
            return true;
          });
          if (removedOnce) {
            atomicReplace(memoryPath, `${kept.join("\n").trimEnd()}\n`, "index", this.beforeReplace);
          }
        }
        this.refreshIndexesUnlocked();
      } catch {
        indexNeedsRepair = true;
      }

      return { ok: true as const, removed: target, indexNeedsRepair };
    });
  }

  /** Deterministic compaction (dedup identical facts + enforce <= 10,000 chars via archive rollover). */
  async compact(
    topic?: string,
    opts: { maxFileChars?: number; compactTriggerChars?: number; nowIso?: string } = {},
    assertActive: () => void = () => {},
  ): Promise<CompactTopicResult[]> {
    const nowIso = opts.nowIso ?? new Date().toISOString();
    const monthStamp = nowIso.slice(0, 7);
    const memoryPath = join(this.directory, MEMORY_FILENAME);

    return this.mutate(assertActive, () => {
      const topicsToCompact: string[] = [];
      if (topic?.trim()) {
        topicsToCompact.push(normalizeTopic(topic));
      } else {
        for (const node of this.tree({ includeArchive: false })) {
          topicsToCompact.push(node.topic);
        }
      }

      const results: CompactTopicResult[] = [];
      const droppedIds = new Set<string>();

      for (const canonical of topicsToCompact) {
        const relPath = topicToRelativeFile(canonical);
        const absPath = assertInsideRoot(this.directory, join(this.directory, relPath));
        const beforeRaw = this.readTextIfExists(absPath);
        if (beforeRaw === undefined) continue;

        const doc = parseTopicFileMarkdown(beforeRaw, canonical);
        const beforeCount = doc.entries.length;
        const dedupMap = new Map<string, TopicFileEntry>();
        const droppedForArchive: TopicFileEntry[] = [];

        for (const entry of doc.entries) {
          const key = entry.fact.replace(/\s+/g, " ").trim().toLowerCase();
          const prev = dedupMap.get(key);
          if (prev) {
            const keepPrev = prev.pinned && !entry.pinned;
            if (keepPrev) {
              droppedIds.add(entry.id);
              droppedForArchive.push(entry);
            } else {
              droppedIds.add(prev.id);
              droppedForArchive.push(prev);
              dedupMap.set(key, entry);
            }
          } else {
            dedupMap.set(key, entry);
          }
        }

        doc.entries = [...dedupMap.values()];
        doc.meta.updatedAt = nowIso;
        const archiveRel = topicToArchiveRelativeFile(canonical, monthStamp);
        const fitted = fitTopicDocToBudget(doc, {
          maxChars: opts.maxFileChars,
          triggerChars: opts.compactTriggerChars,
          archiveRelIfRolled: archiveRel,
          clearCompactPending: true,
        });

        const totalArchived = [...droppedForArchive, ...fitted.archived];
        let archiveRelPath: string | undefined;
        if (totalArchived.length > 0) {
          archiveRelPath = this.appendArchivedEntriesUnlocked(canonical, totalArchived, monthStamp, "deterministic-compact", nowIso);
          for (const a of fitted.archived) droppedIds.add(a.id);
        }
        atomicReplace(absPath, fitted.markdown, "topic", this.beforeReplace);
        results.push({
          topic: canonical,
          relPath,
          beforeEntries: beforeCount,
          afterEntries: fitted.doc.entries.length,
          archivedEntries: totalArchived.length,
          beforeChars: beforeRaw.length,
          afterChars: fitted.markdown.length,
          ...(archiveRelPath ? { archiveRelPath } : {}),
        });
      }

      const existingIndex = this.readTextIfExists(memoryPath);
      if (existingIndex && droppedIds.size > 0) {
        const keptLines = existingIndex.split(/\r?\n/).filter(line => {
          const m = line.match(MEMORY_INDEX_LINE_RE);
          return !m || !droppedIds.has(m[1]!);
        });
        atomicReplace(memoryPath, fitMemoryIndexToBudget(`${keptLines.join("\n").trimEnd()}\n`, opts.maxFileChars).markdown, "index", this.beforeReplace);
      }
      this.reconcileUnlocked(opts.maxFileChars);
      return results;
    });
  }

  /** Rebuild/repair `MEMORY.md` and `memory/INDEX.md` from all L2 topic files. */
  async reconcile(assertActive: () => void = () => {}): Promise<ReconcileResult> {
    return this.mutate(assertActive, () => this.reconcileUnlocked());
  }

  private async mutate<T>(assertActive: () => void, operation: () => T): Promise<T> {
    return withFileMutationQueue(this.directory, () => withLock(this.directory, () => {
      assertActive();
      if (!readEnabled(this.agentDir)) {
        fail("disabled", "Memory is disabled; read/search remain available, but mutations are rejected.");
      }
      return operation();
    }, assertActive));
  }
}
