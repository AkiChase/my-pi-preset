import assert from "node:assert/strict";
import { chmodSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { it } from "node:test";
import { planCleanup } from "../scrub.ts";
import { CHECKPOINT_TYPE } from "../session.ts";
import { entry, jsonl, reply, signed } from "./fixtures.ts";
import { unitHost } from "./unit-host.ts";

it("confirms actual counts and permanently clears every branch without old-context access", async () => {
    const host = unitHost({ source: jsonl(
        entry("a", null, { type: "message", message: reply(signed() as Parameters<typeof reply>[0]) }),
        entry("b", null, { type: "message", message: reply([{ type: "thinking", thinking: "", redacted: true, thinkingSignature: "opaque" }]) }),
    ) });
    try {
        host.manager.branch("a");
        await host.run();
        assert.equal(host.confirmations.length, 1);
        for (const text of ["all branches (2", "Thinking blocks: 2 (1", "Tool-call signatures: 1", "Affected entries: 2", "permanent", "No backup", "cannot be undone"]) assert.ok(host.confirmations[0].includes(text), text);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
        assert.equal(planCleanup(host.text()).counts.toolCallSignatures, 0);
        const checkpoint = host.manager.getBranch().find(row => row.type === "custom" && row.customType === CHECKPOINT_TYPE)!;
        assert.equal(checkpoint.parentId, "a");
        assert.equal(host.switches, 1); assert.equal(host.staleReads, 0);
        assert.deepEqual(readdirSync(host.directory), ["session.jsonl"]);
        assert.ok(host.notifications.at(-1)!.message.includes("Session reloaded"));
    } finally { host.dispose(); }
});

it("cancellation, no-op and unsupported arguments never rewrite or switch", async () => {
    for (const options of [
        { confirm: async () => false },
        { source: jsonl(entry("a", null, { type: "message", message: reply() })) },
    ]) {
        const host = unitHost(options);
        try {
            const before = statSync(host.file); await host.run();
            assert.equal(host.text(), host.original); assert.equal(statSync(host.file).ino, before.ino); assert.equal(statSync(host.file).mtimeMs, before.mtimeMs);
            assert.equal(host.switches, 0); assert.equal(host.manager.getEntries().length, 1);
        } finally { host.dispose(); }
    }
    for (const args of ["config", "force", "internal operation"]) {
        const host = unitHost();
        try { await host.run(args); assert.equal(host.text(), host.original); assert.equal(host.confirmations.length, 0); assert.equal(host.switches, 0); }
        finally { host.dispose(); }
    }
});

it("rejects changes made during confirmation without expanding the approved deletion", async () => {
    let host!: ReturnType<typeof unitHost>;
    host = unitHost({ confirm: async () => { writeFileSync(host.file, host.original + "\n"); return true; } });
    try {
        await host.run(); assert.equal(host.text(), host.original + "\n"); assert.equal(host.switches, 0);
        assert.equal(host.manager.getEntries().length, 1); assert.ok(host.notifications.at(-1)!.message.includes("before commit"));
    } finally { host.dispose(); }
});

it("absorbs one shutdown append using only a second fresh open and preserves its data", async () => {
    const host = unitHost({ shutdown(manager, count) { if (count === 1) manager.appendCustomEntry("foreign", { keep: "unchanged" }); } });
    try {
        await host.run(); assert.equal(host.switches, 2); assert.equal(host.staleReads, 0);
        assert.equal(host.manager.getEntries().filter(row => row.type === "custom" && row.customType === "foreign").length, 1);
        assert.ok(host.notifications.at(-1)!.message.includes("Session reloaded"));
    } finally { host.dispose(); }
});

it("reports post-commit failure for endless shutdown appends and preserves all appended records", async () => {
    const host = unitHost({ shutdown(manager, count) { manager.appendCustomEntry("foreign", { count }); } });
    try {
        await assert.rejects(host.run(), /Cleanup committed on disk.*refresh is incomplete/);
        assert.ok(host.notifications.at(-1)!.message.includes("Cleanup committed on disk, but post-commit refresh is incomplete"));
        assert.equal(host.switches, 2); assert.equal(host.staleReads, 0);
        assert.equal(planCleanup(host.text()).entries.filter(row => row.type === "custom" && row.customType === "foreign").length, 2);
        assert.equal(host.notifications.some(note => note.message.includes("Session reloaded")), false);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
    } finally { host.dispose(); }
});

it("preserves new shutdown thinking instead of silently enlarging the confirmed scope", async () => {
    const host = unitHost({ shutdown(manager, count) { if (count === 1) manager.appendMessage(reply([{ type: "thinking", thinking: "new secret" }, { type: "text", text: "new output" }])); } });
    try {
        await assert.rejects(host.run(), /New thinking\/signatures.*preserved/);
        assert.ok(host.notifications.at(-1)!.message.includes("New thinking/signatures were appended during refresh and were preserved"));
        assert.equal(host.switches, 2); assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 1);
        assert.ok(readFileSync(host.file, "utf8").includes("new secret")); assert.equal(host.staleReads, 0);
    } finally { host.dispose(); }
});

it("refuses inode or permission changes during checkpoint append, even with the exact expected bytes", async () => {
    for (const change of ["inode", "permissions"]) {
        const host = unitHost();
        try {
            const append = host.pi.appendEntry;
            host.pi.appendEntry = (type, data) => {
                append(type, data);
                if (change === "inode") {
                    const replacement = `${host.file}.replacement`;
                    writeFileSync(replacement, readFileSync(host.file)); renameSync(replacement, host.file);
                } else chmodSync(host.file, (statSync(host.file).mode & 0o777) ^ 0o100);
            };
            await host.run();
            assert.equal(host.switches, 0);
            assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 1);
            assert.equal(planCleanup(host.text()).counts.toolCallSignatures, 1);
            assert.ok(host.notifications.at(-1)!.message.includes("identity or permissions changed"));
            assert.ok(host.notifications.at(-1)!.message.includes("checkpoint may remain"));
        } finally { host.dispose(); }
    }
});

it("an append that persists then throws reports the possible checkpoint without deleting thinking", async () => {
    const host = unitHost();
    try {
        const append = host.pi.appendEntry;
        host.pi.appendEntry = (type, data) => { append(type, data); throw new Error("append sink failed"); };
        await host.run();
        assert.equal(host.switches, 0); assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 1);
        assert.equal(host.manager.getEntries().filter(entry => entry.type === "custom" && entry.customType === CHECKPOINT_TYPE).length, 1);
        assert.ok(host.notifications.at(-1)!.message.includes("checkpoint may remain"));
        assert.ok(host.notifications.at(-1)!.message.includes("no thinking data was deleted by this command"));
    } finally { host.dispose(); }
});

it("refresh refuses changes to committed identity or retained records instead of blessing a different session", async () => {
    for (const change of ["session", "text", "inode"]) {
        const host = unitHost();
        try {
            host.pi.on("session_before_switch", () => {
                if (change === "session") writeFileSync(host.file, host.text().replace('"id":"cleanup-fixture"', '"id":"replacement-session"'));
                else if (change === "text") writeFileSync(host.file, host.text().replace("Visible answer", "external change"));
                else { const replacement = `${host.file}.replacement`; writeFileSync(replacement, host.text()); renameSync(replacement, host.file); }
            });
            await assert.rejects(host.run(), /Committed session records or file identity changed during refresh/);
            assert.equal(host.switches, 1); assert.equal(host.staleReads, 0);
            assert.equal(host.notifications.some(note => note.message.includes("Session reloaded")), false);
            assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
            if (change === "session") assert.equal(planCleanup(host.text()).sessionId, "replacement-session");
            if (change === "text") assert.ok(host.text().includes("external change"));
        } finally { host.dispose(); }
    }
});

it("a veto of the second open returns a failure without invalidated-context access or deleting appended records", async () => {
    const host = unitHost({ cancelSecondSwitch: true, shutdown(manager, count) { if (count === 1) manager.appendCustomEntry("foreign", { keep: true }); } });
    try {
        await assert.rejects(host.run(), /Cleanup committed on disk.*Session switch cancelled/);
        assert.equal(host.switches, 1); assert.equal(host.staleReads, 0);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
        assert.equal(planCleanup(host.text()).entries.filter(row => row.customType === "foreign").length, 1);
        assert.equal(host.notifications.some(note => note.message.includes("Session reloaded")), false);
    } finally { host.dispose(); }
});

it("failed fresh notifications return an ordinary postcommit error without stale reads or fatal switch rejection", async () => {
    const host = unitHost({ notifyFails: true });
    try {
        await assert.rejects(host.run(), /Cleanup committed on disk.*The notification sink also failed/);
        assert.equal(host.switches, 1); assert.equal(host.staleReads, 0);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
    } finally { host.dispose(); }
});

it("does not claim success when same-path switching is cancelled after commit", async () => {
    const host = unitHost({ cancelledSwitch: true });
    try {
        await assert.rejects(host.run(), /Cleanup committed on disk.*Session switch cancelled/);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0); assert.equal(host.notifications.some(note => note.message.includes("Session reloaded")), false);
    } finally { host.dispose(); }
});

it("accepts in-memory entries whose undefined properties are omitted on disk by JSON.stringify", async () => {
    const host = unitHost();
    try {
        host.manager.appendCustomMessageEntry("project-memory-startup", "snapshot", false, undefined);
        host.manager.appendCustomEntry("custom.empty", undefined);
        host.manager.appendCustomEntry("custom.nested", { kept: true, omitted: undefined });
        await host.run();
        assert.equal(host.switches, 1); assert.equal(host.staleReads, 0);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 0);
        assert.equal(planCleanup(host.text()).counts.toolCallSignatures, 0);
        assert.ok(host.notifications.at(-1)!.message.includes("Session reloaded"));
    } finally { host.dispose(); }
});

it("still rejects genuine memory/disk mismatches such as undefined vs null", async () => {
    const host = unitHost();
    try {
        host.manager.appendCustomMessageEntry("project-memory-startup", "snapshot", false, undefined);
        const lines = host.text().trimEnd().split("\n");
        const last = JSON.parse(lines.at(-1)!);
        last.details = null;
        lines[lines.length - 1] = JSON.stringify(last);
        writeFileSync(host.file, lines.join("\n") + "\n");
        await host.run();
        assert.equal(host.switches, 0);
        assert.equal(planCleanup(host.text()).counts.thinkingBlocks, 1);
        assert.ok(host.notifications.at(-1)!.message.includes("Session memory and disk differ"));
    } finally { host.dispose(); }
});
