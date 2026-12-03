import { Theme, type ThemeColor, type ThemeBg } from "@earendil-works/pi-coding-agent";
import type { KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import { loadNativeLayout } from "../../shared/scroll-panel/native-layout.ts";
import type { TraceRecord } from "../records.ts";

export const layout = await loadNativeLayout();
export const keys = { matches: () => false } as unknown as KeybindingsManager;
export const input = { up: "\x1b[A", down: "\x1b[B", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F", pgUp: "\x1b[5~", pgDown: "\x1b[6~", enter: "\r", escape: "\x1b", shiftUp: "\x1b[1;2A", shiftDown: "\x1b[1;2B" };
export function theme(appearance: "light" | "dark" = "dark") {
    const fg = Object.fromEntries(["text", "muted", "accent", "dim", "success", "warning", "error", "thinkingXhigh"].map(key => [key, appearance === "dark" ? "#abcdef" : "#123456"])) as Record<ThemeColor, string>;
    return new Theme(fg, { selectedBg: "#333333" } as Record<ThemeBg, string>, "truecolor", { appearance });
}
type TestTui = Pick<TUI, "requestRender"> & { terminal: TUI["terminal"] & { rows: number; columns: number }; renders: number };
export function tui(rows = 12, columns = 80): TestTui {
    return { terminal: { rows, columns }, renders: 0, requestRender() { this.renders++; } } as TestTui;
}
export const record = (id: string): TraceRecord => ({ entryId: id, previews: [`reply ${id}`],
    data: { version: 2, targetEntryId: `assistant-${id}`, status: 200, attributes: { "x-trace-id": id },
        provider: "p", api: "a", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" } });
