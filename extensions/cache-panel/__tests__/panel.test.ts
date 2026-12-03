import assert from "node:assert/strict";
import { it } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { assistantEntry, bounded, customEntry, keys, make, snapshotOf } from "./helpers.ts";

const many = () => Array.from({ length: 40 }, (_, i) => assistantEntry(`a${i}`, { input: 10, cacheRead: 1000 + i * 100, cacheWrite: i % 2 ? 100 : 0, output: 10 }));
const wheel = (x: number, y: number, wheelDelta: number) => ({ type: "wheel", x, y, wheelDelta }) as unknown as TuiMouseEvent;

it("defaults to last, selects/pages with clamped bounds, and keeps selection through detail round-trip", () => {
  const h = make(snapshotOf(many()));
  h.text(); assert.equal(h.panel.getState().selected, 39);
  h.panel.handleInput(keys.home); assert.equal(h.panel.getState().selected, 0);
  h.panel.handleInput(keys.up); assert.equal(h.panel.getState().selected, 0);
  h.panel.handleInput(keys.down); h.panel.handleInput("j"); h.panel.handleInput("k");
  assert.equal(h.panel.getState().selected, 1);
  h.panel.handleInput(keys.end); assert.equal(h.panel.getState().selected, 39);
  h.panel.handleInput(keys.pgDown); assert.equal(h.panel.getState().selected, 39);
  h.panel.handleInput(keys.home); h.panel.handleInput(keys.pgDown);
  assert.ok(h.panel.getState().selected > 1); assert.ok(h.panel.getState().selected < 39);
  h.panel.handleInput(keys.pgUp); assert.equal(h.panel.getState().selected, 0);
  h.panel.handleInput(keys.down); h.panel.handleInput(keys.enter);
  assert.equal(h.panel.getState().page, "detail");
  h.panel.handleInput(keys.escape); assert.equal(h.panel.getState().selected, 1);
  h.panel.handleInput("q"); assert.deepEqual(h.actions, [{ kind: "close" }]);
});

it("r requests a deferred snapshot reload; rendering and input never scan", () => {
  const h = make(snapshotOf(many())); h.text();
  h.panel.handleInput("r"); assert.deepEqual(h.actions, [{ kind: "refresh" }]);
  h.panel.handleInput("r"); assert.equal(h.actions.length, 1);
  h.panel.update(snapshotOf(many().slice(0, 3))); assert.equal(h.panel.getState().busy, false);
  h.panel.handleInput(keys.enter); h.panel.handleInput("r");
  assert.deepEqual(h.actions.at(-1), { kind: "refresh" });
  assert.doesNotMatch(stripTerminalSequences(h.text()), /undefined|NaN/);
});

it("empty session and failed rows have distinct display", () => {
  const empty = make(); assert.match(empty.text(), /暂无请求/); empty.panel.handleInput(keys.enter); assert.equal(empty.panel.getState().page, "list");
  const entries = [assistantEntry("ok"), assistantEntry("bad", { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, { stopReason: "error" })];
  const h = make(snapshotOf(entries), 30, 120); const lines = h.text().split("\n");
  const row = lines.find(line => stripTerminalSequences(line).includes("失败 error"))!;
  assert.match(stripTerminalSequences(row), /—/); assert.doesNotMatch(stripTerminalSequences(row), /NaN/);
  h.panel.handleInput(keys.enter); assert.match(h.text(), /请求失败 · error[\s\S]*无用量数据/);
});

it("shows model between hit and lost, hiding model first when space is tight", () => {
  const h = make(snapshotOf([
    assistantEntry("a", undefined, { model: "step-5-working" }),
    assistantEntry("b", undefined, { model: "claude-opus-5-5-working" }),
  ]), 30, 140);
  const wide = stripTerminalSequences(h.text(140));
  const header = wide.split("\n").find(line => line.includes("#") && line.includes("prompt"))!;
  assert.match(header, /命中\s+model\s+丢失缓存\s+说明/);
  assert.ok(wide.includes("step-5-working"));
  assert.ok(wide.includes("claude-opus-5-5-working"));
  const narrow = stripTerminalSequences(h.text(90));
  assert.doesNotMatch(narrow, /step-5-working|claude-opus-5-5-working/);
  assert.match(narrow, /命中/);
  assert.match(narrow, /丢失缓存/);
  for (const width of [1, 2, 12, 30, 48, 78, 90, 140]) bounded(h.panel, width);
});

it("narrow widths drop cause, then time, then hit while retaining required columns", () => {
  const h = make(snapshotOf([assistantEntry("a"), assistantEntry("b", { input: 0, cacheRead: 0, cacheWrite: 10000, output: 0 })]));
  const wide = stripTerminalSequences(h.text(120));
  assert.match(wide, /说明/); assert.match(wide, /时间/); assert.match(wide, /命中/);
  // Columns are sized to their content, so 说明 keeps its full text while it still fits.
  const roomy = stripTerminalSequences(h.text(48)).split("\n");
  const header = roomy.find(line => line.includes("#") && line.includes("prompt"))!;
  // The 说明 column is widened to the frame, never clipped, while it still fits.
  assert.match(header, /说明\s*$/);
  assert.doesNotMatch(header, /…/);
  const narrow = stripTerminalSequences(h.text(30));
  assert.doesNotMatch(narrow, /说明/);
  assert.match(narrow, /prompt/); assert.match(narrow, /丢失缓存/);
  for (const width of [1, 2, 12, 30, 48, 78, 120]) bounded(h.panel, width);
});

it("CJK/external controls are sanitized and every frame stays width-bounded across pages/themes", () => {
  const entries = [assistantEntry("中文\x1b[31m", { input: 1, cacheRead: 1, cacheWrite: 1, output: 1 }, { model: "模型\u0007中文", provider: "供应\u001b商", content: [{ type: "text", text: "响应\u0000中文" }, { type: "toolCall", name: "工具", arguments: { command: "\x1b]52;unsafe\x07中文" } }] }), customEntry("c", ENTRY, {})];
  const h = make(snapshotOf(entries));
  for (const width of [1, 2, 8, 20, 40, 78, 120]) {
    bounded(h.panel, width);
    assert.ok(!h.text(width).includes("unsafe"));
    h.panel.handleInput(keys.enter); bounded(h.panel, width);
    const display = stripTerminalSequences(h.text(width)).split(" 原始记录 ")[0]!;
    if (width >= 40) assert.ok(!display.includes("unsafe"));
    assert.doesNotMatch(stripTerminalSequences(h.text(width)), /\u0000|\u0007/);
    h.panel.handleInput(keys.escape);
  }
});

it("wheel scrolls and is consumed in fixed and body regions; detail scroll keys work", () => {
  const h = make(snapshotOf(many()));
  h.text(); const selected = h.panel.getState().selected;
  assert.deepEqual(h.panel.handleMouse(wheel(5, 5, 3)), { handled: true }); assert.ok(h.panel.getState().listScrollTop > 0);
  assert.equal(h.panel.getState().selected, selected);
  for (const point of [[0, 0], [2, 29], [200, 200]]) assert.deepEqual(h.panel.handleMouse(wheel(point[0], point[1], 4)), { handled: true });
  assert.equal(h.panel.handleMouse({ type: "press", x: 2, y: 4 } as TuiMouseEvent), undefined);
  h.panel.handleInput(keys.enter); h.panel.handleInput(keys.down); assert.equal(h.panel.getState().detailScrollTop, 1);
  h.panel.handleInput(keys.pgDown); assert.ok(h.panel.getState().detailScrollTop > 1);
  h.panel.handleInput(keys.home); assert.equal(h.panel.getState().detailScrollTop, 0);
});

const ENTRY = "custom";

it("keeps chart/table headers fixed while selection scrolls, including the initial last row", () => {
  const h = make(snapshotOf(many()));
  const initial = stripTerminalSequences(h.text());
  assert.match(initial, /▸\s*40/);
  h.panel.handleInput(keys.home);
  const first = stripTerminalSequences(h.text());
  assert.match(first, /▸\s+1/);
  assert.match(first, /#1–#1 \/ 共 40 次/);
  assert.match(first, /▲/);
  h.panel.handleInput(keys.end);
  assert.match(stripTerminalSequences(h.text()), /▸\s*40/);
  assert.match(stripTerminalSequences(h.text()).split("\n")[0]!, /\/cache/);
});

it("refresh failure clears busy state so a later refresh can retry", () => {
  const h = make(snapshotOf(many()));
  h.panel.handleInput("r");
  assert.equal(h.panel.getState().busy, true);
  h.panel.reloadFailed();
  h.panel.handleInput("r");
  assert.equal(h.actions.length, 2);
});
