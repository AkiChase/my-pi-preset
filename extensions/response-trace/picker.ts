import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, type Component, type KeybindingsManager } from "@earendil-works/pi-tui";
import type { TraceRecord } from "./records.ts";

export interface TracePickerArgs {
    records: readonly TraceRecord[];
    theme: Theme;
    keys: KeybindingsManager;
    done: (selected: readonly number[] | undefined) => void;
    rows: number;
}

function clean(value: string): string {
    return stripTerminalSequences(value).replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
}

function headerSummary(record: TraceRecord): string {
    return Object.entries(record.data.headers).map(([name, value]) => `${name}: ${clean(value)}`).join(" · ");
}

function fitPreviews(previews: readonly string[], width: number): string {
    if (previews.length === 1) return truncateToWidth(clean(previews[0]!), width, "…");
    const fitted: string[] = [];
    let used = 0;
    for (const preview of previews) {
        const text = clean(preview);
        const needed = visibleWidth(text) + (fitted.length ? 3 : 0);
        if (used + needed > width) break;
        fitted.push(text);
        used += needed;
    }
    return fitted.join(" · ") || "…";
}

export class TracePicker implements Component {
    private readonly records: readonly TraceRecord[];
    private readonly theme: Theme;
    private readonly keys: KeybindingsManager;
    private readonly done: TracePickerArgs["done"];
    private readonly selected: Set<number>;
    private cursor = 0;
    private offset = 0;
    private readonly height: number;
    private width = 1;
    private closed = false;

    constructor(args: TracePickerArgs) {
        this.records = args.records;
        this.theme = args.theme;
        this.keys = args.keys;
        this.done = args.done;
        this.selected = new Set();
        this.height = args.rows;
    }

    invalidate(): void {}

    private get visibleRecords(): number {
        return Math.max(1, this.height - 4);
    }

    private row(index: number, text: string): string {
        const padded = text + " ".repeat(Math.max(0, this.width - visibleWidth(text)));
        return index === this.cursor ? this.theme.bg("selectedBg", padded) : text;
    }

    render(width: number): string[] {
        this.width = Math.max(1, width);
        const rows = this.visibleRecords;
        if (this.cursor < this.offset) this.offset = this.cursor;
        if (this.cursor >= this.offset + rows) this.offset = this.cursor - rows + 1;
        this.offset = Math.max(0, Math.min(this.offset, this.records.length - rows));
        const title = this.theme.fg("accent", `Response Trace — ${this.selected.size}/${this.records.length} selected`);
        const lines = [title, ""];
        for (let index = this.offset; index < Math.min(this.records.length, this.offset + rows); index++) {
            const record = this.records[index]!;
            const marker = this.selected.has(index) ? "[x]" : "[ ]";
            const time = clean(record.data.receivedAt.slice(11, 19));
            const prefix = `${marker} ${time} ${record.data.status} `;
            const available = Math.max(0, this.width - visibleWidth(prefix));
            const header = headerSummary(record);
            const headerBudget = Math.min(visibleWidth(header), Math.floor(available / 2), Math.max(0, available - 35));
            const shownHeader = truncateToWidth(header, headerBudget, "…");
            const separator = available - visibleWidth(shownHeader) >= 4 ? " | " : " ";
            const previewWidth = Math.max(0, available - visibleWidth(shownHeader) - visibleWidth(separator));
            const preview = previewWidth > 0 ? fitPreviews(record.previews, previewWidth) : "";
            const line = truncateToWidth(`${prefix}${shownHeader}${separator}${preview}`, this.width, "…");
            lines.push(this.row(index, this.theme.fg(index === this.cursor ? "text" : "muted", line)));
        }
        if (this.records.length === 0) lines.push(this.theme.fg("muted", "(no records)"));
        while (lines.length < Math.max(3, this.height - 1)) lines.push("");
        const hint = "↑↓ move · Shift+↑↓ range · Space toggle · a all/none · Enter copy · Esc cancel";
        lines.push(this.theme.fg("dim", truncateToWidth(hint, this.width, "…")));
        return lines;
    }

    private move(delta: number, select: boolean): void {
        const next = Math.max(0, Math.min(this.records.length - 1, this.cursor + delta));
        if (next === this.cursor) return;
        this.cursor = next;
        if (select) this.selected.add(next);
    }

    handleInput(data: string): void {
        if (this.closed) return;
        if (matchesKey(data, "shift+up")) this.move(-1, true);
        else if (matchesKey(data, "shift+down")) this.move(1, true);
        else if (matchesKey(data, "up") || data === "k" || this.keys.matches(data, "tui.select.up")) this.move(-1, false);
        else if (matchesKey(data, "down") || data === "j" || this.keys.matches(data, "tui.select.down")) this.move(1, false);
        else if (data === " ") {
            if (this.selected.has(this.cursor)) this.selected.delete(this.cursor);
            else this.selected.add(this.cursor);
        } else if (data === "a") {
            if (this.selected.size === this.records.length) this.selected.clear();
            else this.records.forEach((_record, index) => this.selected.add(index));
        } else if (matchesKey(data, "return") || matchesKey(data, "enter") || data === "\r") {
            const result = this.selected.size ? [...this.selected].sort((a, b) => a - b) : [this.cursor];
            this.finish(result);
            return;
        } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "\u0003") {
            this.finish(undefined);
            return;
        }
        this.offset = Math.max(0, Math.min(this.offset, this.records.length - 1));
    }

    private finish(selected: readonly number[] | undefined): void {
        if (this.closed) return;
        this.closed = true;
        this.done(selected);
    }

    dispose(): void {
        this.finish(undefined);
    }

    /** Exposed for layout tests without manufacturing terminal input. */
    get viewport(): { cursor: number; offset: number; visibleRecords: number; width: number } {
        return { cursor: this.cursor, offset: this.offset, visibleRecords: this.visibleRecords, width: this.width };
    }
}
