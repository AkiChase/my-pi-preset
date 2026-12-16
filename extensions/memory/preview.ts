import { stripTerminalSequences } from "@earendil-works/pi-tui";
import * as fs from "node:fs";
import { join } from "node:path";
import { MAX_FILE_READ_BYTES, MEMORY_DIRNAME, ARCHIVE_SUBDIR, normalizeTopic, parseTopicFileMarkdown, topicToRelativeFile } from "./layout.ts";
import { assertInsideRoot, openRead, utf8 } from "./paths.ts";
import { MemoryError, checkSecrets } from "./policy.ts";
import type { MemoryStore, MemoryTopicDetail } from "./store.ts";

export type TopicDetailPreview = MemoryTopicDetail & { warning?: string };

/** Bounded detail read for TUI/command viewing. Falls back to a truncated preview if an external edit exceeded the read ceiling. */
export function readTopicPreview(store: MemoryStore, topicOrPath: string): TopicDetailPreview {
  try {
    const detail = store.get(topicOrPath, { includeArchive: true });
    if (!detail) throw new MemoryError("missing", `Memory topic not found: ${topicOrPath}`);
    return detail;
  } catch (error) {
    if (!(error instanceof MemoryError) || error.code !== "size") throw error;
  }

  const trimmed = topicOrPath.trim().replace(/\\+/g, "/").replace(/^\/+/, "");
  const withoutMem = trimmed.startsWith(`${MEMORY_DIRNAME}/`) ? trimmed.slice(MEMORY_DIRNAME.length + 1) : trimmed;
  const isArchive = withoutMem.startsWith(`${ARCHIVE_SUBDIR}/`);
  const rel = isArchive
    ? `${MEMORY_DIRNAME}/${withoutMem.endsWith(".md") ? withoutMem : `${withoutMem}.md`}`
    : topicToRelativeFile(normalizeTopic(withoutMem));
  const abs = assertInsideRoot(store.directory, join(store.directory, rel));
  const fd = openRead(abs);
  let buffer: Buffer;
  try {
    const bytes = Buffer.alloc(MAX_FILE_READ_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    buffer = bytes.subarray(0, Math.min(length, MAX_FILE_READ_BYTES));
  } finally {
    fs.closeSync(fd);
  }

  // Trim only an incomplete trailing UTF-8 sequence.
  let trim = 0;
  let start = buffer.length - 1;
  while (start >= 0 && buffer[start]! >= 0x80 && buffer[start]! <= 0xbf && buffer.length - start <= 3) start--;
  const lead = buffer[start]!;
  const expected = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 1;
  if (expected > buffer.length - start) trim = buffer.length - start;

  const text = utf8(buffer.subarray(0, buffer.length - trim));
  checkSecrets(text);
  const topic = isArchive ? withoutMem.replace(/\.md$/i, "") : normalizeTopic(withoutMem);
  const parsed = parseTopicFileMarkdown(text, topic);
  return {
    path: rel,
    kind: isArchive ? "archive" : "topic",
    topic,
    title: parsed.title,
    charCount: text.length,
    content: text,
    entries: parsed.entries,
    archiveFiles: parsed.meta.archiveRefs,
    warning: "Truncated preview: file exceeds read budget; read-only. Repair or compact the file.",
  };
}

/** Sanitize external data before SDK styling, leaving stored files untouched. */
export function displayText(text: string): string {
  return stripTerminalSequences(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

export function commandDiagnostic(error: unknown): string {
  if (error instanceof MemoryError) return displayText(error.message);
  if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
    return "Memory project directory or file is missing. Refresh after restoring the private memory path.";
  }
  return "Memory operation failed due to a filesystem or permission error. Inspect the private agent directory.";
}
