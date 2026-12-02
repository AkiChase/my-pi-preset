import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TraceData } from "../response-trace/records.ts";
import { ttlFor } from "../shared/cache-stats/derive.ts";
import { formatGap, formatHitRate, formatThousands, formatTokens } from "../shared/cache-stats/format.ts";
import type { RequestRecord } from "../shared/cache-stats/records.ts";

/** Immutable detail inputs captured with the list snapshot, never read during render. */
export interface CacheDetailContext {
  entry: SessionEntry;
  userText: string;
  /** Last valid request before this one: the lost-cache comparison baseline. */
  previousValid?: RequestRecord;
  /** Entries after the baseline and before this request; explains `edited` causes. */
  sinceBase: readonly SessionEntry[];
  trace?: TraceData;
  traceEntry?: SessionEntry;
  additionalTraces?: readonly { data: TraceData; entry: SessionEntry }[];
}
export interface CacheSnapshot {
  branch: string;
  records: readonly RequestRecord[];
  details: readonly CacheDetailContext[];
}
/** Semantic chart colors map onto injected theme tokens at the panel boundary. */
export type DetailColor = "text" | "muted" | "dim" | "accent" | "read" | "write" | "input" | "warning" | "error";
export type DetailPaint = (color: DetailColor, text: string) => string;

const LABEL = 12;
const TOKEN_COLUMN = 13;
const BAR_MAX = 52;
const RAW_LIMIT = 4000;
const EDIT_TYPES = new Set(["context_edit", "compaction", "branch_summary"]);

/** External text is data, never trusted styling: strip sequences/controls and collapse to one line. */
export function sanitize(value: unknown): string {
  if (value === undefined || value === null) return "";
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value); }
  catch { text = String(value); }
  return stripTerminalSequences(text).replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim();
}
export function clockTime(at: Date, milliseconds = false): string {
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}${milliseconds ? `.${pad(at.getMilliseconds(), 3)}` : ""}`;
}
/** Pad to a terminal-column width (CJK-aware), truncating when too long. */
export function padCells(text: string, width: number): string {
  const value = truncateToWidth(text, Math.max(0, width), "…");
  return value + " ".repeat(Math.max(0, width - visibleWidth(value)));
}
export function alignRight(text: string, width: number): string {
  const value = truncateToWidth(text, Math.max(0, width), "…");
  return " ".repeat(Math.max(0, width - visibleWidth(value))) + value;
}
export function shortTraceId(id: string): string {
  const characters = [...id];
  return characters.length > 12 ? `${characters.slice(0, 8).join("")}…${characters.slice(-4).join("")}` : id;
}
export function percentage(part: number, total: number): string {
  if (part <= 0 || total <= 0) return "0%";
  const value = (part / total) * 100;
  if (value < 0.1) return "<0.1%";
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)}%`;
}
function countTypes(entries: readonly SessionEntry[], keep: (entry: SessionEntry) => boolean = () => true): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (!keep(entry)) continue;
    const type = entry.type === "custom" ? sanitize(entry.customType) || "custom" : entry.type;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts].map(([type, count]) => `${type} ×${count}`).join(" · ");
}

/**
 * Diagnosis states only what the recorded usage shows: hit counts, elapsed time,
 * and which session entries exist in between. It never claims a cause.
 */
export function diagnosis(record: RequestRecord, context: Pick<CacheDetailContext, "previousValid" | "sinceBase">): [string, string?] {
  if (record.kind === "error") return [`请求失败 · ${sanitize(record.stopReason) || "无响应"}`, record.prompt > 0 || record.usage.output > 0 ? "已记录部分用量" : "无用量数据"];
  const base = context.previousValid;
  if (record.kind === "first" || !base) return ["首次请求 · 建立缓存"];
  const sinceBaseMs = record.at.getTime() - base.at.getTime();
  if (record.kind !== "lost") return [`命中 ${formatHitRate(record.hitRate)}`, `间隔 ${formatGap(record.gapMs ?? 0)}`];
  const facts = `上一条 prompt ${formatTokens(base.prompt)} · 本次读取 ${formatTokens(record.usage.cacheRead)} · 未读回 ${formatTokens(record.lost ?? 0)}`;
  const changed = countTypes(context.sinceBase, entry => EDIT_TYPES.has(entry.type));
  switch (record.cause) {
    case "edited": return ["缓存命中下降 · 区间内有上下文变更", `${facts} · ${changed}`];
    case "switch": {
      const changed = record.switched === "provider"
        ? `${sanitize(base.provider)} → ${sanitize(record.provider)}`
        : record.switched === "both"
          ? `${sanitize(base.model)}/${sanitize(base.provider)} → ${sanitize(record.model)}/${sanitize(record.provider)}`
          : `${sanitize(base.model)} → ${sanitize(record.model)}`;
      const label = record.switched === "provider" ? "provider 变更" : record.switched === "both" ? "模型与 provider 变更" : "模型变更";
      return [`缓存命中下降 · ${label}`, `${facts} · ${changed}`];
    }
    case "ttl": return ["缓存命中下降 · 超出估计 TTL", `${facts} · 间隔 ${formatGap(sinceBaseMs)}，估计 TTL ${formatGap(ttlFor(base))}`];
    default: return [record.usage.cacheRead === 0 ? "缓存命中下降 · 无缓存读取" : "缓存命中下降 · 读取减少",
      `${facts} · 间隔 ${formatGap(sinceBaseMs)} · 区间内无上下文变更`];
  }
}

/** Short, factual cause word for the list table. No inferred causality. */
export function shortCause(record: RequestRecord): string {
  if (record.kind === "error") return `失败 ${sanitize(record.stopReason) || "无响应"}`;
  if (record.kind === "first") return "首次";
  if (record.kind !== "lost") return "";
  switch (record.cause) {
    case "edited": return "上下文编辑/压缩";
    case "switch":
      return record.switched === "provider" ? "provider 变更" : record.switched === "both" ? "模型与 provider 变更" : "模型变更";
    case "ttl": return "超出估计 TTL";
    default: return record.usage.cacheRead === 0 ? "无缓存读取" : "缓存读取减少";
  }
}

/** Top bar: index, time, model and provider left; stop reason right. */
export function buildDetailHeader(record: RequestRecord, width: number, paint: DetailPaint): string[] {
  width = Math.max(1, Math.floor(width));
  const left = ` #${record.index}   ${clockTime(record.at)}   ${sanitize(record.model)}   ${sanitize(record.provider)}`;
  const right = `${sanitize(record.stopReason)} `;
  const room = Math.max(0, width - visibleWidth(right) - 1);
  const head = padCells(left, room) + " " + right;
  return [truncateToWidth(paint("text", head), width, ""), paint("dim", "─".repeat(width))];
}

function pretty(value: unknown): string[] {
  let json: string;
  try { json = JSON.stringify(value, null, 2) ?? String(value); }
  catch { json = String(value); }
  const characters = [...json];
  const truncated = characters.length > RAW_LIMIT;
  if (truncated) json = characters.slice(0, RAW_LIMIT).join("");
  // JSON escapes control characters inside strings; strip anything else but keep indentation.
  const lines = json.split("\n").map(line => stripTerminalSequences(line).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, " "));
  if (truncated) lines.push("… truncated");
  return lines;
}

/** Scrollable detail body built from snapshot data only; every line fits `width`. */
export function buildDetailBody(record: RequestRecord, context: CacheDetailContext, width: number, paint: DetailPaint): string[] {
  width = Math.max(1, Math.floor(width));
  const out: string[] = [];
  const indent = " ".repeat(LABEL + 1);
  const row = (label: string, value: string, color: DetailColor = "text") =>
    out.push(paint("muted", padCells(` ${label}`, LABEL + 1)) + paint(color, truncateToWidth(value, Math.max(0, width - LABEL - 1), "…")));
  const more = (value: string, color: DetailColor = "muted") =>
    out.push(indent + paint(color, truncateToWidth(value, Math.max(0, width - LABEL - 1), "…")));

  const [first, second] = diagnosis(record, context);
  row("诊断", first, record.kind === "lost" || record.kind === "error" ? "warning" : "text");
  if (second) more(second);
  out.push("");

  const { usage } = record;
  out.push(paint("muted", padCells(" Token", LABEL + 1)) + paint("dim", ["read", "write", "input", "prompt", "output"].map(label => alignRight(label, TOKEN_COLUMN)).join("")));
  if (record.prompt === 0 && record.usage.output === 0) more("—", "dim");
  else {
    out.push(indent + paint("text", [usage.cacheRead, usage.cacheWrite, usage.input, record.prompt, usage.output].map(value => alignRight(formatThousands(value), TOKEN_COLUMN)).join("")));
    const oneHour = usage.cacheWrite1h ?? 0, reasoning = usage.reasoning ?? 0;
    if (oneHour > 0 || reasoning > 0) {
      const cells = ["", oneHour > 0 ? `1h ${formatThousands(oneHour)}` : "", "", "", reasoning > 0 ? `reasoning ${formatThousands(reasoning)}` : ""];
      out.push(indent + paint("dim", cells.map(value => alignRight(value, TOKEN_COLUMN)).join("").trimEnd()));
    }
    out.push("");
    const barWidth = Math.max(1, Math.min(BAR_MAX, width - LABEL - 1));
    const parts = [
      { value: usage.cacheRead, glyph: "█", color: "read" as const },
      { value: usage.cacheWrite, glyph: "▒", color: "write" as const },
      { value: usage.input, glyph: "░", color: "input" as const },
    ];
    const total = record.prompt;
    if (total > 0) {
    const cells = parts.map(part => ({ ...part, count: part.value > 0 ? Math.max(1, Math.round((part.value / total) * barWidth)) : 0 }));
    // Rounding: shrink/grow the largest part so the bar is exactly barWidth; tiny parts keep one cell.
    let sum = cells.reduce((n, cell) => n + cell.count, 0);
    while (sum !== barWidth) {
      const largest = cells.reduce((a, b) => (b.count > a.count ? b : a));
      if (sum > barWidth && largest.count <= 1) break;
      largest.count += sum > barWidth ? -1 : 1;
      sum += sum > barWidth ? -1 : 1;
    }
    out.push(paint("muted", padCells(" 构成", LABEL + 1)) + cells.map(cell => paint(cell.color, cell.glyph.repeat(cell.count))).join(""));
    more(`read ${percentage(usage.cacheRead, total)}  ·  write ${percentage(usage.cacheWrite, total)}  ·  input ${percentage(usage.input, total)}`);
    }
  }
  out.push("");

  const message = context.entry.type === "message" && context.entry.message.role === "assistant" ? context.entry.message : undefined;
  const content = Array.isArray(message?.content) ? message.content : [];
  const text = content.flatMap(part => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join(" ");
  const tools = content.flatMap(part => {
    if (part?.type !== "toolCall" || typeof part.name !== "string") return [];
    const args = part.arguments && typeof part.arguments === "object"
      ? Object.entries(part.arguments as Record<string, unknown>).map(([key, value]) => `${sanitize(key)}=${typeof value === "string" ? JSON.stringify(sanitize(value)) : sanitize(value)}`).join("  ")
      : sanitize(part.arguments);
    return [`${part.name}${args ? `  ${args}` : ""}`];
  });
  row("用户", sanitize(context.userText) || "—");
  row("响应", sanitize(text) || "—");
  if (tools.length === 0) row("工具", "—");
  tools.forEach((tool, index) => (index === 0 ? row("工具", sanitize(tool)) : more(sanitize(tool), "text")));
  out.push("");

  row("区间事件", countTypes(record.between) || "无");
  const traces = context.trace ? [{ data: context.trace, entry: context.traceEntry }, ...(context.additionalTraces ?? [])] : [];
  if (traces.length) for (const [index, { data: trace }] of traces.entries()) {
    const headers = Object.entries(trace.headers);
    const traceId = headers.find(([name]) => name.toLowerCase() === "x-trace-id")?.[1];
    const parts = [String(trace.status)];
    if (traceId) parts.push(`x-trace-id ${shortTraceId(sanitize(traceId))}`);
    for (const [name, value] of headers) if (name.toLowerCase() !== "x-trace-id") parts.push(`${sanitize(name)} ${sanitize(value)}`);
    parts.push(clockTime(new Date(trace.receivedAt), true));
    row(index === 0 ? "HTTP" : "", parts.join(" · "), trace.status >= 400 ? "error" : "text");
  } else row("HTTP", "—  response-trace 未记录", "dim");
  out.push("");

  const title = " 原始记录 ";
  out.push(paint("dim", title + "─".repeat(Math.max(0, width - visibleWidth(title)))));
  const raw = (heading: string, value: unknown) => {
    out.push(paint("dim", `   ${heading}`));
    for (const line of pretty(value)) out.push(paint("dim", truncateToWidth(`   ${line}`, width, "…")));
  };
  raw(`message ${sanitize(record.entryId)}`, context.entry);
  for (const trace of traces) if (trace.entry) raw("preset.response-trace.v1", trace.entry);
  return out.map(line => truncateToWidth(line, width, ""));
}
