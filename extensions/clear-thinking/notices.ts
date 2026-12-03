import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { matchSignatureError } from "./matcher.ts";
import { CHECKPOINT_TYPE, COMMITTED_TYPE, type Checkpoint } from "./session.ts";

export const HINT_TYPE = "preset.clear-thinking.hint.v1";
export const HINT_TEXT = "Signature-related error detected. Try /clear-thinking (confirmation required).";

export function registerNotices(pi: ExtensionAPI): () => void {
    let candidate: { manager: ExtensionContext["sessionManager"]; file: string | undefined; entryId?: string } | undefined;
    const shown = new Set<string>();
    const reset = () => { candidate = undefined; };
    pi.registerEntryRenderer(HINT_TYPE, (_entry, _options, theme) => new Text(theme.fg("warning", HINT_TEXT), 0, 0));
    pi.registerEntryRenderer(COMMITTED_TYPE, (_entry, _options, theme) => new Text(theme.fg("warning",
        "Cleanup committed on disk. If session refresh fails, the runtime may be stale; reopen this session before continuing."), 0, 0));
    pi.registerEntryRenderer<Checkpoint>(CHECKPOINT_TYPE, (entry, _options, theme) => {
        if (!entry.data?.counts) return undefined;
        // A checkpoint can survive a pre-commit failure. Never render it as successful deletion.
        return new Text(theme.fg("dim", `Cleanup checkpoint: ${entry.data.counts.thinkingBlocks} thinking blocks and ${entry.data.counts.toolCallSignatures} tool-call signatures requested.`), 0, 0);
    });
    pi.on("message_start", reset);
    pi.on("message_end", (event, ctx) => {
        reset();
        if (event.message.role === "assistant" && event.message.stopReason === "error" && matchSignatureError(event.message.errorMessage ?? "")) {
            candidate = { manager: ctx.sessionManager, file: ctx.sessionManager.getSessionFile() };
        }
    });
    pi.on("turn_end", (event, ctx) => {
        if (candidate && ctx.sessionManager === candidate.manager && event.message.role === "assistant" &&
            event.message.stopReason === "error" && matchSignatureError(event.message.errorMessage ?? "")) {
            candidate.entryId = event.messageEntryId;
        } else reset();
    });
    pi.on("agent_settled", (event, ctx) => {
        const pending = candidate; reset();
        if (!pending?.entryId || event.aborted || pending.manager !== ctx.sessionManager || pending.file !== ctx.sessionManager.getSessionFile() || ctx.hasPendingMessages()) return;
        const branch = ctx.sessionManager.getBranch();
        const last = branch.findLast(entry => entry.type === "message" || entry.type === "custom_message" || entry.type === "context_edit");
        if (!last || last.type !== "message" || last.id !== pending.entryId || last.message.role !== "assistant" || last.message.stopReason !== "error") return;
        const kind = matchSignatureError(last.message.errorMessage ?? "");
        if (!kind || shown.has(last.id) || ctx.sessionManager.getEntries().some(entry => entry.type === "custom" && entry.customType === HINT_TYPE &&
            (entry.data as { sourceEntryId?: string } | undefined)?.sourceEntryId === last.id)) return;
        shown.add(last.id);
        try { pi.appendEntry(HINT_TYPE, { sourceEntryId: last.id, kind }); }
        catch { ctx.ui.notify(HINT_TEXT, "warning"); }
    });
    pi.on("session_start", (_event, ctx) => {
        reset(); shown.clear();
        for (const entry of ctx.sessionManager.getEntries()) {
            const source = entry.type === "custom" && entry.customType === HINT_TYPE && (entry.data as { sourceEntryId?: unknown } | undefined)?.sourceEntryId;
            if (typeof source === "string") shown.add(source);
        }
    });
    pi.on("session_before_switch", reset);
    pi.on("session_before_fork", reset);
    pi.on("session_before_tree", reset);
    pi.on("session_shutdown", reset);
    pi.on("input", reset);
    pi.on("agent_start", reset);
    return reset;
}
