import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, type Component, type KeybindingsManager } from "@earendil-works/pi-tui";
import type { TraceRecord } from "./records.ts";

export interface TracePickerArgs {
    records: readonly TraceRecord[];
    theme: Theme;
    keys: KeybindingsManager;
    done: (selected: readonly number[] | undefined) => void;
    rows: number;
}

function clean(value: string): string {
    return value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
}

function headerSummary(record: TraceRecord): string {
    return Object.entries(record.data.headers).map(([name, value]) => `${name}: ${clean(value)}`).join(" · ");
}

export class TracePicker implements Component {
    private readonly records: readonly TraceRecord[];
    private readonly theme: Theme;
    private readonly keys: KeybindingsManager;
    private readonly done: TracePickerArgs["done"];
    private readonly selected: Set<number>;
    private cursor = 0;
    private offset = 0;
    private height: number;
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

    render(width: number): string[] {
        const columns = Math.max(1, width);
        this.width = columns;
        const rows = Math.max(1, this.height - 4);
        if (this.cursor < this.offset) this.offset = this.cursor;
        if (this.cursor >= this.offset + rows) this.offset = this.cursor - rows + 1;
        this.offset = Math.max(0, Math.min(this.offset, this.records.length - rows));
        const title = this.theme.fg("accent", `Response Trace — ${this.selected.size}/${this.records.length} selected`);
        const hint = this.theme.fg("dim", "↑↓ move · Space select · a all · Enter copy · Esc cancel");
        const lines = [title, ""];
        for (let index = this.offset; index < Math.min(this.records.length, this.offset + rows); index++) {
            const record = this.records[index]!;
            const marker = this.selected.has(index) ? "●" : "○";
            const cursor = index === this.cursor ? "›" : " ";
            const time = clean(record.data.receivedAt.slice(11, 19));
            const status = String(record.data.status);
            const prefix = `${cursor} ${marker} ${time} ${status} `;
            const details = `${headerSummary(record)}  |  ${clean(record.preview)}`;
            const text = truncateToWidth(`${prefix}${details}`, columns, "…");
            lines.push(this.theme.fg(index === this.cursor ? "text" : "muted", text));
        }
        if (this.records.length === 0) lines.push(this.theme.fg("muted", "(no records)"));
        while (lines.length < Math.max(3, this.height - 1)) lines.push("");
        lines.push(hint);
        return lines;
    }

    handleInput(data: string): void {
        if (this.closed) return;
        const up = matchesKey(data, "up") || (data === "k" && !this.keys.matches(data, "tui.select.up")) || this.keys.matches(data, "tui.select.up");
        const down = matchesKey(data, "down") || data === "j" || this.keys.matches(data, "tui.select.down");
        if (up) this.cursor = Math.max(0, this.cursor - 1);
        else if (down) this.cursor = Math.min(this.records.length - 1, this.cursor + 1);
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
    get viewport(): { cursor: number; offset: number; visibleRows: number; width: number } {
        return { cursor: this.cursor, offset: this.offset, visibleRows: Math.max(1, this.height - 4), width: this.width };
    }
}
