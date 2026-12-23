import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { expandHint } from "../../beautify/card-primitives.ts";
import { clean, wrap } from "../../beautify/layout.ts";
import { createNotificationCard, type NotificationCardOptions } from "../../beautify/notification-card.ts";
import { component } from "../../beautify/tools/shared.ts";
import { resumeKey } from "./mention.ts";
import type { AgentRecord } from "./types.ts";

export const SUBAGENT_RECOVERY_TYPE = "subagent_recovery";

export interface SubagentRecoveryItem {
  readonly agent_id: string;
  readonly type: string;
  readonly resumeKey?: string;
  readonly description?: string;
  /** Persisted PersistentAgentEntry.updatedAt (projected as AgentRecord.completedAt). */
  readonly interruptedAt?: number;
}

export interface SubagentRecoveryDetails {
  readonly kind: "interrupted_children";
  /** Retained for backward compatibility with existing callers and persisted logs. */
  readonly children: readonly string[];
  readonly reason?: "reload" | "restart";
  readonly items?: readonly SubagentRecoveryItem[];
}

function entryTimestampMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function recordTimestamp(map: Map<string, number>, id: string, timestamp: number): void {
  const prev = map.get(id);
  if (prev === undefined || timestamp > prev) map.set(id, timestamp);
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
      ? (part as { text: string }).text
      : ""))
    .join("");
}

function parseContentChildren(content: unknown): Array<{ agent_id: string; type: string }> {
  const raw = contentText(content);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { children?: unknown };
    if (!Array.isArray(parsed?.children)) return [];
    const items: Array<{ agent_id: string; type: string }> = [];
    for (const child of parsed.children) {
      if (!child || typeof child !== "object") continue;
      const agentId = (child as { agent_id?: unknown }).agent_id;
      const type = (child as { type?: unknown }).type;
      if (typeof agentId === "string" && agentId) {
        items.push({ agent_id: agentId, type: typeof type === "string" ? type : "" });
      }
    }
    return items;
  } catch {
    return [];
  }
}

/**
 * Scan persisted branch entries for already-delivered `subagent_recovery` messages
 * and return the latest reported interruption timestamp per agent ID.
 */
export function collectReportedInterruptions(branch: readonly unknown[]): Map<string, number> {
  const reported = new Map<string, number>();
  for (const raw of branch) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as { type?: unknown; customType?: unknown; timestamp?: unknown; details?: unknown; content?: unknown };
    if (entry.type !== "custom_message" || entry.customType !== SUBAGENT_RECOVERY_TYPE) continue;
    const fallbackTs = entryTimestampMs(entry.timestamp);
    const details = entry.details && typeof entry.details === "object"
      ? entry.details as { items?: unknown; children?: unknown }
      : undefined;
    let found = false;
    if (Array.isArray(details?.items)) {
      for (const item of details.items) {
        if (!item || typeof item !== "object") continue;
        const agentId = (item as { agent_id?: unknown }).agent_id;
        if (typeof agentId !== "string" || !agentId) continue;
        const ts = (item as { interruptedAt?: unknown }).interruptedAt;
        recordTimestamp(reported, agentId, typeof ts === "number" && Number.isFinite(ts) ? ts : fallbackTs);
        found = true;
      }
    }
    if (!found && Array.isArray(details?.children)) {
      for (const child of details.children) {
        if (typeof child === "string" && child) {
          recordTimestamp(reported, child, fallbackTs);
          found = true;
        }
      }
    }
    if (!found) {
      for (const child of parseContentChildren(entry.content)) {
        recordTimestamp(reported, child.agent_id, fallbackTs);
      }
    }
  }
  return reported;
}

/** Return interrupted top-level records whose current interruption has not been reported on this branch. */
export function selectUnreportedInterrupted(
  records: readonly AgentRecord[],
  branch: readonly unknown[] = [],
): AgentRecord[] {
  const reported = collectReportedInterruptions(branch);
  return records.filter(record => {
    if (record.status !== "interrupted") return false;
    const interruptedAt = typeof record.completedAt === "number" && Number.isFinite(record.completedAt) ? record.completedAt : 0;
    const seen = reported.get(record.id);
    return seen === undefined || seen < interruptedAt;
  });
}

export function buildSubagentRecoveryMessage(
  records: readonly AgentRecord[],
  sessionStartReason?: string,
): {
  customType: typeof SUBAGENT_RECOVERY_TYPE;
  content: string;
  display: true;
  details: SubagentRecoveryDetails;
} {
  const reason = sessionStartReason === "reload" ? "reload" : undefined;
  const items: SubagentRecoveryItem[] = records.map(record => ({
    agent_id: record.id,
    type: record.type,
    ...(Number.isSafeInteger(record.registryIndex) && record.registryIndex! >= 0
      ? { resumeKey: resumeKey(record.type, record.registryIndex!) }
      : {}),
    ...(record.description ? { description: record.description } : {}),
    ...(typeof record.completedAt === "number" && Number.isFinite(record.completedAt)
      ? { interruptedAt: record.completedAt }
      : {}),
  }));
  const content = JSON.stringify({
    kind: "interrupted_children",
    ...(reason ? { reason } : {}),
    children: records.map(record => ({ agent_id: record.id, type: record.type, status: record.status })),
  });
  const details: SubagentRecoveryDetails = {
    kind: "interrupted_children",
    children: records.map(record => record.id),
    ...(reason ? { reason } : {}),
    items,
  };
  return { customType: SUBAGENT_RECOVERY_TYPE, content, display: true, details };
}

function sanitizeInline(value: string): string {
  return clean(value).replace(/\n+/g, " ").trim();
}

export type SubagentRecoveryMessage = Parameters<MessageRenderer<SubagentRecoveryDetails>>[0];

function extractRenderItems(message: SubagentRecoveryMessage): SubagentRecoveryItem[] {
  const details = message.details && typeof message.details === "object" ? message.details : undefined;
  if (Array.isArray(details?.items) && details.items.length) {
    const items: SubagentRecoveryItem[] = [];
    for (const raw of details.items) {
      if (!raw || typeof raw !== "object") continue;
      const agentId = (raw as { agent_id?: unknown }).agent_id;
      if (typeof agentId !== "string" || !agentId) continue;
      const type = (raw as { type?: unknown }).type;
      const rk = (raw as { resumeKey?: unknown }).resumeKey;
      const desc = (raw as { description?: unknown }).description;
      items.push({
        agent_id: agentId,
        type: typeof type === "string" ? type : "",
        ...(typeof rk === "string" && rk ? { resumeKey: rk } : {}),
        ...(typeof desc === "string" && desc ? { description: desc } : {}),
      });
    }
    if (items.length) return items;
  }
  const fromContent = parseContentChildren(message.content);
  if (fromContent.length) return fromContent;
  if (Array.isArray(details?.children)) {
    return details.children
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
      .map((agent_id: string) => ({ agent_id, type: "" }));
  }
  return [];
}

function formatExpandedItem(item: SubagentRecoveryItem): string {
  const id = sanitizeInline(item.agent_id);
  const key = item.resumeKey ? sanitizeInline(item.resumeKey) : "";
  const type = item.type ? sanitizeInline(item.type) : "";
  const desc = item.description ? sanitizeInline(item.description) : "";
  const head = key ? `${key} (${id})` : type ? `${type} (${id})` : id;
  return desc ? `${head} · ${desc}` : head;
}

export function renderSubagentRecoveryCard(
  message: SubagentRecoveryMessage,
  options: NotificationCardOptions,
  theme: Theme,
): Component | undefined {
  const items = extractRenderItems(message);
  if (!items.length) return undefined;
  const count = items.length;
  const reason = message.details?.reason === "reload" ? "reload" : undefined;
  const collapsedLabels = items.slice(0, 3).map(item => sanitizeInline(item.resumeKey || item.agent_id));
  const extra = count > 3 ? ` +${count - 3} more` : "";
  const collapsedLine = `${collapsedLabels.join(", ")}${extra} · resume to continue (${expandHint()})`;
  const expandedLines = [
    ...items.map(formatExpandedItem),
    "Resume with subagent_run(resume) or @agent:resume:<key>.",
  ];

  return createNotificationCard({
    identity: "subagent",
    summary: `${count} subagent${count === 1 ? "" : "s"}`,
    marker: { label: "interrupted", tone: "warning" },
    statistics: reason ? [{ label: reason, tone: "muted" }] : [],
    body: (expanded) => component(width => {
      const lines = expanded ? expandedLines : [collapsedLine];
      return lines.flatMap(line => wrap(line, width).map(row => theme.fg("muted", row)));
    }),
  }, options, theme);
}
