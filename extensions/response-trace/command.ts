import { copyToClipboard, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runOverlay } from "../shared/interaction/overlay.ts";
import { loadNativeLayout, type NativeLayout } from "../shared/scroll-panel/native-layout.ts";
import { collectRecords, traceJsonl } from "./records.ts";
import { TracePicker } from "./picker.ts";

export type TraceCopy = (text: string) => Promise<void>;
export interface TraceCommandOptions { loadLayout?: () => Promise<NativeLayout> }

export function registerTraceCommand(pi: ExtensionAPI, copy: TraceCopy = copyToClipboard, options: TraceCommandOptions = {}): void {
    let operation: AbortController | undefined;
    const close = () => { operation?.abort(); operation = undefined; };
    pi.on("session_start", close);
    pi.on("session_shutdown", close);
    pi.registerCommand("trace", {
        description: "查看 LLM 响应 trace 记录并以 JSONL 复制",
        handler: async (_args, ctx: ExtensionCommandContext) => {
            if (!ctx.hasUI || ctx.mode !== "tui") {
                ctx.ui.notify("Response Trace: /trace requires interactive TUI mode", "warning");
                return;
            }
            if (operation) return;
            const records = collectRecords(ctx.sessionManager);
            if (!records.length) {
                ctx.ui.notify("Response Trace: no response records on this branch", "info");
                return;
            }
            const controller = new AbortController();
            operation = controller;
            const current = () => operation === controller && !controller.signal.aborted;
            try {
                const layout = await (options.loadLayout ?? loadNativeLayout)();
                if (!current()) return;
                const result = await runOverlay<readonly number[]>(ctx, {
                    signal: controller.signal, isCurrent: current,
                    overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 },
                    create(tui, theme, keys, interaction) {
                        return new TracePicker({ records, theme, keys, tui, layout,
                            done: selected => selected ? interaction.complete(selected) : interaction.cancel(),
                            unavailable: error => { if (interaction.isCurrent()) ctx.ui.notify(error.message, "error"); },
                            copy: async indices => {
                                if (!interaction.isCurrent()) return;
                                try { await copy(traceJsonl(indices.map(index => records[index]!))); }
                                catch (error) {
                                    if (interaction.isCurrent()) ctx.ui.notify(`Response Trace: copy failed: ${error instanceof Error ? error.message : String(error)}`, "error");
                                    throw error;
                                }
                            },
                        });
                    },
                });
                if (!current()) return;
                if (result.kind === "error") throw result.error;
                if (result.kind === "completed") {
                    const count = result.value.length;
                    ctx.ui.notify(`Response Trace: copied ${count} record${count === 1 ? "" : "s"} as JSONL`, "info");
                }
            } catch (error) {
                if (current()) ctx.ui.notify(`Response Trace: could not open picker: ${error instanceof Error ? error.message : String(error)}`, "error");
            } finally {
                if (operation === controller) operation = undefined;
            }
        },
    });
}
