import type { Theme } from "@earendil-works/pi-coding-agent";
import * as hostTui from "@earendil-works/pi-tui";
import { isKeyRelease, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Focusable, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { consumeWheel, contains } from "../shared/scroll-panel/wheel.ts";
import { layoutError } from "../shared/scroll-panel/native-layout.ts";
import type { NativeFrame, NativeLayout, NativeLayoutError } from "../shared/scroll-panel/native-layout.ts";
import { chartWindowCapacity, renderStackedChart, resolveChartWindow } from "../shared/cache-stats/chart.ts";
import type { ChartColor } from "../shared/cache-stats/chart.ts";
import type { RequestRecord } from "../shared/cache-stats/records.ts";
import { formatGap, formatHitRate, formatTokens } from "../shared/cache-stats/format.ts";
import { buildDetailBody, buildDetailHeader, clockTime, padCells, alignRight, shortCause, sanitize } from "./detail.ts";
import type { CacheSnapshot, DetailColor } from "./detail.ts";

const { ScrollView, VStack } = hostTui;
type ScrollView = hostTui.ScrollView;
export type PanelAction = { kind: "close" } | { kind: "refresh" };
export interface PanelState { page: "list" | "detail"; selected: number; listScrollTop: number; detailScrollTop: number; busy: boolean }
export interface CachePanelOptions {
  snapshot: CacheSnapshot;
  theme: Theme | (() => Theme);
  tui: Pick<TUI, "terminal" | "requestRender">;
  layout: NativeLayout;
  onAction: (action: PanelAction) => void;
  unavailable?: (error: NativeLayoutError) => void;
  now?: () => number;
}
const DOUBLE_CLICK_MS = 400;
/** Green read, red write, violet uncached input: one semantic palette for chart, bar, and legend. */
const SEGMENT_TOKENS: Record<"read" | "write" | "input", Parameters<Theme["fg"]>[0]> = { read: "success", write: "error", input: "syntaxType" };
const COLORS: Record<ChartColor, Parameters<Theme["fg"]>[0]> = { ...SEGMENT_TOKENS, failed: "dim", axis: "borderMuted", selected: "accent" };
function cell(text: string, width: number): string {
  const value = truncateToWidth(text, Math.max(0, width), "…");
  return value + " ".repeat(Math.max(0, width - visibleWidth(value)));
}

/** One native-layout overlay; list and detail share snapshot and scroll ownership. */
export class CachePanel implements Component, Focusable {
  private snapshot: CacheSnapshot;
  private page: "list" | "detail" = "list";
  private selected: number;
  private busy = false;
  private focus = false;
  private ended = false;
  private frame?: NativeFrame;
  private version = 0;
  private ensureSelected = false;
  private listSize?: string;
  private chartWindowEnd?: number;
  private lastClick?: { index: number; at: number };
  private listScroll: ScrollView;
  private detailScroll: ScrollView;
  private cachedList?: { key: string; lines: string[] };
  private cachedDetail?: { key: string; lines: string[] };
  private readonly themeSource: Theme | (() => Theme);
  private readonly tui: Pick<TUI, "terminal" | "requestRender">;
  private readonly layout: NativeLayout;
  private readonly onAction: (action: PanelAction) => void;
  private readonly unavailable: (error: NativeLayoutError) => void;
  private readonly now: () => number;
  constructor(options: CachePanelOptions) {
    this.snapshot = options.snapshot; this.themeSource = options.theme; this.tui = options.tui;
    this.layout = options.layout; this.onAction = options.onAction; this.unavailable = options.unavailable ?? (() => {});
    this.now = options.now ?? Date.now;
    this.selected = Math.max(0, options.snapshot.records.length - 1);
    this.ensureSelected = true;
    this.listScroll = this.scrollView(width => this.listBody(width));
    this.detailScroll = this.scrollView(width => this.detailBody(width));
  }
  private get theme(): Theme { return typeof this.themeSource === "function" ? this.themeSource() : this.themeSource; }
  get focused(): boolean { return this.focus; }
  set focused(value: boolean) { this.focus = value; }
  getState(): PanelState {
    return { page: this.page, selected: this.selected, listScrollTop: this.listScroll.scrollTop, detailScrollTop: this.detailScroll.scrollTop, busy: this.busy };
  }
  update(snapshot: CacheSnapshot): void {
    if (this.ended) return;
    this.snapshot = snapshot;
    this.selected = Math.max(0, Math.min(this.selected, snapshot.records.length - 1));
    this.lastClick = undefined;
    this.busy = false; this.changed();
  }
  reloadFailed(): void { if (!this.ended) { this.busy = false; this.changed(); } }
  close(): void { if (!this.ended) { this.ended = true; this.focus = false; this.lastClick = undefined; this.onAction({ kind: "close" }); } }
  dispose(): void { this.ended = true; this.focus = false; this.lastClick = undefined; this.frame = undefined; }
  invalidate(): void { this.cachedList = undefined; this.cachedDetail = undefined; this.frame = undefined; }
  private changed(): void { this.version++; this.invalidate(); this.tui.requestRender(); }
  private scrollView(render: (width: number) => string[]): ScrollView {
    return new ScrollView({ render, invalidate: () => this.invalidate() }, {
      follow: "none", overscroll: "contain", scrollbar: "always",
      scrollbarTrackStyle: text => this.textPaint("dim", text), scrollbarThumbStyle: text => this.textPaint("accent", text),
    });
  }
  private get activeScroll(): ScrollView { return this.page === "list" ? this.listScroll : this.detailScroll; }
  private ensureInputFrame(): NativeFrame {
    const width = Math.max(1, Math.floor(this.tui.terminal.columns || this.frame?.width || 80));
    const rows = Math.max(1, Math.floor(this.tui.terminal.rows || 24));
    if (!this.frame || this.ensureSelected || this.frame.width !== width || this.frame.height !== rows) this.renderFrame(width, rows);
    return this.frame!;
  }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.ended) return undefined;
    if (event.type === "wheel") {
      try { return consumeWheel(event, this.layout.scrollBox(this.ensureInputFrame(), this.activeScroll).clip, this.activeScroll); }
      catch (cause) { this.refuse(cause); }
      return { handled: true };
    }
    if (event.button !== "left" || this.page !== "list" || (event.type !== "press" && event.type !== "click")) return undefined;
    try {
      const box = this.layout.scrollBox(this.ensureInputFrame(), this.listScroll);
      const contentClip = { ...box.clip, width: this.listScroll.getContentWidth(box.clip.width) };
      if (!contains(contentClip, event.x, event.y)) {
        if (event.type === "click") this.lastClick = undefined;
        return undefined;
      }
      const rowIndex = this.listScroll.scrollTop + (event.y - box.clip.y);
      if (rowIndex < 0 || rowIndex >= this.snapshot.records.length) {
        if (event.type === "click") this.lastClick = undefined;
        return event.type === "click" ? { handled: true } : undefined;
      }
      // Claim left press on a valid row so TuiAltScreen delivers consecutive clicks
      // via its component click counter instead of hijacking double-click as word selection.
      if (event.type === "press") return { handled: true };
      const at = this.now();
      const doubleClick = (event.clickCount ?? 1) >= 2 || (this.lastClick?.index === rowIndex && at - this.lastClick.at <= DOUBLE_CLICK_MS);
      this.selected = rowIndex;
      this.cachedList = undefined;
      if (doubleClick) this.openDetail();
      else { this.lastClick = { index: rowIndex, at }; this.tui.requestRender(); }
      return { handled: true };
    } catch (cause) {
      this.refuse(cause);
      return { handled: true };
    }
  }
  handleInput(data: string): void {
    if (this.ended || isKeyRelease(data)) return;
    try { this.applyInput(data); } catch (cause) { this.refuse(cause); }
  }
  private applyInput(data: string): void {
    if (data === "q" || matchesKey(data, "escape")) {
      if (this.page === "detail") { this.page = "list"; this.lastClick = undefined; this.frame = undefined; this.changed(); }
      else this.close();
      return;
    }
    if (data === "r") { if (!this.busy) { this.busy = true; this.onAction({ kind: "refresh" }); this.changed(); } return; }
    if (this.page === "detail") {
      if (matchesKey(data, "left")) { this.stepDetail(-1); return; }
      if (matchesKey(data, "right")) { this.stepDetail(1); return; }
      const scroll = this.detailScroll;
      if (matchesKey(data, "up") || data === "k") { this.ensureInputFrame(); scroll.scrollBy(-1); }
      else if (matchesKey(data, "down") || data === "j") { this.ensureInputFrame(); scroll.scrollBy(1); }
      else if (matchesKey(data, "pageUp")) { this.ensureInputFrame(); scroll.scrollBy(-Math.max(1, scroll.viewportHeight - 1)); }
      else if (matchesKey(data, "pageDown")) { this.ensureInputFrame(); scroll.scrollBy(Math.max(1, scroll.viewportHeight - 1)); }
      else if (matchesKey(data, "home")) { this.ensureInputFrame(); scroll.scrollToStart(); }
      else if (matchesKey(data, "end")) { this.ensureInputFrame(); scroll.scrollToEnd(); }
      else return;
      this.tui.requestRender(); return;
    }
    const last = Math.max(0, this.snapshot.records.length - 1);
    if (matchesKey(data, "up") || data === "k") this.select(this.selected - 1);
    else if (matchesKey(data, "down") || data === "j") this.select(this.selected + 1);
    else if (matchesKey(data, "pageUp")) { this.ensureInputFrame(); this.select(this.selected - Math.max(1, this.listScroll.viewportHeight - 1)); }
    else if (matchesKey(data, "pageDown")) { this.ensureInputFrame(); this.select(this.selected + Math.max(1, this.listScroll.viewportHeight - 1)); }
    else if (matchesKey(data, "home")) this.select(0);
    else if (matchesKey(data, "end")) this.select(last);
    else if (matchesKey(data, "enter") && this.snapshot.records.length) { this.openDetail(); return; }
    else return;
    this.tui.requestRender();
  }
  private select(index: number): void {
    if (!this.snapshot.records.length) return;
    this.selected = Math.max(0, Math.min(index, this.snapshot.records.length - 1));
    this.lastClick = undefined;
    this.ensureSelected = true; this.cachedList = undefined;
  }
  private openDetail(): void {
    if (!this.snapshot.records.length) return;
    this.lastClick = undefined;
    this.page = "detail";
    this.detailScroll.scrollToStart();
    this.frame = undefined;
    this.changed();
  }
  private stepDetail(delta: number): void {
    if (!this.snapshot.records.length) return;
    const next = Math.max(0, Math.min(this.selected + delta, this.snapshot.records.length - 1));
    if (next === this.selected) return;
    this.selected = next;
    this.ensureSelected = true;
    this.detailScroll.scrollToStart();
    this.frame = undefined;
    this.changed();
  }
  private refuse(cause: unknown): NativeLayoutError {
    const error = layoutError(cause, "Cache");
    if (!this.ended) { this.frame = undefined; try { this.unavailable(error); } catch { /* closing host */ } try { this.close(); } catch { /* no throw through renderer */ } }
    return error;
  }
  private paint(color: ChartColor, text: string): string {
    const token = COLORS[color];
    try { return this.theme.fg(token, text); } catch { return text; }
  }
  private textPaint(color: Parameters<Theme["fg"]>[0], text: string): string {
    try { return this.theme.fg(color, text); } catch { return text; }
  }
  /** Detail/chart semantics share one token mapping, so both surfaces stay in the same palette. */
  private detailPaint(color: DetailColor, text: string): string {
    const token = color === "read" || color === "write" || color === "input" ? SEGMENT_TOKENS[color] : color;
    return this.textPaint(token, text);
  }
  /**
   * Content-sized columns: every column starts at its widest real value, the
   * 说明 column absorbs whatever is left, and columns are dropped only when the
   * frame genuinely cannot hold them (never truncating text while space remains).
   */
  private tableRows(width: number): string[] {
    const records = this.snapshot.records;
    const value = (record: RequestRecord, key: string): string => {
      if (key === "#") return String(record.index);
      if (key === "time") return clockTime(record.at);
      if (key === "gap") return record.gapMs === undefined ? "—" : formatGap(record.gapMs);
      if (key === "cause") return shortCause(record);
      if (key === "model") return sanitize(record.model) || "—";
      if (record.kind === "error") return "—";
      switch (key) {
        case "read": return formatTokens(record.usage.cacheRead);
        case "write": return formatTokens(record.usage.cacheWrite);
        case "input": return formatTokens(record.usage.input);
        case "prompt": return formatTokens(record.prompt);
        case "hit": return formatHitRate(record.hitRate);
        default: return record.lost ? formatTokens(record.lost) : "—";
      }
    };
    type Column = { key: string; title: string; size: number; text: boolean };
    const gap = 2;
    const build = (): Column[] => [
      { key: "#", title: "#", size: 0, text: false },
      { key: "time", title: "时间", size: 0, text: true },
      { key: "gap", title: "间隔", size: 0, text: true },
      { key: "read", title: "read", size: 0, text: false },
      { key: "write", title: "write", size: 0, text: false },
      { key: "input", title: "input", size: 0, text: false },
      { key: "prompt", title: "prompt", size: 0, text: false },
      { key: "hit", title: "命中", size: 0, text: false },
      { key: "model", title: "model", size: 0, text: true },
      { key: "lost", title: "丢失缓存", size: 0, text: false },
      { key: "cause", title: "说明", size: 0, text: true },
    ];
    let columns = build();
    const measure = () => {
      for (const column of columns) {
        let widest = visibleWidth(column.title);
        for (const record of records) widest = Math.max(widest, visibleWidth(value(record, column.key)));
        column.size = column.key === "#" ? Math.max(2, widest) + 1 : widest;
      }
    };
    const used = () => 1 + columns.reduce((sum, col) => sum + col.size, 0) + (columns.length - 1) * gap;
    measure();
    // Drop optional columns only while natural widths exceed the frame; model goes first, 说明 last.
    for (const key of ["model", "time", "hit", "gap", "input", "write", "read", "cause"]) {
      if (used() <= width) break;
      columns = columns.filter(col => col.key !== key);
      measure();
    }
    // Hand the remaining space to 说明 instead of clipping it.
    const cause = columns.find(col => col.key === "cause");
    if (cause) cause.size = Math.max(cause.size, cause.size + Math.max(0, width - used()));
    const line = (record: RequestRecord | undefined, index: number): string => {
      const content = columns.map(col => {
        const raw = record ? value(record, col.key) : col.title;
        const text = col.text ? padCells(raw, col.size) : alignRight(raw, col.size);
        if (!record) return this.textPaint("dim", text);
        const color = col.key === "lost" && record.lost ? (record.kind === "lost" ? "error" : "warning") : "text";
        return this.textPaint(color, text);
      }).join(" ".repeat(gap));
      const selected = !!record && index === this.selected;
      const result = `${selected ? "▸" : " "}${content}`;
      return truncateToWidth(selected ? this.textPaint("accent", result) : result, width, "");
    };
    return [line(undefined, -1), ...records.map((record, index) => line(record, index))];
  }
  private listBody(width: number): string[] {
    const key = `${this.version}:${width}:${this.selected}`;
    if (this.cachedList?.key === key) return this.cachedList.lines;
    const lines = this.snapshot.records.length ? this.tableRows(width).slice(1) : ["暂无请求"];
    this.cachedList = { key, lines }; return lines;
  }
  private header(width: number, limit: number): string[] {
    const record = this.snapshot.records[this.selected];
    if (this.page === "detail" && record) return buildDetailHeader(record, width, (color, text) => this.detailPaint(color, text)).slice(0, limit);
    const right = `分支 ${sanitize(this.snapshot.branch)} · 共 ${this.snapshot.records.length} 次请求`;
    const room = Math.max(0, width - visibleWidth(right) - 2);
    const lines = [this.textPaint("accent", padCells(" /cache", room)) + "  " + this.textPaint("dim", right)];
    if (this.snapshot.records.length && limit >= 8) {
      const height = Math.min(12, Math.max(1, Math.min(Math.floor((this.tui.terminal.rows || 24) / 3), limit - 5)));
      const capacity = chartWindowCapacity(this.snapshot.records, width);
      this.chartWindowEnd = resolveChartWindow(this.snapshot.records.length, capacity, this.selected, this.chartWindowEnd);
      const lastVisible = this.snapshot.records[this.chartWindowEnd - 1];
      // Keep the chart window stable while browsing inside it; slide only when selection leaves the window.
      lines.push(...renderStackedChart(this.snapshot.records, { width, height, lastVisibleIndex: lastVisible?.index, selectedIndex: record?.index, paint: (color, text) => this.paint(color, text) }));
    }
    if (limit > lines.length) lines.push(this.textPaint("dim", "─".repeat(width)));
    if (this.snapshot.records.length && limit > lines.length) lines.push(this.tableRows(width)[0]!);
    return lines.slice(0, limit).map(line => truncateToWidth(line, width, ""));
  }
  private detailBody(width: number): string[] {
    const key = `${this.version}:${width}:${this.selected}`;
    if (this.cachedDetail?.key === key) return this.cachedDetail.lines;
    const record = this.snapshot.records[this.selected];
    const context = this.snapshot.details[this.selected];
    const paint = (color: DetailColor, text: string) => this.detailPaint(color, text);
    const lines = record && context ? buildDetailBody(record, context, width, paint) : [cell("暂无请求", width)];
    this.cachedDetail = { key, lines }; return lines;
  }
  private hints(width: number): string {
    if (this.page === "detail") return width < 70 ? "Esc 返回 · ←/→ 切换 · ↑/↓ 滚动 · r 重读" : "Esc 返回 · ←/→ 切换请求 · ↑/↓/PgUp/PgDn/Home/End 滚动 · r 重读";
    return width < 70 ? "Esc/q 关闭 · ↑/↓ 选择 · Enter 详情 · r 重读" : "Esc/q 关闭 · ↑/↓/j/k 选择 · PgUp/PgDn · Home/End · Enter 详情 · r 重读";
  }
  render(width: number): string[] {
    if (width < 1) return [];
    width = Math.floor(width);
    const rows = Math.max(1, Math.floor(this.tui.terminal.rows || 24));
    try { return this.renderFrame(width, rows); }
    catch (cause) {
      const error = this.refuse(cause);
      return Array.from({ length: rows }, (_, index) => cell(index === 0 ? error.message : "", width));
    }
  }
  private renderFrame(width: number, rows: number): string[] {
    const footer = { text: "", render: () => [footer.text], invalidate() {} };
    const header = rows > 1 ? this.header(width, Math.max(1, rows - 3)) : [];
    const root = new VStack([
      { component: { render: () => header, invalidate() {} }, basis: header.length, shrink: 0 },
      { component: this.activeScroll, basis: 0, grow: 1, minSize: 0 },
      { component: footer, basis: 1, shrink: 0 },
    ]);
    const requestRender = () => this.tui.requestRender();
    const size = `${width}x${rows}`;
    if (this.page === "list" && this.listSize !== undefined && this.listSize !== size && this.snapshot.records.length) {
      const scroll = this.activeScroll;
      if (this.selected >= scroll.scrollTop && this.selected < scroll.scrollTop + scroll.viewportHeight) this.ensureSelected = true;
    }
    this.listSize = size;
    let frame = this.layout.render(root, width, rows, requestRender);
    const scroll = this.activeScroll;
    if (this.page === "list" && this.ensureSelected && scroll.viewportHeight > 0) {
      // The table header/chart are fixed; scroll offsets are request row offsets.
      if (this.selected < scroll.scrollTop) scroll.scrollTo(this.selected);
      else if (this.selected >= scroll.scrollTop + scroll.viewportHeight) scroll.scrollTo(this.selected - scroll.viewportHeight + 1);
      this.ensureSelected = false; frame = this.layout.render(root, width, rows, requestRender);
    }
    const position = this.page === "list" ? `${this.snapshot.records.length ? this.selected + 1 : 0}/${this.snapshot.records.length}` : `${scroll.scrollTop + 1}`;
    footer.text = cell(this.textPaint("dim", truncateToWidth(`${this.hints(width)}${this.busy ? " · 重读中…" : ""} · ${position}`, width, "…")), width);
    this.frame = this.layout.render(root, width, rows, requestRender);
    this.layout.scrollBox(this.frame, scroll);
    return this.frame.lines.map(line => cell(line, width));
  }
}
