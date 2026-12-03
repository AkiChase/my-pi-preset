import type { Theme } from "@earendil-works/pi-coding-agent";
import { ScrollView, Text, VStack, isKeyRelease, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, Focusable, KeybindingsManager, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { layoutError, type NativeFrame, type NativeLayout, type NativeLayoutError } from "../shared/scroll-panel/native-layout.ts";
import { consumeWheel } from "../shared/scroll-panel/wheel.ts";
import type { TraceRecord } from "./records.ts";

export interface TracePickerArgs {
    records: readonly TraceRecord[];
    theme: Theme;
    keys: KeybindingsManager;
    tui: Pick<TUI, "terminal" | "requestRender">;
    layout: NativeLayout;
    copy: (indices: readonly number[]) => Promise<void>;
    done: (selected: readonly number[] | undefined) => void;
    unavailable: (error: NativeLayoutError) => void;
}

function clean(value: string): string {
    return stripTerminalSequences(value).replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
}
function oneLine(value: string): string { return clean(value).replace(/\s+/gu, " ").trim(); }
function cell(value: string, width: number): string {
    const clipped = truncateToWidth(value, width, "…");
    return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}
/** Strings display as-is; other JSON values display compactly. */
function attributeText(value: unknown): string {
    if (typeof value === "string") return value;
    try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}
function fitPreviews(previews: readonly string[], width: number): string {
    if (previews.length === 1) return truncateToWidth(oneLine(previews[0]!), width, "…");
    const fitted: string[] = [];
    let used = 0;
    for (const preview of previews) {
        const text = oneLine(preview);
        const needed = visibleWidth(text) + (fitted.length ? 3 : 0);
        if (used + needed > width) break;
        fitted.push(text); used += needed;
    }
    return fitted.join(" · ") || "…";
}

/** Snapshot-only browser. Native ScrollViews own clipping, bounds and scrollbar geometry. */
export class TracePicker implements Component, Focusable {
    focused = false;
    private readonly selected = new Set<number>();
    private cursor = 0;
    private page: "list" | "detail" = "list";
    private readonly listScroll: ScrollView;
    private detailScroll: ScrollView;
    private frame?: NativeFrame;
    private size?: string;
    private ensureSelected = true;
    private ended = false;
    private pending?: Promise<void>;
    private notice?: string;
    private detailVersion = 0;
    private listCache?: { key: string; lines: string[] };
    private detailCache?: { key: string; lines: string[] };

    private readonly args: TracePickerArgs;
    constructor(args: TracePickerArgs) {
        this.args = args;
        this.listScroll = this.scroll(width => this.listBody(width));
        this.detailScroll = this.scroll(width => this.detailBody(width));
    }
    private scroll(render: (width: number) => string[]): ScrollView {
        return new ScrollView({ render, invalidate: () => this.invalidate() }, {
            follow: "none", overscroll: "contain", scrollbar: "always",
            scrollbarTrackStyle: text => this.args.theme.fg("dim", text),
            scrollbarThumbStyle: text => this.args.theme.fg("accent", text),
        });
    }
    private get activeScroll(): ScrollView { return this.page === "list" ? this.listScroll : this.detailScroll; }
    invalidate(): void { this.listCache = undefined; this.detailCache = undefined; this.frame = undefined; }
    private changed(): void { this.invalidate(); this.args.tui.requestRender(); }
    private listBody(width: number): string[] {
        const key = `${width}:${this.cursor}:${[...this.selected].join(",")}`;
        if (this.listCache?.key === key) return this.listCache.lines;
        const theme = this.args.theme;
        const lines = this.args.records.map((record, index) => {
            const prefix = `${this.selected.has(index) ? "[x]" : "[ ]"} ${oneLine(record.data.receivedAt.slice(11, 19))} ${record.data.status ?? "—"} `;
            const available = Math.max(0, width - visibleWidth(prefix));
            const header = Object.entries(record.data.attributes).map(([name, value]) => `${oneLine(name)}: ${oneLine(attributeText(value))}`).join(" · ");
            const budget = Math.min(visibleWidth(header), Math.floor(available / 2), Math.max(0, available - 35));
            const shownHeader = truncateToWidth(header, budget, "…");
            const separator = available - visibleWidth(shownHeader) >= 4 ? " | " : " ";
            const previewWidth = Math.max(0, available - visibleWidth(shownHeader) - visibleWidth(separator));
            const preview = previewWidth ? fitPreviews(record.previews, previewWidth) : "";
            const line = truncateToWidth(`${prefix}${shownHeader}${separator}${preview}`, width, "…");
            return index === this.cursor ? theme.bg("selectedBg", theme.fg("text", cell(line, width))) : theme.fg("muted", line);
        });
        if (!lines.length) lines.push(theme.fg("muted", "(no records)"));
        this.listCache = { key, lines }; return lines;
    }
    private detailBody(width: number): string[] {
        const key = `${width}:${this.cursor}`;
        if (this.detailCache?.key === key) return this.detailCache.lines;
        const record = this.args.records[this.cursor];
        if (!record) return [];
        const theme = this.args.theme;
        const lines: string[] = [];
        const wrapped = (value: string, indent = 0, color: "text" | "muted" = "text") => {
            const padding = " ".repeat(Math.min(indent, Math.max(0, width - 1)));
            for (const line of wrapTextWithAnsi(clean(value), Math.max(1, width - padding.length))) lines.push(theme.fg(color, padding + line));
        };
        const heading = (value: string) => lines.push(...wrapTextWithAnsi(theme.fg("accent", value), width));
        const field = (label: string, value: string) => {
            if (width >= 32) wrapped(`${label.padEnd(11)}${value}`);
            else { wrapped(label, 0, "muted"); wrapped(value, 2); }
        };
        const attributes = Object.entries(record.data.attributes);
        heading(`Attributes · ${attributes.length}`);
        if (!attributes.length) wrapped("No attributes", 0, "muted");
        for (const [name, value] of attributes) {
            wrapped(name, 0, "muted"); wrapped(attributeText(value) || "(empty)", 2); lines.push("");
        }
        if (record.data.truncated?.length) { wrapped(`Truncated: ${record.data.truncated.join(", ")}`, 0, "muted"); lines.push(""); }
        heading("Response");
        field("Time (UTC)", new Date(record.data.receivedAt).toISOString());
        field("Status", record.data.status === undefined ? "—" : String(record.data.status));
        field("Provider", record.data.provider || "—");
        field("API", record.data.api || "—");
        field("Model", record.data.model || "—");
        field("Entry ID", record.data.targetEntryId);
        lines.push(""); heading("Reply / tool previews");
        wrapped("Tool arguments may be abbreviated", 0, "muted");
        for (const preview of record.previews) { wrapped(preview, 2); lines.push(""); }
        this.detailCache = { key, lines }; return lines;
    }
    private ensureFrame(): NativeFrame {
        const { terminal } = this.args.tui;
        const width = Math.max(1, Math.floor(terminal.columns || this.frame?.width || 80));
        const rows = Math.max(1, Math.floor(terminal.rows || 24));
        if (!this.frame || this.frame.width !== width || this.frame.height !== rows || this.ensureSelected) this.renderFrame(width, rows);
        return this.frame!;
    }
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        if (this.ended || event.type !== "wheel") return undefined;
        try {
            const result = consumeWheel(event, this.args.layout.scrollBox(this.ensureFrame(), this.activeScroll).clip, this.activeScroll);
            this.args.tui.requestRender(); return result;
        } catch (cause) { this.refuse(cause); return { handled: true }; }
    }
    handleInput(data: string): void {
        if (this.ended || isKeyRelease(data)) return;
        try { this.applyInput(data); } catch (cause) { this.refuse(cause); }
    }
    private applyInput(data: string): void {
        if (matchesKey(data, "ctrl+c")) { this.finish(undefined); return; }
        if (matchesKey(data, "escape") || (this.page === "detail" && matchesKey(data, "left"))) {
            if (this.page === "list") this.finish(undefined);
            else { this.page = "list"; this.detailVersion++; this.notice = undefined; this.changed(); }
            return;
        }
        if (data === "y") { this.copy(); return; }
        this.ensureFrame();
        const delta = Math.max(1, this.activeScroll.viewportHeight);
        if (this.page === "detail") {
            if (matchesKey(data, "up") || data === "k") this.detailScroll.scrollBy(-1);
            else if (matchesKey(data, "down") || data === "j") this.detailScroll.scrollBy(1);
            else if (matchesKey(data, "pageUp")) this.detailScroll.scrollBy(-delta);
            else if (matchesKey(data, "pageDown")) this.detailScroll.scrollBy(delta);
            else if (matchesKey(data, "home")) this.detailScroll.scrollToStart();
            else if (matchesKey(data, "end")) this.detailScroll.scrollToEnd();
            else return;
        } else {
            if (matchesKey(data, "shift+up")) this.move(this.cursor - 1, true);
            else if (matchesKey(data, "shift+down")) this.move(this.cursor + 1, true);
            else if (matchesKey(data, "up") || data === "k" || this.args.keys.matches(data, "tui.select.up")) this.move(this.cursor - 1);
            else if (matchesKey(data, "down") || data === "j" || this.args.keys.matches(data, "tui.select.down")) this.move(this.cursor + 1);
            else if (matchesKey(data, "pageUp")) this.move(this.cursor - delta);
            else if (matchesKey(data, "pageDown")) this.move(this.cursor + delta);
            else if (matchesKey(data, "home")) this.move(0);
            else if (matchesKey(data, "end")) this.move(this.args.records.length - 1);
            else if (data === " " && this.args.records.length) {
                if (this.selected.has(this.cursor)) this.selected.delete(this.cursor); else this.selected.add(this.cursor);
            } else if (data === "a") {
                if (this.selected.size === this.args.records.length) this.selected.clear();
                else this.args.records.forEach((_record, index) => this.selected.add(index));
            } else if (matchesKey(data, "enter") && this.args.records.length) {
                this.page = "detail"; this.detailVersion++; this.notice = undefined;
                this.detailScroll = this.scroll(width => this.detailBody(width));
            } else return;
        }
        this.changed();
    }
    private move(index: number, select = false): void {
        const next = Math.max(0, Math.min(this.args.records.length - 1, index));
        if (select && next !== this.cursor) this.selected.add(next);
        this.cursor = next; this.ensureSelected = true;
    }
    private copy(): void {
        if (this.pending || !this.args.records.length) return;
        const detail = this.page === "detail";
        const indices = detail || !this.selected.size ? [this.cursor] : [...this.selected].sort((a, b) => a - b);
        const version = this.detailVersion;
        this.notice = "Copying…";
        // Set the busy promise before invoking external code, including synchronous reentry.
        this.pending = Promise.resolve().then(() => {
            if (!this.ended) return this.args.copy(indices);
        }).then(() => {
            if (this.ended) return;
            if (!detail) this.finish(indices);
            else if (this.page === "detail" && version === this.detailVersion) this.notice = "Copied 1 record as JSONL";
        }, error => {
            if (!this.ended && (!detail || (this.page === "detail" && version === this.detailVersion)))
                this.notice = `Copy failed: ${oneLine(error instanceof Error ? error.message : String(error))}`;
        }).finally(() => {
            this.pending = undefined;
            if (!this.ended) this.changed();
        });
        this.changed();
    }
    async waitForPending(): Promise<void> { await this.pending; }
    private finish(selected: readonly number[] | undefined): void {
        if (this.ended) return;
        this.dispose(); this.args.done(selected);
    }
    dispose(): void { this.ended = true; this.focused = false; this.frame = undefined; }
    private refuse(cause: unknown): NativeLayoutError {
        const error = layoutError(cause, "Response Trace");
        if (!this.ended) {
            try { this.args.unavailable(error); } catch { /* Host may already be closing. */ }
            try { this.finish(undefined); } catch { /* Do not throw through the renderer. */ }
        }
        return error;
    }
    render(width: number): string[] {
        if (width < 1) return [];
        const rows = Math.max(1, Math.floor(this.args.tui.terminal.rows || 24));
        try { return this.renderFrame(Math.floor(width), rows); }
        catch (cause) {
            const error = this.refuse(cause);
            return Array.from({ length: rows }, (_, index) => cell(index ? "" : error.message, Math.floor(width)));
        }
    }
    private renderFrame(width: number, rows: number): string[] {
        const { theme, layout, records, tui } = this.args;
        const detail = this.page === "detail";
        const scroll = this.activeScroll;
        const size = `${width}x${rows}`;
        if (!detail && this.size && this.size !== size && this.cursor >= scroll.scrollTop && this.cursor < scroll.scrollTop + scroll.viewportHeight) this.ensureSelected = true;
        if (!detail) this.size = size;
        const header: string[] = [];
        if (rows >= 3) header.push(theme.fg("accent", truncateToWidth(detail ? `Response Trace · Detail · ${this.cursor + 1}/${records.length}` : `Response Trace · ${this.selected.size}/${records.length} selected`, width, "…")));
        if (detail && rows >= 7) {
            const data = records[this.cursor]!.data;
            const status = data.status;
            const color = status === undefined ? "muted" : status >= 500 ? "error" : status >= 400 ? "warning" : status < 300 ? "success" : "accent";
            header.push(truncateToWidth(theme.fg(color, `${status ?? "—"}`) + theme.fg("muted", ` · ${new Date(data.receivedAt).toISOString().replace("T", " ").replace("Z", " UTC")}`), width, "…"));
        }
        if (rows >= 8) header.push(theme.fg("dim", "─".repeat(width)));
        const footerRows = rows >= 5 ? 2 : 1;
        const footer = new Text("", 0, 0);
        const root = new VStack([
            { component: { render: () => header, invalidate() {} }, basis: header.length, shrink: 0 },
            { component: scroll, basis: 0, grow: 1, minSize: 0 },
            { component: footer, basis: footerRows, shrink: 0 },
        ]);
        const render = () => layout.render(root, width, rows, () => tui.requestRender());
        let frame = render();
        if (!detail && this.ensureSelected && scroll.viewportHeight > 0) {
            if (this.cursor < scroll.scrollTop) scroll.scrollTo(this.cursor);
            else if (this.cursor >= scroll.scrollTop + scroll.viewportHeight) scroll.scrollTo(this.cursor - scroll.viewportHeight + 1);
            this.ensureSelected = false; frame = render();
        }
        const contentHeight = layout.scrollBox(frame, scroll).children[0]!.rect.height;
        const position = detail ? `Lines ${Math.min(contentHeight, scroll.scrollTop + 1)}–${Math.min(contentHeight, scroll.scrollTop + scroll.viewportHeight)}/${contentHeight}` : `${records.length ? this.cursor + 1 : 0}/${records.length}`;
        const action = detail ? "record" : this.selected.size ? "selected" : "current";
        const first = `Esc${detail ? "/← Back" : " Close"} · y Copy ${action}${detail ? "" : " · Enter Detail"} · ${position}`;
        const second = this.notice ?? (detail ? "↑/↓ Scroll · PgUp/PgDn · Home/End" : "↑/↓ Move · PgUp/PgDn · Home/End · Space Toggle · a All/none · Shift+↑/↓ Range");
        footer.setText([first, ...(footerRows > 1 ? [second] : [])].map(line => theme.fg("dim", truncateToWidth(line, width, "…"))).join("\n"));
        this.frame = render(); layout.scrollBox(this.frame, scroll);
        return this.frame.lines.map(line => cell(line, width));
    }
    get viewport() {
        return { cursor: this.cursor, offset: this.listScroll.scrollTop, visibleRecords: this.listScroll.viewportHeight,
            page: this.page, detailOffset: this.detailScroll.scrollTop, selected: [...this.selected].sort((a, b) => a - b), busy: !!this.pending };
    }
}
