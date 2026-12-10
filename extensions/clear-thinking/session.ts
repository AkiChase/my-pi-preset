import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";
import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hasCleanup, planCleanup, type CleanupCounts } from "./scrub.ts";
import { readSnapshot, type FileSnapshot } from "./store.ts";

export const CHECKPOINT_TYPE = "preset.clear-thinking.checkpoint.v1";
export const COMMITTED_TYPE = "preset.clear-thinking.committed.v1";
export interface CommittedNotice { operationId: string; checkpointId: string; counts: CleanupCounts }
export type RefreshResult = { success: true } | { success: false; message: string };
const INCOMPLETE = "Cleanup committed on disk, but post-commit refresh is incomplete. Reopen this session before continuing.";
export function incompleteRefreshMessage(error: unknown): string {
    const detail = error instanceof Error ? error.message : "Refresh failed";
    return detail.startsWith(INCOMPLETE) ? detail : `${INCOMPLETE} ${detail}`;
}
export interface Checkpoint { operationId: string; anchor: string | null; counts: CleanupCounts }
export interface Selection { model: string | undefined; thinking: ExtensionContext["thinkingLevel"] }
export const selection = (ctx: ExtensionContext): Selection => ({ model: ctx.model && `${ctx.model.provider}/${ctx.model.id}`, thinking: ctx.thinkingLevel });

function entriesMatchDisk(memory: readonly unknown[], disk: readonly unknown[]): boolean {
    if (memory.length !== disk.length) return false;
    for (let i = 0; i < memory.length; i++) {
        if (isDeepStrictEqual(memory[i], disk[i])) continue;
        try {
            const serialized = JSON.stringify(memory[i]);
            if (serialized === undefined || !isDeepStrictEqual(JSON.parse(serialized), disk[i])) return false;
        } catch {
            return false;
        }
    }
    return true;
}

export function verifyDisk(ctx: ExtensionContext, snapshot: FileSnapshot): ReturnType<typeof planCleanup> {
    const plan = planCleanup(snapshot.text);
    if (ctx.sessionManager.getSessionId() !== plan.sessionId ||
        !ctx.sessionManager.getSessionFile() || resolve(ctx.sessionManager.getSessionFile()!) !== snapshot.path ||
        !entriesMatchDisk(ctx.sessionManager.getEntries(), plan.entries)) throw new Error("Session memory and disk differ; reopen this session before clearing");
    return plan;
}

/** Expected verification failures stay inside the last fresh UI; TUI treats switch rejection as fatal. */
export async function refreshSession(ctx: ExtensionCommandContext, committed: FileSnapshot, checkpointId: string, checkpoint: Checkpoint, expected: Selection): Promise<RefreshResult> {
    const file = committed.path;
    const readCommitted = () => {
        const snapshot = readSnapshot(file);
        if (snapshot.dev !== committed.dev || snapshot.ino !== committed.ino || snapshot.mode !== committed.mode || snapshot.uid !== committed.uid || snapshot.gid !== committed.gid || !snapshot.text.startsWith(committed.text)) {
            throw new Error("Committed session records or file identity changed during refresh");
        }
        return snapshot;
    };
    async function open(current: ExtensionCommandContext, attempt: number): Promise<RefreshResult> {
        let outcome: RefreshResult | undefined;
        const result = await current.switchSession(file, { withSession: async fresh => {
            let reopen = false;
            try {
                const snapshot = readCommitted();
                const plan = planCleanup(snapshot.text);
                if (fresh.sessionManager.getSessionId() !== plan.sessionId || resolve(fresh.sessionManager.getSessionFile() ?? "") !== resolve(file)) throw new Error("Replacement session identity changed");
                if (!entriesMatchDisk(fresh.sessionManager.getEntries(), plan.entries)) {
                    if (attempt < 2) reopen = true;
                    else throw new Error("Shutdown/start entries did not converge after two opens");
                } else {
                    const stored = fresh.sessionManager.getEntry(checkpointId);
                    if (!stored || stored.type !== "custom" || stored.customType !== CHECKPOINT_TYPE || stored.parentId !== checkpoint.anchor || !isDeepStrictEqual(stored.data, checkpoint)) throw new Error("Cleanup checkpoint changed");
                    if (!fresh.sessionManager.getBranch().some(entry => entry.id === checkpointId)) {
                        const navigation = await fresh.navigateTree(checkpointId, { summarize: false });
                        if (navigation.cancelled) throw new Error("Checkpoint navigation cancelled");
                    }
                    const final = verifyDisk(fresh, readCommitted());
                    if (!fresh.sessionManager.getBranch().some(entry => entry.id === checkpointId)) throw new Error("Original branch was not restored");
                    if (hasCleanup(final.counts)) throw new Error("New thinking/signatures were appended during refresh and were preserved");
                    if (!isDeepStrictEqual(selection(fresh), expected)) throw new Error("Model or thinking level changed during refresh");
                    if (!fresh.isIdle() || fresh.hasPendingMessages()) throw new Error("The replacement session is busy");
                    fresh.ui.notify(`Cleared ${checkpoint.counts.thinkingBlocks} thinking blocks and ${checkpoint.counts.toolCallSignatures} tool-call signatures across all branches. Session reloaded.`, "info");
                    outcome = { success: true };
                }
            } catch (error) {
                outcome = { success: false, message: incompleteRefreshMessage(error) };
                // Do not reject expected verification failures through native handleResumeSession.
                try { fresh.ui.notify(outcome.message, "error"); }
                catch { outcome = { success: false, message: `${outcome.message} The notification sink also failed.` }; }
            }
            // A second switch invalidates this fresh context. Never use it again, even on failure.
            if (reopen) outcome = await open(fresh, attempt + 1);
        } });
        if (result.cancelled) return { success: false, message: incompleteRefreshMessage(new Error("Session switch cancelled")) };
        if (!outcome) return { success: false, message: incompleteRefreshMessage(new Error("Host did not provide a fresh replacement context")) };
        return outcome;
    }
    return open(ctx, 1);
}
