import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";
import { buildSessionContext, VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDialogOwner } from "../shared/interaction/dialog.ts";
import { hasCleanup, planCleanup } from "./scrub.ts";
import { assertUnchanged, commitCleanup, readSnapshot } from "./store.ts";
import { CHECKPOINT_TYPE, COMMITTED_TYPE, incompleteRefreshMessage, refreshSession, selection, verifyDisk, type Checkpoint, type CommittedNotice } from "./session.ts";
import { registerNotices } from "./notices.ts";

/** Hosts whose persistence/refresh behavior the SDK host suites verified. Add a version only
 *  after running those suites against it; type compatibility alone is not evidence. */
export const SUPPORTED_HOST_VERSIONS: readonly string[] = Object.freeze(["1.7.0", "1.8.0"]);
export const SUPPORTED_HOST_VERSION = SUPPORTED_HOST_VERSIONS.at(-1)!;

export default function clearThinking(pi: ExtensionAPI, hostVersion = VERSION): void {
    const dialogs = createDialogOwner();
    const resetNotices = registerNotices(pi);
    let generation = 0;
    const cancel = () => { generation++; dialogs.cancel(); resetNotices(); };
    pi.on("session_before_switch", cancel);
    pi.on("session_before_fork", cancel);
    pi.on("session_before_tree", cancel);
    pi.on("session_shutdown", cancel);
    pi.on("session_start", cancel);
    pi.on("agent_start", cancel);
    pi.on("session_before_compact", cancel);

    pi.registerCommand("clear-thinking", {
        description: "Permanently remove thinking blocks and tool-call signatures from all session branches (confirmation required)",
        handler: async (args, ctx) => {
            cancel();
            const ticket = generation;
            const manager = ctx.sessionManager;
            const sessionId = manager.getSessionId();
            const file = manager.getSessionFile();
            const current = () => {
                try { return generation === ticket && ctx.sessionManager === manager && manager.getSessionId() === sessionId && manager.getSessionFile() === file; }
                catch { return false; }
            };
            let committed = false;
            let checkpointAttempted = false;
            try {
                if (args.trim()) throw new Error("Usage: /clear-thinking (no arguments)");
                if (!SUPPORTED_HOST_VERSIONS.includes(hostVersion)) throw new Error(`Permanent cleanup is verified only on Pi ${SUPPORTED_HOST_VERSIONS.join(", ")}; this host is ${hostVersion}`);
                if (!ctx.hasUI || typeof ctx.ui.select !== "function" || typeof ctx.switchSession !== "function") throw new Error("Cleanup requires a dialog-capable host with fresh session switching");
                if (!file) throw new Error("This session has no persisted file to clear");
                // Use the official idle contract; the accepted SDK input-preflight gap is documented.
                await ctx.waitForIdle();
                if (!current()) return;
                if (!ctx.isIdle() || ctx.hasPendingMessages()) throw new Error("Wait until the session and its queues are idle");
                const snapshot = readSnapshot(file);
                const plan = verifyDisk(ctx, snapshot);
                if (!hasCleanup(plan.counts)) { ctx.ui.notify("Nothing to clear. No thinking blocks or tool-call signatures were found.", "info"); return; }
                if (!snapshot.text.endsWith("\n")) throw new Error("Session file must end with a newline before adding a cleanup checkpoint");
                const anchor = manager.getLeafId();
                const expected = selection(ctx);
                const branch = manager.getBranch();
                const context = buildSessionContext(manager.getEntries(), anchor);
                if ((context.model && `${context.model.provider}/${context.model.modelId}` !== expected.model) ||
                    (branch.some(entry => entry.type === "thinking_level_change") && context.thinkingLevel !== expected.thinking)) {
                    throw new Error("Active model/thinking differs from the selected branch; reselect them on this branch before clearing");
                }
                const admitted = () => current() && ctx.isIdle() && !ctx.hasPendingMessages() && manager.getLeafId() === anchor && isDeepStrictEqual(selection(ctx), expected);
                const answer = await dialogs.run(ctx, { isCurrent: admitted }, flow => flow.select(`Permanently clear thinking?\nSession: ${sessionId}\nFile: ${resolve(file)}\nScope: all branches (${plan.counts.branches} terminal branches at preview)\nThinking blocks: ${plan.counts.thinkingBlocks} (${plan.counts.redactedBlocks} marked redacted)\nTool-call signatures: ${plan.counts.toolCallSignatures}\nAffected entries: ${plan.counts.affectedEntries}\n\nThis is permanent and cannot be undone in Pi. No backup will be created. Text, tool calls, arguments and results are preserved. The session will be reopened; refresh may fail after deletion if other extensions append records. Continue?`, ["Cancel", "Clear permanently"]));
                if (answer.kind === "stale" || answer.kind === "cancelled") return;
                if (answer.kind === "error") throw answer.error;
                if (answer.kind !== "completed") throw new Error("Confirmation is unavailable in this host");
                if (answer.value !== "Clear permanently") { ctx.ui.notify("Cleanup cancelled. The session was not changed.", "info"); return; }
                if (!admitted()) return;
                assertUnchanged(snapshot);
                const checkpoint: Checkpoint = { operationId: randomUUID(), anchor, counts: plan.counts };
                checkpointAttempted = true;
                pi.appendEntry(CHECKPOINT_TYPE, checkpoint);
                const checkpointId = manager.getLeafId();
                const latest = readSnapshot(file);
                if (latest.dev !== snapshot.dev || latest.ino !== snapshot.ino || latest.mode !== snapshot.mode || latest.uid !== snapshot.uid || latest.gid !== snapshot.gid) {
                    throw new Error("Session file identity or permissions changed while adding the cleanup checkpoint");
                }
                const next = verifyDisk(ctx, latest);
                const tail = next.entries.at(-1);
                if (!checkpointId || !tail || tail.id !== checkpointId || tail.type !== "custom" || tail.customType !== CHECKPOINT_TYPE || tail.parentId !== anchor ||
                    !isDeepStrictEqual(tail.data, checkpoint) || !latest.text.startsWith(snapshot.text) || !isDeepStrictEqual(next.entries.slice(0, -1), plan.entries) ||
                    next.counts.thinkingBlocks !== plan.counts.thinkingBlocks || next.counts.redactedBlocks !== plan.counts.redactedBlocks ||
                    next.counts.toolCallSignatures !== plan.counts.toolCallSignatures || next.counts.affectedEntries !== plan.counts.affectedEntries) throw new Error("Session changed while adding the cleanup checkpoint");
                commitCleanup(latest, next.text, () => current() && ctx.isIdle() && !ctx.hasPendingMessages() && manager.getLeafId() === checkpointId && isDeepStrictEqual(selection(ctx), expected));
                committed = true;
                // The old runtime is still active here. On verified Pi, appendEntry only appends.
                // Persist/display the disk fact before TUI can fatally fail to create a replacement.
                const committedSnapshot = readSnapshot(file);
                if (!current() || manager.getLeafId() !== checkpointId || committedSnapshot.text !== next.text) throw new Error("Session changed after cleanup commit");
                const notice: CommittedNotice = { operationId: checkpoint.operationId, checkpointId, counts: checkpoint.counts };
                pi.appendEntry(COMMITTED_TYPE, notice);
                const notifiedSnapshot = readSnapshot(file);
                const notified = planCleanup(notifiedSnapshot.text);
                const noticeEntry = notified.entries.at(-1);
                if (notifiedSnapshot.dev !== committedSnapshot.dev || notifiedSnapshot.ino !== committedSnapshot.ino || notifiedSnapshot.mode !== committedSnapshot.mode ||
                    notifiedSnapshot.uid !== committedSnapshot.uid || notifiedSnapshot.gid !== committedSnapshot.gid || !notifiedSnapshot.text.startsWith(committedSnapshot.text) ||
                    !isDeepStrictEqual(notified.entries.slice(0, -1), planCleanup(next.text).entries) || !noticeEntry || noticeEntry.id !== manager.getLeafId() ||
                    noticeEntry.type !== "custom" || noticeEntry.customType !== COMMITTED_TYPE || noticeEntry.parentId !== checkpointId || !isDeepStrictEqual(noticeEntry.data, notice)) {
                    throw new Error("Session changed while recording the committed cleanup");
                }
                // From switchSession onward, only fresh contexts may access the replacement runtime.
                const refreshed = await refreshSession(ctx, notifiedSnapshot, checkpointId, checkpoint, expected);
                if (!refreshed.success) throw new Error(refreshed.message);
            } catch (error) {
                if (committed) throw new Error(incompleteRefreshMessage(error));
                if (current()) ctx.ui.notify(`Cleanup failed before commit. ${checkpointAttempted ? "A cleanup checkpoint may remain; no thinking data was deleted by this command. " : ""}${error instanceof Error ? error.message : "Operation failed"}`, "error");
            }
        },
    });
}
