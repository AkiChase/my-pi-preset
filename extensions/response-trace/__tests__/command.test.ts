import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionCommandContext, RegisteredCommand, SessionEntry } from "@earendil-works/pi-coding-agent";
import { registerTraceCommand } from "../command.ts";
import { ENTRY_TYPE } from "../records.ts";

const data = { version: 1, targetEntryId: "a", status: 200, headers: { "x-trace-id": "one" },
    provider: "p", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" };
const entries = [0, 1].map(index => ({ type: "custom", id: `entry-${index}`, parentId: null,
    timestamp: "2025-12-01T00:00:00.000Z", customType: ENTRY_TYPE,
    data: { ...data, headers: { "x-trace-id": `trace-${index}` } } }) as unknown as SessionEntry);

function harness(options: { mode?: string; hasUI?: boolean; empty?: boolean; selected?: number[]; copyError?: boolean } = {}) {
    let command: RegisteredCommand | undefined;
    const copied: string[] = [];
    const notices: { text: string; type?: string }[] = [];
    const pi = { registerCommand(_name: string, value: RegisteredCommand) { command = value; } } as unknown as ExtensionAPI;
    registerTraceCommand(pi, async text => {
        if (options.copyError) throw new Error("clipboard unavailable");
        copied.push(text);
    });
    const ctx = {
        mode: options.mode ?? "tui", hasUI: options.hasUI ?? true,
        sessionManager: { getBranch: () => options.empty ? [] : entries, getEntry: () => undefined },
        ui: {
            custom: async () => options.selected,
            notify: (text: string, type?: string) => notices.push({ text, type }),
        },
    } as unknown as ExtensionCommandContext;
    return { command: command!, copied, notices, ctx };
}

test("command copies selected records as JSONL in list order", async () => {
    const h = harness({ selected: [1] });
    await h.command.handler("", h.ctx);
    assert.equal(h.copied.length, 1);
    const line = JSON.parse(h.copied[0]!);
    assert.deepEqual(line.headers, { "x-trace-id": "trace-0" });
    assert.match(h.notices[0]!.text, /copied 1 record/);
});

test("cancel, empty list, non-TUI and copy failures have distinct outcomes", async () => {
    const cancelled = harness();
    await cancelled.command.handler("", cancelled.ctx);
    assert.equal(cancelled.copied.length, 0);

    const empty = harness({ empty: true });
    await empty.command.handler("", empty.ctx);
    assert.match(empty.notices[0]!.text, /no response records/);

    const print = harness({ mode: "print" });
    await print.command.handler("", print.ctx);
    assert.match(print.notices[0]!.text, /requires interactive TUI/);

    const failed = harness({ selected: [0], copyError: true });
    await failed.command.handler("", failed.ctx);
    assert.match(failed.notices[0]!.text, /copy failed: clipboard unavailable/);
    assert.equal(failed.notices[0]!.type, "error");
});
