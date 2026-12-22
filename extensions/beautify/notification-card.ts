import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component } from "@earendil-works/pi-tui";
import { createCardHeading, expandHint, textPreview, type CardField, type CardSummary, type CardTone } from "./card-primitives.ts";
import { clip } from "./layout.ts";

/** Caller-owned presentation data for a persisted custom message or entry. */
export interface NotificationCardData {
  identity: string;
  summary?: CardSummary;
  marker?: CardField;
  statistics?: readonly CardField[];
  /** Plain delivered text receives the shared physical-row preview budget. */
  textBody?: string;
  /** A producer-owned rich body, built per expansion state when it depends on it. */
  body?: Component | ((expanded: boolean) => Component);
  bodyTone?: CardTone;
}

export interface NotificationCardOptions {
  /** Initial state; a click toggles this card until the host rebuilds it. */
  expanded: boolean;
  outputPad: number;
}

/**
 * Public, registration-free shell for custom-message and custom-entry cards.
 * It owns framing, title layout, plain-text previewing and per-card click
 * expansion (the host has none for custom messages). Producers retain
 * validation, delivery, business status semantics, and rich-body ownership.
 */
export function createNotificationCard(
  data: NotificationCardData,
  options: NotificationCardOptions,
  theme: Theme,
): Component {
  let expanded = options.expanded;
  let current: Box | undefined;
  let body: Component | undefined;
  const resolveBody = () => body ??= typeof data.body === "function" ? data.body(expanded) : data.body;
  const build = () => {
    const box = new Box(options.outputPad, 1, line => theme.bg("customMessageBg", line));
    box.addChild(createCardHeading({
      identity: data.identity,
      summary: data.summary,
      marker: data.marker,
      statistics: data.statistics,
      theme,
      context: { expanded },
    }));
    const richBody = resolveBody();
    if (richBody) {
      box.addChild(richBody);
    } else if (data.textBody) {
      box.addChild({
        invalidate() {},
        render(width) {
          const preview = textPreview(data.textBody!, width, { expanded });
          const tone = data.bodyTone ?? "muted";
          const rows = preview.rows.map(row => theme.fg(tone, row));
          if (preview.hidden) {
            const hint = clip(`… (${preview.omittedRows} more lines, ${expandHint()})`, width, "");
            if (hint) rows.push(theme.fg("muted", hint));
          }
          return rows;
        },
      });
    }
    return box;
  };
  return {
    invalidate() {
      if (current) current.invalidate();
      else resolveBody()?.invalidate();
    },
    render(width) {
      current = build();
      return current.render(width);
    },
    handleMouse(event) {
      const handled = current?.handleMouse(event);
      if (handled) return handled;
      // Only a completed click: press/drag must stay with host text selection.
      if (event.type !== "click" || event.button !== "left") return undefined;
      expanded = !expanded;
      body = undefined;
      return { handled: true };
    },
  };
}
