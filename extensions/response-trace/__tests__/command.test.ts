import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionUIContext, RegisteredCommand, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { OverlayHandle, OverlayOptions } from "@earendil-works/pi-tui";
import { InteractiveMode, KeybindingsManager } from "../../task-ui/__tests__/editor-host.mjs";
import { registerTraceCommand, type TraceCommandOptions } from "../command.ts";
import { TracePicker } from "../picker.ts";
import { ENTRY_TYPE } from "../records.ts";
import { input, layout, tui } from "./ui-helpers.ts";

const data = { version: 2, targetEntryId: "a", status: 200, attributes: { "x-trace-id": "one" },
    provider: "p", api: "a", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" };
const entries = [0, 1].map(index => ({ type: "custom", id: `entry-${index}`, parentId: null,
    timestamp: "2025-12-01T00:00:00.000Z", customType: ENTRY_TYPE,
    data: { ...data, attributes: { "x-trace-id": `trace-${index}` } } }) as unknown as SessionEntry);

function harness(options: { mode?: string; hasUI?: boolean; empty?: boolean; copyError?: boolean; loadLayout?: TraceCommandOptions["loadLayout"]; copy?: () => Promise<void> } = {}) {
    let command!: RegisteredCommand;
    let mounted!: TracePicker;
    let overlayOptions: OverlayOptions | undefined;
    let opened!: () => void;
    const ready = new Promise<void>(resolve => { opened = resolve; });
    const copied: string[] = [];
    const notices: { text: string; type?: string }[] = [];
    const events = new Map<string, () => void>();
    let hidden = 0;
    const terminal = tui();
    const host = {
        extensionOverlays: new Map<OverlayHandle, () => void>(),
        editor: { getText: () => "unchanged draft" }, keybindings: KeybindingsManager.create(),
        ui: { ...terminal, showOverlay(component: TracePicker, config?: OverlayOptions) {
            mounted = component; overlayOptions = config; opened();
            return { hide() { hidden++; } };
        } },
    };
    const pi = { registerCommand(_name: string, value: RegisteredCommand) { command = value; },
        on(name: string, handler: () => void) { events.set(name, handler); return () => events.delete(name); },
    } as unknown as ExtensionAPI;
    registerTraceCommand(pi, async text => {
        if (options.copyError) throw new Error("clipboard unavailable");
        await options.copy?.(); copied.push(text);
    }, { loadLayout: options.loadLayout ?? (async () => layout) });
    const ctx = {
        mode: options.mode ?? "tui", hasUI: options.hasUI ?? true,
        sessionManager: { getBranch: () => options.empty ? [] : entries, getEntry: () => undefined },
        ui: {
            custom: InteractiveMode.prototype.showExtensionCustom.bind(host) as ExtensionUIContext["custom"],
            notify: (text: string, type?: string) => notices.push({ text, type }),
        },
    } as unknown as ExtensionCommandContext;
    return { copied, notices, ctx, ready, events, run: () => command.handler("", ctx),
        get panel() { return mounted; }, get options() { return overlayOptions; }, get hidden() { return hidden; }, host };
}

test("installed SDK mounts native full-screen overlay, copies selected JSONL and closes only its own handle", async () => {
    const h = harness(); const pending = h.run(); await h.ready;
    assert.ok(h.panel instanceof TracePicker);
    assert.deepEqual(h.options, { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 });
    h.panel.focused = true; assert.equal(h.panel.focused, true);
    assert.equal(h.panel.render(80).length, 12);
    h.panel.handleInput("j"); h.panel.handleInput(" "); h.panel.handleInput("y");
    await pending;
    assert.equal(h.copied.length, 1);
    assert.deepEqual(JSON.parse(h.copied[0]!).attributes, { "x-trace-id": "trace-0" });
    assert.match(h.notices[0]!.text, /copied 1 record/);
    assert.equal(h.hidden, 1); assert.equal(h.host.extensionOverlays.size, 0);
});

test("SDK detail copy keeps overlay open, back returns to list and cancel releases it", async () => {
    const h = harness(); const pending = h.run(); await h.ready;
    h.panel.handleInput(input.enter); h.panel.handleInput("y"); await h.panel.waitForPending();
    assert.equal(h.copied.length, 1); assert.equal(h.hidden, 0);
    assert.equal(h.panel.viewport.page, "detail");
    h.panel.handleInput(input.escape); assert.equal(h.panel.viewport.page, "list");
    h.panel.handleInput(input.escape); await pending;
    assert.equal(h.hidden, 1); assert.equal(h.notices.length, 0);
});

test("cancel, empty list, non-TUI, copy failure and layout failure have distinct outcomes", async () => {
    const cancelled = harness(); const cancel = cancelled.run(); await cancelled.ready;
    cancelled.panel.handleInput(input.escape); await cancel; assert.equal(cancelled.copied.length, 0);
    const empty = harness({ empty: true }); await empty.run(); assert.match(empty.notices[0]!.text, /no response records/);
    const print = harness({ mode: "print" }); await print.run(); assert.match(print.notices[0]!.text, /requires interactive TUI/);
    const failed = harness({ copyError: true }); const fail = failed.run(); await failed.ready;
    failed.panel.handleInput("y"); await failed.panel.waitForPending();
    assert.equal(failed.hidden, 0); assert.match(failed.notices[0]!.text, /copy failed: clipboard unavailable/);
    assert.equal(failed.notices[0]!.type, "error");
    failed.panel.handleInput(input.escape); await fail;
    const layoutFailure = harness({ loadLayout: async () => { throw Error("layout unavailable"); } });
    await layoutFailure.run(); assert.match(layoutFailure.notices[0]!.text, /could not open picker: layout unavailable/);
});

test("session change during layout load cannot mount a stale overlay", async () => {
    let release!: (value: typeof layout) => void;
    const h = harness({ loadLayout: () => new Promise(resolve => { release = resolve; }) });
    const pending = h.run(); h.events.get("session_start")!(); release(layout); await pending;
    assert.equal(h.panel, undefined); assert.deepEqual(h.notices, []);
});

test("shutdown during copy waits for owned promise and suppresses late success notification", async () => {
    let release!: () => void; let copying!: () => void;
    const started = new Promise<void>(resolve => { copying = resolve; });
    const h = harness({ copy: () => new Promise<void>(resolve => { release = resolve; copying(); }) });
    const pending = h.run(); await h.ready; h.panel.handleInput("y"); await started;
    h.events.get("session_shutdown")!(); assert.equal(h.hidden, 1);
    release(); await pending;
    assert.deepEqual(h.notices, []); assert.equal(h.host.extensionOverlays.size, 0);
});
