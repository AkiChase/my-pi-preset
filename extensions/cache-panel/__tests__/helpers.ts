import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fakeLayout, fakeTui, testTheme } from "../../memory/__tests__/ui-helpers.ts";
import { CachePanel } from "../panel.ts";
import type { PanelAction } from "../panel.ts";
import { deriveRequests } from "../../shared/cache-stats/derive.ts";
import type { CacheDetailContext, CacheSnapshot } from "../detail.ts";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const keys = { down: "\x1b[B", up: "\x1b[A", left: "\x1b[D", right: "\x1b[C", pgUp: "\x1b[5~", pgDown: "\x1b[6~", home: "\x1b[H", end: "\x1b[F", enter: "\r", escape: "\x1b" };
export const assistantEntry = (id: string, usage: Record<string, unknown> = { input: 1000, cacheRead: 8000, cacheWrite: 1000, output: 20 }, extra: Record<string, unknown> = {}): SessionEntry => ({ type: "message", id, parentId: null, timestamp: "2026-12-02T06:11:34.135Z", message: { role: "assistant", provider: "p", model: "m", content: [{ type: "text", text: "response" }], usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, ...usage }, ...extra } } as SessionEntry);
export const customEntry = (id: string, customType: string, data: unknown): SessionEntry => ({ type: "custom", id, parentId: null, timestamp: "2026-12-02T06:11:34.135Z", customType, data } as SessionEntry);
export const snapshotOf = (entries: SessionEntry[], previousValid = true): CacheSnapshot => {
  const records = deriveRequests(entries);
  const details: CacheDetailContext[] = [];
  let i = 0, previous: CacheSnapshot["records"][number] | undefined, baselinePosition = -1, userText = "";
  for (let position = 0; position < entries.length; position++) {
    const entry = entries[position]!;
    if (entry.type === "message" && entry.message.role === "user") userText = typeof entry.message.content === "string" ? entry.message.content : "";
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const record = records[i++]!;
    details.push({ entry, userText, previousValid: previousValid ? previous : undefined, sinceBase: entries.slice(baselinePosition + 1, position) });
    if (record.kind !== "error") { previous = record; baselinePosition = position; }
  }
  return { branch: "main", records, details };
};
export function make(snapshot: CacheSnapshot = snapshotOf([]), rows = 30, columns = 78, now?: () => number) {
  const actions: PanelAction[] = [], unavailable: string[] = [];
  const tui = fakeTui(rows, columns), layout = fakeLayout();
  const panel = new CachePanel({ snapshot, theme: testTheme(), tui: tui as unknown as import("@earendil-works/pi-tui").TUI, layout, onAction: action => actions.push(action), unavailable: error => unavailable.push(error.message), now });
  panel.focused = true;
  const text = (width = columns) => panel.render(width).join("\n");
  return { panel, actions, unavailable, tui, layout, text };
}
export function bounded(panel: CachePanel, width: number, rows = 30): void {
  const lines = panel.render(width);
  assert.equal(lines.length, rows);
  assert.ok(lines.every(line => visibleWidth(line) === width), lines.map(line => `${visibleWidth(line)}:${line}`).join("\n"));
}
