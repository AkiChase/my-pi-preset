import type { Theme } from "@earendil-works/pi-coding-agent";
import * as hostTui from "@earendil-works/pi-tui";
import { Input, Markdown, Text, isKeyRelease, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, Focusable, MarkdownTheme, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { layoutError } from "../shared/scroll-panel/native-layout.ts";
import type { NativeFrame, NativeLayout, NativeLayoutError } from "../shared/scroll-panel/native-layout.ts";
import { consumeWheel } from "../shared/scroll-panel/wheel.ts";
import { displayText } from "./preview.ts";
import type { TopicDetailPreview } from "./preview.ts";
import type { MemoryTreeNode } from "./store.ts";

const { ScrollView, VStack } = hostTui;
type ScrollView = hostTui.ScrollView;

/** Bounded, immutable topic-tree snapshot read by command.ts outside rendering. */
export interface PanelSnapshot {
  project: string;
  enabled?: boolean;
  nodes: readonly MemoryTreeNode[];
  includeArchive: boolean;
  diagnostic?: string;
}

/** Result of one bounded topic detail read. */
export interface DetailResult {
  topic: string;
  detail?: TopicDetailPreview;
  error?: string;
  missing?: boolean;
}

/** Read-only requests serviced by command.ts. */
export type PanelAction =
  | { kind: "close" }
  | { kind: "back" }
  | { kind: "detail"; topic: string }
  | { kind: "refresh"; includeArchive: boolean; detail?: string };

export interface PanelState {
  page: "list" | "detail";
  query: string;
  filterMode: boolean;
  includeArchive: boolean;
  selectedTopic?: string;
  listScrollTop: number;
  detailScrollTop: number;
  busy: boolean;
}

export interface MemoryPanelOptions {
  snapshot: PanelSnapshot;
  theme: Theme | (() => Theme);
  tui: Pick<TUI, "terminal" | "requestRender">;
  layout: NativeLayout;
  onAction: (action: PanelAction) => void;
  unavailable?: (error: NativeLayoutError) => void;
}

function cell(text: string, width: number): string {
  const clipped = truncateToWidth(text, width, "…");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function markdownTheme(theme: Theme): MarkdownTheme {
  return {
    heading: text => theme.fg("mdHeading", text),
    link: text => theme.fg("mdLink", text),
    linkUrl: text => theme.fg("mdLinkUrl", text),
    code: text => theme.fg("mdCode", text),
    codeBlock: text => theme.fg("mdCodeBlock", text),
    codeBlockBorder: text => theme.fg("mdCodeBlockBorder", text),
    quote: text => theme.fg("mdQuote", text),
    quoteBorder: text => theme.fg("mdQuoteBorder", text),
    hr: text => theme.fg("mdHr", text),
    listBullet: text => theme.fg("mdListBullet", text),
    bold: text => theme.bold(text),
    italic: text => theme.italic(text),
    underline: text => theme.underline(text),
    strikethrough: text => theme.strikethrough(text),
    highlightCode: code => code.split("\n").map(line => theme.fg("mdCodeBlock", line)),
  };
}

/**
 * One read-only full-screen interaction: topic tree list and topic detail pages share one overlay.
 * Snapshot-only: render/handleInput never perform I/O or await; reads belong to command.ts.
 */
export class MemoryPanel implements Component, Focusable {
  private snapshot: PanelSnapshot;
  private page: "list" | "detail" = "list";
  private query = "";
  private filterMode = false;
  private includeArchive: boolean;
  private matches: readonly MemoryTreeNode[] = [];
  private selected = 0;
  private selectedTopic?: string;
  private ensureSelected = false;
  private detail?: DetailResult;
  private notice?: string;
  private busy = false;
  private focus = false;
  private ended = false;
  private frame?: NativeFrame;
  private listScroll: ScrollView;
  private detailScroll: ScrollView;
  private input = new Input({ prompt: "Filter: " });
  private cachedList?: { key: string; lines: string[] };
  private cachedDetail?: { key: string; lines: string[] };
  private version = 0;
  private listSize?: string;
  private readonly themeSource: Theme | (() => Theme);
  private readonly tui: Pick<TUI, "terminal" | "requestRender">;
  private readonly layout: NativeLayout;
  private readonly onAction: (action: PanelAction) => void;
  private readonly unavailable: (error: NativeLayoutError) => void;

  constructor(options: MemoryPanelOptions) {
    this.snapshot = options.snapshot;
    this.includeArchive = options.snapshot.includeArchive;
    this.themeSource = options.theme;
    this.tui = options.tui;
    this.layout = options.layout;
    this.onAction = options.onAction;
    this.unavailable = options.unavailable ?? (() => {});
    this.input.onSubmit = () => this.endFilter();
    this.input.onEscape = () => this.endFilter();
    this.listScroll = this.scrollView(width => this.listBody(width));
    this.detailScroll = this.scrollView(width => this.detailBody(width));
    this.filter();
  }

  private get theme(): Theme { return typeof this.themeSource === "function" ? this.themeSource() : this.themeSource; }
  get focused(): boolean { return this.focus; }
  set focused(value: boolean) { this.focus = value; this.input.focused = value && this.filterMode; }

  getState(): PanelState {
    return {
      page: this.page,
      query: this.query,
      filterMode: this.filterMode,
      includeArchive: this.includeArchive,
      selectedTopic: this.selectedTopic,
      listScrollTop: this.listScroll.scrollTop,
      detailScrollTop: this.detailScroll.scrollTop,
      busy: this.busy,
    };
  }

  update(snapshot: PanelSnapshot, detail?: DetailResult, notice?: string): void {
    if (this.ended) return;
    const visible = this.selected >= this.listScroll.scrollTop && this.selected < this.listScroll.scrollTop + this.listScroll.viewportHeight;
    const previous = this.selected;
    this.snapshot = snapshot;
    this.includeArchive = snapshot.includeArchive;
    this.busy = false;
    this.notice = notice;
    this.filter();
    if (visible && previous !== this.selected) this.ensureSelected = true;
    if (this.page === "detail" && detail) {
      if (detail.missing) {
        this.page = "list";
        this.detail = undefined;
        this.notice = `Topic ${displayText(detail.topic)} no longer exists.`;
      } else {
        this.detail = detail;
      }
    }
    this.changed();
  }

  showDetail(result: DetailResult): void {
    if (this.ended) return;
    this.busy = false;
    if (result.missing) {
      this.notice = `Topic ${displayText(result.topic)} no longer exists. Press r to refresh.`;
      this.changed();
      return;
    }
    this.detail = result;
    this.page = "detail";
    this.notice = undefined;
    this.filterMode = false;
    this.input.focused = false;
    this.detailScroll = this.scrollView(width => this.detailBody(width));
    this.changed();
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.focused = false;
    this.onAction({ kind: "close" });
  }

  dispose(): void { this.ended = true; this.focused = false; this.frame = undefined; }
  invalidate(): void { this.cachedList = undefined; this.cachedDetail = undefined; this.frame = undefined; this.input.invalidate(); }

  private changed(): void { this.version++; this.invalidate(); this.tui.requestRender(); }

  private scrollView(render: (width: number) => string[]): ScrollView {
    return new ScrollView({ render, invalidate: () => this.invalidate() }, {
      follow: "none",
      overscroll: "contain",
      scrollbar: "always",
      scrollbarTrackStyle: text => this.theme.fg("dim", text),
      scrollbarThumbStyle: text => this.theme.fg("accent", text),
    });
  }

  private get activeScroll(): ScrollView { return this.page === "list" ? this.listScroll : this.detailScroll; }

  private filter(): void {
    const q = this.query.toLowerCase();
    this.matches = this.snapshot.nodes.filter(node =>
      `${node.topic}\n${node.title}\n${node.preview ?? ""}`.toLowerCase().includes(q),
    );
    this.cachedList = undefined;
    if (!this.matches.length) return;
    const index = this.matches.findIndex(node => node.topic === this.selectedTopic);
    this.selected = index >= 0 ? index : Math.max(0, Math.min(this.selected, this.matches.length - 1));
    this.selectedTopic = this.matches[this.selected]?.topic;
  }

  private endFilter(): void { this.filterMode = false; this.input.focused = false; }

  private setQuery(value: string): void {
    const query = [...displayText(value).replace(/[\n\r\t]/g, "")].slice(0, 160).join("");
    if (query !== this.input.getValue()) this.input.setValue(query);
    if (query === this.query) return;
    this.query = query;
    this.filter();
    this.ensureSelected = true;
  }

  private ensureInputFrame(): NativeFrame {
    const width = Math.max(1, Math.floor(this.tui.terminal.columns || this.frame?.width || 80));
    const rows = Math.max(1, Math.floor(this.tui.terminal.rows || 24));
    if (!this.frame || (this.page === "list" && this.ensureSelected) || this.frame.width !== width || this.frame.height !== rows) {
      this.renderFrame(width, rows);
    }
    return this.frame!;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.ended || event.type !== "wheel") return undefined;
    try { return consumeWheel(event, this.layout.scrollBox(this.ensureInputFrame(), this.activeScroll).clip, this.activeScroll); }
    catch (cause) { this.refuse(cause); }
    return { handled: true };
  }

  handleInput(data: string): void {
    if (this.ended || isKeyRelease(data)) return;
    try { this.applyInput(data); } catch (cause) { this.refuse(cause); }
  }

  private applyInput(data: string): void {
    if (this.filterMode) {
      if (matchesKey(data, "ctrl+c")) this.endFilter();
      else { this.input.handleInput(data); this.setQuery(this.input.getValue()); }
      this.tui.requestRender();
      return;
    }
    if (this.page === "list") {
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) { this.close(); return; }
      if (data === "r") { this.requestRefresh(this.includeArchive); return; }
      if (data === "a") { this.requestRefresh(!this.includeArchive); return; }
      const last = Math.max(0, this.matches.length - 1);
      if (matchesKey(data, "up")) this.select(this.selected - 1);
      else if (matchesKey(data, "down")) this.select(this.selected + 1);
      else if (matchesKey(data, "home")) this.select(0);
      else if (matchesKey(data, "end")) this.select(last);
      else if (matchesKey(data, "enter")) {
        const topic = this.matches[this.selected]?.topic;
        if (!topic || topic !== this.selectedTopic || this.busy) return;
        this.busy = true;
        this.notice = undefined;
        this.onAction({ kind: "detail", topic });
      } else if (data === "/") {
        this.filterMode = true;
        this.input.focused = this.focus;
      } else if (data === "c") {
        if (this.query) { this.setQuery(""); this.notice = undefined; }
      } else return;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, "ctrl+c")) { this.close(); return; }
    if (matchesKey(data, "escape") || matchesKey(data, "left")) {
      this.page = "list";
      this.detail = undefined;
      this.busy = false;
      this.frame = undefined;
      this.onAction({ kind: "back" });
      this.tui.requestRender();
      return;
    }
    if (data === "r") { this.requestRefresh(this.includeArchive); return; }
    if (matchesKey(data, "up") || matchesKey(data, "down")) {
      this.ensureInputFrame();
      this.detailScroll.scrollBy(matchesKey(data, "up") ? -1 : 1);
    } else if (matchesKey(data, "home")) {
      this.ensureInputFrame();
      this.detailScroll.scrollToStart();
    } else if (matchesKey(data, "end")) {
      this.ensureInputFrame();
      this.detailScroll.scrollToEnd();
    } else return;
    this.tui.requestRender();
  }

  private select(index: number): void {
    if (!this.matches.length) return;
    this.selected = Math.max(0, Math.min(index, this.matches.length - 1));
    this.selectedTopic = this.matches[this.selected]?.topic;
    this.ensureSelected = true;
    this.cachedList = undefined;
  }

  private requestRefresh(includeArchive: boolean): void {
    if (this.busy) return;
    this.busy = true;
    this.notice = undefined;
    this.onAction({
      kind: "refresh",
      includeArchive,
      ...(this.page === "detail" && this.detail ? { detail: this.detail.topic } : {}),
    });
    this.tui.requestRender();
  }

  private refuse(cause: unknown): NativeLayoutError {
    const error = layoutError(cause, "Memory");
    if (!this.ended) {
      this.frame = undefined;
      try { this.unavailable(error); } catch { /* Host notification may be unavailable. */ }
      try { this.close(); } catch { /* Never throw through the host renderer. */ }
    }
    return error;
  }

  private status(): string {
    return this.snapshot.enabled === undefined ? "Unknown" : this.snapshot.enabled ? "Enabled" : "Disabled";
  }

  private listLine(node: MemoryTreeNode, index: number, width: number): string {
    const theme = this.theme;
    const topic = displayText(node.topic);
    const kind = node.kind === "archive" ? "archive" : node.compactPending ? "compact" : "topic";
    const metaInfo = `${node.entryCount}e · ${node.charCount}${node.maxChars ? `/${node.maxChars}` : ""}`;
    const preview = displayText(node.preview ?? "");
    let line: string;
    if (width < 28) {
      line = theme.fg("text", topic);
    } else {
      const topicWidth = Math.min(Math.max(14, Math.min(30, visibleWidth(topic))), width - 16);
      const kindColor = node.kind === "archive" ? "dim" : node.compactPending ? "warning" : "muted";
      line = theme.fg(kindColor, cell(kind, 9)) + theme.fg("text", cell(topic, topicWidth)) + " " + theme.fg("muted", cell(metaInfo, 16));
      if (width - 9 - topicWidth - 17 >= 8 && preview) {
        line += "  " + theme.fg("dim", preview);
      }
    }
    line = truncateToWidth(line, width, "…");
    return index === this.selected ? theme.bg("selectedBg", line + " ".repeat(Math.max(0, width - visibleWidth(line)))) : line;
  }

  private listBody(width: number): string[] {
    const key = `${this.version}:${width}:${this.selected}:${this.query}:${this.busy}:${this.includeArchive}`;
    if (this.cachedList?.key === key) return this.cachedList.lines;
    const theme = this.theme;
    let lines: string[];
    if (this.matches.length) {
      lines = this.matches.map((node, index) => this.listLine(node, index, width));
    } else {
      const [message, hint] = this.snapshot.diagnostic
        ? [theme.fg("error", "Memories unavailable"), "Fix the error above, then press r to reload."]
        : this.busy && !this.snapshot.nodes.length
          ? [theme.fg("muted", "Loading memories…"), ""]
          : this.snapshot.nodes.length
            ? [theme.fg("muted", "No matching topics"), "Press c to clear the filter."]
            : [theme.fg("muted", "No memories yet"), "Use memory_add to save durable preferences, corrections, constraints, and references."];
      lines = [message, ...(hint ? [theme.fg("dim", hint)] : [])].flatMap(line => wrapTextWithAnsi(line, width));
    }
    this.cachedList = { key, lines };
    return lines;
  }

  private detailBody(width: number): string[] {
    const key = `${this.version}:${width}`;
    if (this.cachedDetail?.key === key) return this.cachedDetail.lines;
    const theme = this.theme;
    const result = this.detail;
    const detail = result?.detail;
    const meta: string[] = [];
    if (detail) {
      const sizeText = detail.maxChars ? `${detail.charCount}/${detail.maxChars} chars` : `${detail.charCount} chars`;
      meta.push(theme.fg("muted", `Path: ${displayText(detail.path)} · ${detail.entries.length} entries · ${sizeText}`));
      if (detail.updatedAt) meta.push(theme.fg("muted", `Updated: ${displayText(detail.updatedAt)}`));
      if (detail.compactPending) meta.push(theme.fg("warning", "Approaching file cap — run /memory compact to deduplicate and roll over."));
      if (detail.archiveFiles.length > 0) meta.push(theme.fg("muted", `Archives: ${detail.archiveFiles.map(displayText).join(", ")}`));
      if (detail.warning) meta.push(theme.fg("warning", displayText(detail.warning)));
    }
    let lines = [...new Text(meta.join("\n"), 0, 0).render(width)];
    if (!detail) {
      lines = [...new Text(theme.fg("error", displayText(result?.error ?? "Memory topic unavailable.")) + "\n" + theme.fg("dim", "Press r to reload or Esc to return."), 0, 0).render(width)];
    } else if (detail.content.trim()) {
      lines.push("");
      lines = lines.concat(new Markdown(displayText(detail.content), 0, 0, markdownTheme(theme)).render(width));
    } else {
      lines.push("", theme.fg("muted", "(empty topic)"));
    }
    lines = lines.flatMap(line => line.split("\n").flatMap(part => wrapTextWithAnsi(part, width)));
    this.cachedDetail = { key, lines };
    return lines;
  }

  private header(width: number, limit: number): string[] {
    const theme = this.theme;
    const fit = (text: string) => truncateToWidth(text, width, "…");
    const rows: [string, number][] = [[theme.bold(theme.fg("accent", fit(`Memory · ${displayText(this.snapshot.project)} · ${this.status()}`))), 0]];
    if (this.page === "list") {
      const totalEntries = this.snapshot.nodes.reduce((sum, n) => sum + n.entryCount, 0);
      const count = this.query ? `${this.matches.length}/${this.snapshot.nodes.length} matching topics` : `${this.snapshot.nodes.length} topics · ${totalEntries} entries`;
      const archiveTag = this.includeArchive ? " · +archive" : "";
      rows.push([theme.fg("muted", fit(`${count}${archiveTag}`)), 4]);
      if (this.filterMode || this.query) {
        this.input.focused = this.focus && this.filterMode;
        rows.push([fit(this.input.render(width)[0] ?? ""), this.filterMode ? 1 : 3]);
      }
    } else if (this.detail) {
      const kind = this.detail.detail?.kind ?? "topic";
      rows.push([theme.fg("text", fit(`${displayText(this.detail.topic)} · ${kind}`)), 1]);
    }
    if (this.snapshot.diagnostic) rows.push([theme.fg("error", fit(displayText(this.snapshot.diagnostic))), 2]);
    if (this.notice) rows.push([theme.fg("warning", fit(displayText(this.notice))), 2]);
    if (this.snapshot.enabled === false) rows.push([theme.fg("warning", fit("Disabled: not injected; writes rejected. Existing context is not revoked.")), 5]);
    if (this.page === "list" && this.matches.length && width >= 28) rows.push([theme.fg("dim", fit(`${"KIND".padEnd(9)}TOPIC`)), 6]);
    rows.push([theme.fg("dim", "─".repeat(width)), 7]);
    const kept = rows.map((row, order) => ({ row, order })).sort((a, b) => a.row[1] - b.row[1] || a.order - b.order).slice(0, limit);
    return kept.sort((a, b) => a.order - b.order).map(item => item.row[0]);
  }

  private hints(width: number): string {
    if (this.page === "detail") return width < 60 ? "Esc Back · r Refresh · ↑/↓" : "Esc/← Back · ↑/↓ Scroll · Home/End · r Refresh · Read-only";
    if (this.filterMode) return "Enter/Esc Done · Type to filter";
    const clear = this.query ? " · c Clear" : "";
    const arch = this.includeArchive ? "a Hide archive" : "a Archive";
    if (width < 75) return `Esc Close · Enter Open · / Filter${clear} · ${arch} · r`;
    return `Esc Close · ↑/↓ Select · Enter Open · / Filter${clear} · ${arch} · r Refresh`;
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
    const footerRows = 1;
    const header = rows > 1 ? this.header(width, Math.max(1, rows - 2)) : [];
    const scroll = this.activeScroll;
    const footer = new Text("", 0, 0);
    const root = new VStack([
      { component: { render: () => header, invalidate() {} }, basis: header.length, shrink: 0 },
      { component: scroll, basis: 0, grow: 1, minSize: 0 },
      { component: footer, basis: footerRows, shrink: 0 },
    ]);
    const requestRender = () => this.tui.requestRender();
    if (this.page === "list") {
      const size = `${width}x${rows}`;
      if (this.listSize !== undefined && this.listSize !== size && this.matches.length &&
          this.selected >= scroll.scrollTop && this.selected < scroll.scrollTop + scroll.viewportHeight) this.ensureSelected = true;
      this.listSize = size;
    }
    let frame = this.layout.render(root, width, rows, requestRender);
    if (this.page === "list" && this.ensureSelected && scroll.viewportHeight > 0) {
      if (this.selected < scroll.scrollTop) scroll.scrollTo(this.selected);
      else if (this.selected >= scroll.scrollTop + scroll.viewportHeight) scroll.scrollTo(this.selected - scroll.viewportHeight + 1);
      this.ensureSelected = false;
      frame = this.layout.render(root, width, rows, requestRender);
    }
    const contentHeight = this.layout.scrollBox(frame, scroll).children[0].rect.height;
    const position = this.page === "list"
      ? this.matches.length ? `${this.selected + 1}/${this.matches.length}` : "0/0"
      : `${Math.min(contentHeight, scroll.scrollTop + 1)}–${Math.min(contentHeight, scroll.scrollTop + scroll.viewportHeight)}/${contentHeight}`;
    const hints = this.hints(width);
    const busy = this.busy ? " · Loading…" : "";
    footer.setText(this.theme.fg("dim", truncateToWidth(`${hints}${busy} · ${position}`, width, "…")));
    this.frame = this.layout.render(root, width, rows, requestRender);
    this.layout.scrollBox(this.frame, scroll);
    return this.frame.lines.map(line => cell(line, width));
  }
}
