import { Type, type Static } from "typebox";

export const DEFAULT_TEXT_LINES = 200;
export const MAX_TEXT_LINES = 1000;
export const MAX_TEXT_BYTES = 128 * 1024;
export const MAX_LINE_COUNT_SCAN_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export const COMPACT_IMAGE_WIDTH_CELLS = 60;
export const COMPACT_IMAGE_HEIGHT_CELLS = 30;
export const FIT_IMAGE_HEIGHT_CELLS = 60;
export const IMAGE_RESIZE_MAX_PX = 1600;
export const IMAGE_RESIZE_MAX_BYTES = 1536 * 1024;

export type PresentFileKind = "image" | "markdown" | "code" | "text";

export interface PresentFileArgs {
  path: string;
  title?: string;
  caption?: string;
  offset?: number;
  limit?: number;
}

export interface PresentFileDetails {
  version: 1;
  path: string;
  resolvedPath: string;
  kind: PresentFileKind;
  title?: string;
  caption?: string;
  mimeType?: string;
  widthPx?: number;
  heightPx?: number;
  language?: string;
  fileBytes: number;
  totalLines?: number;
  offset?: number;
  limit?: number;
}

export const PresentFileSchema = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "Path to the local file to display (relative to cwd, absolute, or ~/...).",
    }),
    title: Type.Optional(
      Type.String({
        description: "Optional short display title shown in the card header.",
      }),
    ),
    caption: Type.Optional(
      Type.String({
        description: "Optional brief note shown to the user alongside the file.",
      }),
    ),
    offset: Type.Optional(
      Type.Number({
        multipleOf: 1,
        minimum: 1,
        description: "1-indexed start line for text, code, or Markdown files. Do not pass for images.",
      }),
    ),
    limit: Type.Optional(
      Type.Number({
        multipleOf: 1,
        minimum: 1,
        description: `Maximum number of lines to display for text, code, or Markdown files (default ${DEFAULT_TEXT_LINES}, capped at ${MAX_TEXT_LINES}). Do not pass for images.`,
      }),
    ),
  },
  { additionalProperties: false },
);

export type PresentFileSchemaInput = Static<typeof PresentFileSchema>;

const ALLOWED_KEYS = new Set(["path", "title", "caption", "offset", "limit"]);

function parsePositiveInteger(value: unknown, field: "offset" | "limit"): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`\`${field}\` must be a positive integer (>= 1).`);
  }
  return value;
}

function parseOptionalText(value: unknown, field: "title" | "caption"): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(`\`${field}\` must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parsePresentFileArguments(input: unknown): PresentFileArgs {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Arguments must be an object.");
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Unknown argument: \`${key}\`.`);
    }
  }
  if (typeof record.path !== "string" || record.path.trim().length === 0) {
    throw new Error("`path` must be a non-empty file path string.");
  }
  return {
    path: record.path.trim(),
    title: parseOptionalText(record.title, "title"),
    caption: parseOptionalText(record.caption, "caption"),
    offset: parsePositiveInteger(record.offset, "offset"),
    limit: parsePositiveInteger(record.limit, "limit"),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatLineRange(offset?: number, limit?: number): string {
  if (offset === undefined && limit === undefined) return "";
  const start = offset ?? 1;
  if (limit === undefined) return `:${start}`;
  const end = start + Math.max(1, limit) - 1;
  return start === end ? `:${start}` : `:${start}-${end}`;
}
