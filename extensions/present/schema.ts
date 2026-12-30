import { Type, type Static } from "typebox";
import {
  integerString,
  parseControls,
  sentinelString,
  type ControlSpec,
  type Sentinel,
} from "../shared/tool-arguments.ts";

export const DEFAULT_TEXT_LINES = 200;
export const MAX_TEXT_LINES = 1000;
export const MAX_TEXT_BYTES = 128 * 1024;
export const MAX_LINE_COUNT_SCAN_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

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
  limitSentinel?: Sentinel;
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
    title: sentinelString('Optional short display title shown in the card header, or "null" when omitted.'),
    caption: sentinelString('Optional brief note shown to the user alongside the file, or "null" when omitted.'),
    offset: integerString(
      ["null"],
      '1-indexed start line as a positive integer string for text, code, or Markdown files; "null" for images or from line 1.',
    ),
    limit: integerString(
      ["default"],
      `Maximum number of lines to display as a positive integer string for text, code, or Markdown files ("default" uses ${DEFAULT_TEXT_LINES}, capped at ${MAX_TEXT_LINES}); "null" for images.`,
    ),
  },
  { additionalProperties: false },
);

export type PresentFileSchemaInput = Static<typeof PresentFileSchema>;

const PRESENT_FILE_FIELDS = ["path", "title", "caption", "offset", "limit"] as const;

const PRESENT_FILE_CONTROLS: Readonly<Record<string, ControlSpec>> = {
  title: { kind: "nullable" },
  caption: { kind: "nullable" },
  offset: { kind: "nullable", integer: { min: 1 } },
  limit: { kind: "defaultable", integer: { min: 1 } },
};

function parseControlText(value: unknown, field: "title" | "caption"): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(`\`${field}\` must be a string or "null".`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`\`${field}\` is empty; use "null" when it has no value.`);
  }
  return trimmed;
}

export function parsePresentFileArguments(input: unknown): PresentFileArgs {
  const parsed = parseControls(input, PRESENT_FILE_FIELDS, PRESENT_FILE_CONTROLS);
  const values = parsed.values;
  if (typeof values.path !== "string" || values.path.trim().length === 0) {
    throw new Error("`path` must be a non-empty file path string.");
  }
  const title = parseControlText(values.title, "title");
  const caption = parseControlText(values.caption, "caption");
  const offset = values.offset as number | undefined;
  const limit = values.limit as number | undefined;
  const limitSentinel = parsed.sentinels.limit;
  return {
    path: values.path.trim(),
    ...(title !== undefined ? { title } : {}),
    ...(caption !== undefined ? { caption } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(limitSentinel !== undefined ? { limitSentinel } : {}),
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
