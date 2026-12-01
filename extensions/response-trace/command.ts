import { copyToClipboard, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { collectRecords, traceJsonl } from "./records.ts";
import { TracePicker } from "./picker.ts";

export type TraceCopy = (text: string) => Promise<void>;

export function registerTraceCommand(pi: ExtensionAPI, copy: TraceCopy = copyToClipboard): void {
    pi.registerCommand("trace", {
        description: "选择 LLM 响应记录并以 JSONL 复制响应头",
        handler: async (_args, ctx: ExtensionCommandContext) => {
            if (!ctx.hasUI || ctx.mode !== "tui") {
                ctx.ui.notify("Response Trace: /trace requires interactive TUI mode", "warning");
                return;
            }
            const records = collectRecords(ctx.sessionManager);
            if (records.length === 0) {
                ctx.ui.notify("Response Trace: no response records on this branch", "info");
                return;
            }
            let selected: readonly number[] | undefined;
            try {
                selected = await ctx.ui.custom<readonly number[] | undefined>((tui, theme, keys, done) =>
                    new TracePicker({ records, theme, keys, rows: tui.terminal.rows, done }));
            } catch (error) {
                ctx.ui.notify(`Response Trace: could not open picker: ${error instanceof Error ? error.message : String(error)}`, "error");
                return;
            }
            if (!selected || selected.length === 0) return;
            try {
                await copy(traceJsonl(selected.map(index => records[index]!)));
                ctx.ui.notify(`Response Trace: copied ${selected.length} record${selected.length === 1 ? "" : "s"} as JSONL`, "info");
            } catch (error) {
                ctx.ui.notify(`Response Trace: copy failed: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
        },
    });
}
