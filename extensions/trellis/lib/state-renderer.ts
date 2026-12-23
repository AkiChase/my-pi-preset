import { basename } from "node:path";
import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { CardField } from "../../beautify/card-primitives.ts";
import { clean, wrap } from "../../beautify/layout.ts";
import { createNotificationCard, type NotificationCardOptions } from "../../beautify/notification-card.ts";
import { component } from "../../beautify/tools/shared.ts";

export type TrellisStateMessage = Parameters<MessageRenderer<unknown>>[0];

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
      ? (part as { text: string }).text
      : ""))
    .join("");
}

function isStartupMessage(details: unknown): boolean {
  if (!details || typeof details !== "object") return false;
  const startup = (details as { startup?: unknown }).startup;
  if (!startup || typeof startup !== "object") return false;
  const parts = (startup as { parts?: unknown }).parts;
  return Array.isArray(parts) && (parts.includes("overview") || parts.includes("workflow"));
}

function stateMarker(details: unknown, text: string): CardField {
  const rawState = details && typeof details === "object" && typeof (details as { state?: unknown }).state === "string"
    ? (details as { state: string }).state
    : text;
  const state = clean(rawState);
  if (/^Status:\s*task_error\b/m.test(state)) return { label: "error", tone: "warning" };
  if (/^No active task\b/m.test(state)) return { label: "no active task", tone: "muted" };
  const active = state.match(/^Active task:\s*([^\n—]+)/m);
  const status = state.match(/^Status:\s*(\S+)/m)?.[1];
  if (active) {
    const rawPath = active[1].trim();
    const name = basename(rawPath) || rawPath;
    const label = status ? `${name} · ${status}` : name;
    return { label, tone: status === "in_progress" ? "accent" : "muted" };
  }
  return { label: "updated", tone: "muted" };
}

/** Compact 1-line collapsed card for Trellis startup context and task-state transitions. */
export function renderTrellisStateCard(
  message: TrellisStateMessage,
  options: NotificationCardOptions,
  theme: Theme,
): Component {
  const text = contentText(message.content);
  const summary = isStartupMessage(message.details) ? "startup context" : "task state";
  const marker = stateMarker(message.details, text);
  return createNotificationCard({
    identity: "trellis",
    summary,
    marker,
    body: (expanded) => component(width => expanded && text ? wrap(text, width).map(row => theme.fg("muted", row)) : []),
  }, options, theme);
}
