import test from "node:test";
import assert from "node:assert/strict";
import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { TracePicker } from "../picker.ts";
import type { TraceRecord } from "../records.ts";

const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => `<bg>${text}</bg>` } as Theme;
const keys = { matches: () => false } as unknown as KeybindingsManager;
const record = (id: string): TraceRecord => ({ entryId: id, previews: [`reply ${id}`],
    data: { version: 1, targetEntryId: `assistant-${id}`, status: 200, headers: { "x-trace-id": id },
        provider: "p", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" } });
function picker(count = 3, rows = 12) {
    let result: readonly number[] | undefined;
    const component = new TracePicker({ records: Array.from({ length: count }, (_v, i) => record(String(i))),
        theme, keys, rows, done: selected => { result = selected; } });
    return { component, selected: () => result };
}

test("uses checkbox markers, background cursor, Space, a, n, Enter and Escape", () => {
    const h = picker();
    h.component.handleInput("\x1b[B");
    h.component.handleInput(" ");
    let text = h.component.render(80).join("\n");
    assert.match(text, /\[x\] 00:00:00 200/);
    assert.match(text, /\[ \] 00:00:00 200/);
    assert.match(text, /<bg>/);
    h.component.handleInput("a");
    assert.match(h.component.render(80).join("\n"), /3\/3 selected/);
    h.component.handleInput("n");
    assert.match(h.component.render(80).join("\n"), /0\/3 selected/);
    h.component.handleInput("a");
    h.component.handleInput("\r");
    assert.deepEqual(h.selected(), [0, 1, 2]);
    h.component.handleInput(" ");
    assert.deepEqual(h.selected(), [0, 1, 2]);

    const cancelled = picker();
    cancelled.component.handleInput("\x1b");
    assert.equal(cancelled.selected(), undefined);
});

test("Shift plus arrows selects a contiguous range in both directions", () => {
    const h = picker(4);
    h.component.handleInput("\x1b[1;2B");
    h.component.handleInput("\x1b[1;2B");
    h.component.handleInput("\x1b[1;2A");
    h.component.handleInput("\r");
    assert.deepEqual(h.selected(), [1, 2]);
});

test("Enter without selection copies the cursor row", () => {
    const h = picker();
    h.component.handleInput("j");
    h.component.handleInput("\r");
    assert.deepEqual(h.selected(), [1]);
});

test("renders bounded single-line records, scrolls to the cursor and strips external controls", () => {
    const records = Array.from({ length: 20 }, (_v, i) => ({ ...record(String(i)), previews: [`reply ${i}\x1b[31m`] }));
    let result: readonly number[] | undefined;
    const component = new TracePicker({ records, theme, keys, rows: 12, done: value => { result = value; } });
    const lines = component.render(40);
    assert.equal(lines.length, 12);
    assert.ok(lines.every(line => !line.includes("[31m")));
    for (let i = 0; i < 15; i++) component.handleInput("j");
    assert.equal(component.viewport.cursor, 15);
    component.render(40);
    assert.equal(component.viewport.offset, 8);
});

test("tool details show as many whole bounded tool previews as fit", () => {
    const toolRecord = { ...record("tools"), previews: ["bash {\"command\":\"npm test\"}", "read {\"path\":\"README.md\"}", "edit {\"path\":\"src/index.ts\"}"] };
    const component = new TracePicker({ records: [toolRecord], theme, keys, rows: 8, done: () => {} });
    const wide = component.render(180).join("\n");
    assert.match(wide, /bash \{"command":"npm test"\}/);
    assert.match(wide, /read \{"path":"README.md"\}/);
    assert.match(wide, /edit \{"path":"src\/index.ts"\}/);
    const narrow = component.render(55).join("\n");
    assert.match(narrow, /bash \{"command":"npm test"\}/);
    assert.doesNotMatch(narrow, /README\.md/);
    assert.equal(narrow.split("\n").filter(line => line.includes("bash ")).length, 1);
});

test("dispose completes only once and releases later input", () => {
    const h = picker();
    h.component.dispose();
    h.component.handleInput("\r");
    assert.equal(h.selected(), undefined);
});
