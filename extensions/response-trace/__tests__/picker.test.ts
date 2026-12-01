import test from "node:test";
import assert from "node:assert/strict";
import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { TracePicker } from "../picker.ts";
import type { TraceRecord } from "../records.ts";

const theme = { fg: (_color: string, text: string) => text } as Theme;
const keys = { matches: () => false } as unknown as KeybindingsManager;
const record = (id: string): TraceRecord => ({ entryId: id, preview: `reply ${id}`,
    data: { version: 1, targetEntryId: `assistant-${id}`, status: 200, headers: { "x-trace-id": id },
        provider: "p", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" } });
function picker(count = 3, rows = 8) {
    let result: readonly number[] | undefined;
    const component = new TracePicker({ records: Array.from({ length: count }, (_v, i) => record(String(i))),
        theme, keys, rows, done: selected => { result = selected; } });
    return { component, selected: () => result };
}

test("supports cursor movement, Space, a, Enter and Escape", () => {
    const h = picker();
    h.component.handleInput("\x1b[B");
    h.component.handleInput(" ");
    h.component.handleInput("a");
    assert.match(h.component.render(80).join("\n"), /3\/3 selected/);
    h.component.handleInput("\r");
    assert.deepEqual(h.selected(), [0, 1, 2]);
    h.component.handleInput(" ");
    assert.deepEqual(h.selected(), [0, 1, 2]);

    const cancelled = picker();
    cancelled.component.handleInput("\x1b");
    assert.equal(cancelled.selected(), undefined);
});

test("Enter without selection copies the cursor row", () => {
    const h = picker();
    h.component.handleInput("j");
    h.component.handleInput("\r");
    assert.deepEqual(h.selected(), [1]);
});

test("renders bounded lines, scrolls to the cursor and strips terminal controls", () => {
    const records = Array.from({ length: 20 }, (_v, i) => ({ ...record(String(i)), preview: `reply ${i}\x1b[31m` }));
    let result: readonly number[] | undefined;
    const component = new TracePicker({ records, theme, keys, rows: 8, done: value => { result = value; } });
    const lines = component.render(24);
    assert.equal(lines.length, 8);
    assert.ok(lines.every(line => !line.includes("[31m")));
    for (let i = 0; i < 15; i++) component.handleInput("j");
    assert.equal(component.viewport.cursor, 15);
    component.render(24);
    assert.equal(component.viewport.offset, 12);
});

test("dispose completes only once and releases later input", () => {
    const h = picker();
    h.component.dispose();
    h.component.handleInput("\r");
    assert.equal(h.selected(), undefined);
});
