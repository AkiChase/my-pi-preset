import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { detectSupportedImageMimeTypeFromFile, getLanguageFromPath } from "@earendil-works/pi-coding-agent";
import { getImageDimensions, type ImageDimensions } from "@earendil-works/pi-tui";
import {
  formatBytes,
  MAX_IMAGE_BYTES,
  MAX_LINE_COUNT_SCAN_BYTES,
  MAX_TEXT_LINES,
  type PresentFileArgs,
  type PresentFileDetails,
} from "./schema.ts";

const BINARY_SNIFF_BYTES = 8 * 1024;
const IMAGE_HEADER_SNIFF_BYTES = 256 * 1024;
const SCAN_CHUNK_BYTES = 64 * 1024;

export interface InspectOperations {
  stat?: typeof stat;
  detectImageMimeType?: (filePath: string) => Promise<string | null>;
}

export interface InspectResult {
  details: PresentFileDetails;
  summaryText: string;
}

export function expandTilde(inputPath: string): string {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return resolve(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function resolveInputPath(rawPath: string, cwd: string): string {
  const expanded = expandTilde(rawPath.trim());
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

export function displayPathFor(rawPath: string, resolvedPath: string, cwd: string): string {
  const rel = relative(cwd, resolvedPath);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.split(sep).join("/");
  }
  return rawPath.trim();
}

export function isMarkdownPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ext === ".md" || ext === ".markdown";
}

export function hasBinaryBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

async function readPrefix(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function sniffImageDimensions(filePath: string, mimeType: string, fileBytes: number): Promise<ImageDimensions | null> {
  if (fileBytes === 0) return null;
  const firstReadSize = Math.min(fileBytes, IMAGE_HEADER_SNIFF_BYTES);
  const head = await readPrefix(filePath, firstReadSize);
  const dims = getImageDimensions(head.toString("base64"), mimeType);
  if (dims || firstReadSize >= fileBytes) return dims;
  const full = await readPrefix(filePath, fileBytes);
  return getImageDimensions(full.toString("base64"), mimeType);
}

async function countLinesBounded(filePath: string, fileBytes: number): Promise<{ binary: boolean; totalLines?: number }> {
  if (fileBytes === 0) return { binary: false, totalLines: 0 };
  const handle = await open(filePath, "r");
  try {
    const firstSize = Math.min(fileBytes, BINARY_SNIFF_BYTES);
    const head = Buffer.allocUnsafe(firstSize);
    const firstRead = await handle.read(head, 0, firstSize, 0);
    const firstSlice = head.subarray(0, firstRead.bytesRead);
    if (hasBinaryBytes(firstSlice)) return { binary: true };
    if (fileBytes > MAX_LINE_COUNT_SCAN_BYTES) return { binary: false, totalLines: undefined };

    let newlines = 0;
    let lastByte = firstSlice.length > 0 ? firstSlice[firstSlice.length - 1] : 0;
    for (let i = 0; i < firstSlice.length; i++) {
      if (firstSlice[i] === 0x0a) newlines++;
    }

    let position = firstRead.bytesRead;
    const chunk = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
    while (position < fileBytes) {
      const { bytesRead } = await handle.read(chunk, 0, SCAN_CHUNK_BYTES, position);
      if (bytesRead === 0) break;
      for (let i = 0; i < bytesRead; i++) {
        if (chunk[i] === 0x0a) newlines++;
      }
      lastByte = chunk[bytesRead - 1]!;
      position += bytesRead;
    }

    const totalLines = lastByte === 0x0a ? newlines : newlines + 1;
    return { binary: false, totalLines };
  } finally {
    await handle.close();
  }
}

export async function inspectPresentFile(
  args: PresentFileArgs,
  cwd: string,
  ops: InspectOperations = {},
): Promise<InspectResult> {
  const statFn = ops.stat ?? stat;
  const detectMime = ops.detectImageMimeType ?? detectSupportedImageMimeTypeFromFile;
  const resolvedPath = resolveInputPath(args.path, cwd);

  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await statFn(resolvedPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    throw new Error(code === "ENOENT" ? `File not found: ${args.path}` : `Cannot access file: ${args.path} (${(err as Error).message})`);
  }

  if (!info.isFile()) {
    throw new Error(`Not a regular file: ${args.path}`);
  }

  const displayPath = displayPathFor(args.path, resolvedPath, cwd);
  const imageMime = await detectMime(resolvedPath);

  if (imageMime) {
    if (args.offset !== undefined || args.limit !== undefined || args.limitSentinel === "default") {
      throw new Error('`offset` and `limit` are only supported for text, code, and Markdown files, not images; set both to "null".');
    }
    if (info.size > MAX_IMAGE_BYTES) {
      throw new Error(`Image file exceeds the ${formatBytes(MAX_IMAGE_BYTES)} display limit (${formatBytes(info.size)}): ${displayPath}`);
    }
    const dims = await sniffImageDimensions(resolvedPath, imageMime, info.size);
    const details: PresentFileDetails = {
      version: 1,
      path: displayPath,
      resolvedPath,
      kind: "image",
      ...(args.title ? { title: args.title } : {}),
      ...(args.caption ? { caption: args.caption } : {}),
      mimeType: imageMime,
      ...(dims ? { widthPx: dims.widthPx, heightPx: dims.heightPx } : {}),
      fileBytes: info.size,
    };
    const dimText = dims ? `${dims.widthPx}x${dims.heightPx}, ` : "";
    return {
      details,
      summaryText: `Presented image to user: ${displayPath} (${dimText}${formatBytes(info.size)}).`,
    };
  }

  const scan = await countLinesBounded(resolvedPath, info.size);
  if (scan.binary) {
    throw new Error(`Cannot present binary file: ${displayPath}. Only images, Markdown, code, and plain text files are supported.`);
  }

  const effectiveLimit = args.limit !== undefined ? Math.min(args.limit, MAX_TEXT_LINES) : undefined;
  if (scan.totalLines !== undefined && args.offset !== undefined && scan.totalLines > 0 && args.offset > scan.totalLines) {
    throw new Error(`Line offset ${args.offset} exceeds file length (${scan.totalLines} lines): ${displayPath}`);
  }

  const markdown = isMarkdownPath(resolvedPath);
  const language = markdown ? undefined : getLanguageFromPath(resolvedPath);
  const kind = markdown ? "markdown" : language ? "code" : "text";

  const details: PresentFileDetails = {
    version: 1,
    path: displayPath,
    resolvedPath,
    kind,
    ...(args.title ? { title: args.title } : {}),
    ...(args.caption ? { caption: args.caption } : {}),
    ...(language ? { language } : {}),
    fileBytes: info.size,
    ...(scan.totalLines !== undefined ? { totalLines: scan.totalLines } : {}),
    ...(args.offset !== undefined ? { offset: args.offset } : {}),
    ...(effectiveLimit !== undefined ? { limit: effectiveLimit } : {}),
  };

  const parts: string[] = [];
  if (details.offset !== undefined || details.limit !== undefined) {
    const start = details.offset ?? 1;
    const count = details.limit ?? undefined;
    parts.push(count !== undefined ? `lines ${start}-${start + count - 1}` : `from line ${start}`);
  } else if (details.totalLines !== undefined) {
    parts.push(`${details.totalLines} ${details.totalLines === 1 ? "line" : "lines"}`);
  }
  parts.push(formatBytes(info.size));
  const kindLabel = kind === "code" && language ? `${language} code` : kind;

  return {
    details,
    summaryText: `Presented ${kindLabel} to user: ${displayPath} (${parts.join(", ")}).`,
  };
}
