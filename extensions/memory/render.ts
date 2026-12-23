import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { CardField } from "../beautify/card-primitives.ts";
import { wrap } from "../beautify/layout.ts";
import { createNotificationCard, type NotificationCardOptions } from "../beautify/notification-card.ts";
import { component } from "../beautify/tools/shared.ts";

export type MemoryStartupMessage = Parameters<MessageRenderer<unknown>>[0];

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
      ? (part as { text: string }).text
      : ""))
    .join("");
}

function startupOutcome(details: unknown): string | undefined {
  if (!details || typeof details !== "object") return undefined;
  const startup = (details as { startup?: unknown }).startup;
  if (startup && typeof startup === "object" && typeof (startup as { outcome?: unknown }).outcome === "string") {
    return (startup as { outcome: string }).outcome;
  }
  return undefined;
}

function snapshotStats(text: string): CardField[] {
  const topicsMatch = text.match(/^Topics \((\d+)\):/m);
  const topics = topicsMatch ? Number(topicsMatch[1]) : undefined;
  const facts = text.match(/^- \[mem_[a-f0-9]+\]/gm)?.length ?? 0;
  const parts: string[] = [];
  if (facts > 0) parts.push(`${facts} fact${facts === 1 ? "" : "s"}`);
  if (topics !== undefined && topics > 0) parts.push(`${topics} topic${topics === 1 ? "" : "s"}`);
  if (parts.length) return [{ label: parts.join(" · "), tone: "muted" }];
  if (topics === 0) return [{ label: "empty", tone: "muted" }];
  return [];
}

/** Compact 1-line collapsed card for project memory startup snapshots; expands to full injected text. */
export function renderMemoryStartupCard(
  message: MemoryStartupMessage,
  options: NotificationCardOptions,
  theme: Theme,
): Component {
  const text = contentText(message.content);
  const outcome = startupOutcome(message.details);
  const unavailable = outcome === "unavailable";
  return createNotificationCard({
    identity: "memory",
    summary: "startup snapshot",
    marker: unavailable ? { label: "unavailable", tone: "warning" } : { label: "loaded", tone: "muted" },
    statistics: unavailable ? [] : snapshotStats(text),
    body: (expanded) => component(width => expanded && text ? wrap(text, width).map(row => theme.fg("muted", row)) : []),
  }, options, theme);
}
