import { open, readFile, stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { getImageDimensions } from "@earendil-works/pi-tui";
import { hasBinaryBytes } from "./inspect.ts";
import {
  DEFAULT_TEXT_LINES,
  formatBytes,
  IMAGE_RESIZE_MAX_BYTES,
  IMAGE_RESIZE_MAX_PX,
  MAX_IMAGE_BYTES,
  MAX_TEXT_BYTES,
  MAX_TEXT_LINES,
  type PresentFileDetails,
} from "./schema.ts";

const READ_CHUNK_BYTES = 64 * 1024;

export interface LoadedImagePreview {
  kind: "image";
  base64: string;
  mimeType: string;
  widthPx?: number;
  heightPx?: number;
  wasResized: boolean;
}

export interface LoadedTextPreview {
  kind: "markdown" | "code" | "text";
  lines: string[];
  startLine: number;
  totalLines?: number;
  truncatedByLines: boolean;
  truncatedByBytes: boolean;
  language?: string;
  empty: boolean;
}

export type LoadedPreview = LoadedImagePreview | LoadedTextPreview;

export interface LoadPreviewOptions {
  resize?: typeof resizeImage;
  maxTextBytes?: number;
  defaultTextLines?: number;
  maxTextLines?: number;
}

async function loadImagePreview(details: PresentFileDetails, options: LoadPreviewOptions): Promise<LoadedImagePreview> {
  const info = await stat(details.resolvedPath);
  if (!info.isFile()) {
    throw new Error(`Not a regular file: ${details.path}`);
  }
  if (info.size > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds ${formatBytes(MAX_IMAGE_BYTES)} limit (${formatBytes(info.size)}).`);
  }

  const rawBuffer = await readFile(details.resolvedPath);
  const mimeType = details.mimeType ?? "image/png";
  const rawBase64 = rawBuffer.toString("base64");
  const rawDims = getImageDimensions(rawBase64, mimeType) ?? (
    details.widthPx && details.heightPx ? { widthPx: details.widthPx, heightPx: details.heightPx } : null
  );

  const needsResize =
    rawBuffer.length > IMAGE_RESIZE_MAX_BYTES ||
    (rawDims !== null && (rawDims.widthPx > IMAGE_RESIZE_MAX_PX || rawDims.heightPx > IMAGE_RESIZE_MAX_PX));

  if (needsResize) {
    const resizeFn = options.resize ?? resizeImage;
    try {
      const resized = await resizeFn(new Uint8Array(rawBuffer), mimeType, {
        maxWidth: IMAGE_RESIZE_MAX_PX,
        maxHeight: IMAGE_RESIZE_MAX_PX,
        maxBytes: IMAGE_RESIZE_MAX_BYTES,
      });
      if (resized) {
        return {
          kind: "image",
          base64: resized.data,
          mimeType: resized.mimeType,
          widthPx: resized.width,
          heightPx: resized.height,
          wasResized: resized.wasResized,
        };
      }
    } catch {
      // Fall back to original bytes when optional resizing fails.
    }
  }

  return {
    kind: "image",
    base64: rawBase64,
    mimeType,
    widthPx: rawDims?.widthPx,
    heightPx: rawDims?.heightPx,
    wasResized: false,
  };
}

function truncateUtf8Prefix(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // Back off continuation bytes (10xxxxxx) so multi-byte UTF-8 sequences are not split.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

async function loadTextPreview(details: PresentFileDetails, options: LoadPreviewOptions): Promise<LoadedTextPreview> {
  const info = await stat(details.resolvedPath);
  if (!info.isFile()) {
    throw new Error(`Not a regular file: ${details.path}`);
  }

  const startLine = details.offset ?? 1;
  const maxLines = Math.min(
    details.limit ?? (options.defaultTextLines ?? DEFAULT_TEXT_LINES),
    options.maxTextLines ?? MAX_TEXT_LINES,
  );
  const maxBytes = options.maxTextBytes ?? MAX_TEXT_BYTES;

  if (info.size === 0) {
    return {
      kind: details.kind as "markdown" | "code" | "text",
      lines: [],
      startLine,
      totalLines: 0,
      truncatedByLines: false,
      truncatedByBytes: false,
      language: details.language,
      empty: true,
    };
  }

  const handle = await open(details.resolvedPath, "r");
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const lines: string[] = [];
    let currentLine = 1;
    let collectedBytes = 0;
    let truncatedByLines = false;
    let truncatedByBytes = false;
    let checkedBinary = false;
    let carry = "";
    let position = 0;
    const decoder = new StringDecoder("utf8");

    const pushLine = (rawLine: string): boolean => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (currentLine < startLine) {
        currentLine++;
        return true;
      }
      if (lines.length >= maxLines) {
        truncatedByLines = true;
        return false;
      }
      const lineBytes = Buffer.byteLength(line, "utf8") + (lines.length > 0 ? 1 : 0);
      if (collectedBytes + lineBytes > maxBytes) {
        if (lines.length === 0) {
          // Always include a bounded prefix of the first line so single-line minified files stay visible.
          const slice = truncateUtf8Prefix(line, maxBytes);
          lines.push(slice);
          collectedBytes = Buffer.byteLength(slice, "utf8");
        }
        truncatedByBytes = true;
        return false;
      }
      lines.push(line);
      collectedBytes += lineBytes;
      currentLine++;
      return true;
    };

    let stop = false;
    while (position < info.size && !stop) {
      const toRead = Math.min(READ_CHUNK_BYTES, info.size - position);
      const { bytesRead } = await handle.read(chunk, 0, toRead, position);
      if (bytesRead === 0) break;
      const slice = chunk.subarray(0, bytesRead);
      if (!checkedBinary) {
        checkedBinary = true;
        if (hasBinaryBytes(slice.subarray(0, Math.min(slice.length, 8 * 1024)))) {
          throw new Error(`File appears to be binary: ${details.path}`);
        }
      }
      position += bytesRead;

      const text = carry + decoder.write(slice);
      let startIdx = 0;
      while (true) {
        const nlIdx = text.indexOf("\n", startIdx);
        if (nlIdx === -1) break;
        const segment = text.slice(startIdx, nlIdx);
        startIdx = nlIdx + 1;
        if (!pushLine(segment)) {
          stop = true;
          break;
        }
      }
      carry = stop ? "" : text.slice(startIdx);
      if (!stop && lines.length >= maxLines && position < info.size) {
        truncatedByLines = true;
        stop = true;
      }
    }

    if (!stop) {
      const remainder = carry + decoder.end();
      if (remainder.length > 0) {
        pushLine(remainder);
      }
    }

    return {
      kind: details.kind as "markdown" | "code" | "text",
      lines,
      startLine,
      totalLines: details.totalLines,
      truncatedByLines,
      truncatedByBytes,
      language: details.language,
      empty: lines.length === 0 && !truncatedByBytes && !truncatedByLines,
    };
  } finally {
    await handle.close();
  }
}

export async function loadPresentPreview(
  details: PresentFileDetails,
  options: LoadPreviewOptions = {},
): Promise<LoadedPreview> {
  if (details.kind === "image") {
    return loadImagePreview(details, options);
  }
  return loadTextPreview(details, options);
}
