import test from "node:test";
import assert from "node:assert/strict";
import { stripTerminalSequences, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { TracePicker, type TracePickerArgs } from "../picker.ts";
import { input, keys, layout, record, theme, tui } from "./ui-helpers.ts";

function picker(count = 3, rows = 12, overrides: Partial<TracePickerArgs> = {}) {
    const terminal = tui(rows);
    const copied: (readonly number[])[] = [];
    const completed: (readonly number[] | undefined)[] = [];
    const errors: string[] = [];
    const component = new TracePicker({ records: Array.from({ length: count }, (_, i) => record(String(i))),
        theme: theme(), keys, tui: terminal, layout, copy: async indices => { copied.push(indices); },
        done: selected => completed.push(selected), unavailable: error => errors.push(error.message), ...overrides });
    const lines = (width = terminal.terminal.columns) => component.render(width).map(stripTerminalSequences);
    return { component, copied, completed, errors, tui: terminal, lines, text: (width?: number) => lines(width).join("\n") };
}
const wheel = (x: number, y: number, wheelDelta: number) => ({ type: "wheel", x, y, wheelDelta }) as TuiMouseEvent;

test("Space, a, range selection and y retain display-order JSONL selection; Enter opens detail", async () => {
    const h = picker(4);
    h.component.handleInput(input.down); h.component.handleInput(" ");
    assert.match(h.text(), /\[x\] 00:00:00 200/);
    assert.match(h.text(), /\[ \] 00:00:00 200/);
    h.component.handleInput("a"); assert.match(h.text(), /4\/4 selected/);
    h.component.handleInput("a"); assert.match(h.text(), /0\/4 selected/);
    h.component.handleInput(input.shiftDown); h.component.handleInput(input.shiftDown); h.component.handleInput(input.shiftUp);
    assert.deepEqual(h.component.viewport.selected, [2, 3]);
    h.component.handleInput(input.enter);
    assert.equal(h.component.viewport.page, "detail"); assert.deepEqual(h.copied, []);
    h.component.handleInput(input.escape);
    h.component.handleInput("y"); await h.component.waitForPending();
    assert.deepEqual(h.copied, [[2, 3]]); assert.deepEqual(h.completed, [[2, 3]]);
    h.component.handleInput("y"); assert.equal(h.copied.length, 1);
    const single = picker(); single.component.handleInput("j"); single.component.handleInput("y");
    await single.component.waitForPending(); assert.deepEqual(single.copied, [[1]]);
});

test("native frame fits boundary sizes and themes on both pages, including resize", () => {
    for (const appearance of ["light", "dark"] as const) {
        const h = picker(200, 12, { theme: theme(appearance) });
        for (const page of ["list", "detail"]) {
            if (page === "detail") h.component.handleInput(input.enter);
            for (const rows of [1, 2, 3, 5, 8, 12, 40]) {
                h.tui.terminal.rows = rows;
                for (const width of [1, 2, 9, 20, 40, 80, 120]) {
                    h.tui.terminal.columns = width;
                    const lines = h.component.render(width);
                    assert.equal(lines.length, rows, `${page} ${rows}x${width}`);
                    assert.ok(lines.every(line => visibleWidth(line) === width), `${page} ${rows}x${width}`);
                    if (width >= 9) assert.match(stripTerminalSequences(lines[rows >= 5 ? rows - 2 : rows - 1]!), /Esc/);
                    if (width >= 2 && rows >= 5) assert.ok(lines.some(line => line.includes("┃")), `${page} scrollbar`);
                }
            }
        }
        assert.deepEqual(h.errors, []);
    }
});

test("page keys move selection by viewport height, Home/End expose first/last records after resize", () => {
    const h = picker(200);
    h.text(); const page = h.component.viewport.visibleRecords;
    h.component.handleInput(input.pgDown); h.text(); assert.equal(h.component.viewport.cursor, page);
    assert.match(h.text(), new RegExp(`reply ${page}`));
    h.component.handleInput(input.pgUp); h.text(); assert.equal(h.component.viewport.cursor, 0);
    h.component.handleInput(input.end); h.text(); assert.equal(h.component.viewport.cursor, 199);
    assert.match(h.text(), /reply 199/);
    h.tui.terminal.rows = 5; assert.match(h.text(), /reply 199/);
    h.component.handleInput(input.home); assert.match(h.text(), /reply 0/);
    assert.equal(h.component.viewport.offset, 0);
});

test("wheel scroll is native and independent of selection, fixed-region wheel never escapes overlay", () => {
    const h = picker(200); h.text();
    assert.deepEqual(h.component.handleMouse(wheel(5, 5, 4)), { handled: true });
    assert.equal(h.component.viewport.offset, 4); assert.equal(h.component.viewport.cursor, 0);
    h.text(); assert.equal(h.component.viewport.offset, 4);
    for (const [x, y] of [[0, 0], [5, 11], [100, 100]]) h.component.handleMouse(wheel(x!, y!, 10));
    assert.equal(h.component.viewport.offset, 4);
    h.component.handleMouse(wheel(5, 5, -100)); assert.equal(h.component.viewport.offset, 0);
    assert.equal(h.component.handleMouse({ type: "press", x: 5, y: 5 } as TuiMouseEvent), undefined);
});

test("detail preserves complete attributes, metadata and sanitized previews; long tokens wrap without loss", () => {
    const value = "TRACEID".repeat(40);
    const r = record("long"); r.data.attributes = { "x-trace-id": value, "x-empty": "", "x-control": "safe\x1b[31mvalue\x07", usage: { input: 1 } };
    r.previews = ["bash {\"command\":\"npm test\"}", "read {\"path\":\"README.md\"}"];
    const h = picker(1, 200, { records: [r] }); h.component.handleInput(input.enter);
    const text = h.text(40);
    assert.match(text, /Attributes · 4/); assert.match(text, /\{"input":1\}/); assert.match(text, /\(empty\)/); assert.match(text, /safevalue/);
    assert.ok(!text.includes("\x07") && !text.includes("[31m"));
    const compact = h.lines(40).slice(3).map(line => line.slice(0, -1)).join("").replace(/\s/g, "");
    assert.ok(compact.includes(value));
    assert.match(text, /Provider/); assert.match(text, /assistant-long/);
    assert.match(text, /Reply \/ tool previews/); assert.match(text, /README.md/);
    r.data.attributes = {}; delete r.data.status; r.data.truncated = ["x-long"];
    const list = picker(1, 12, { records: [r] });
    assert.match(list.text(), /\[ \] 00:00:00 — /);
    const empty = picker(1, 30, { records: [r] }); empty.component.handleInput(input.enter);
    assert.match(empty.text(), /No attributes/); assert.match(empty.text(), /Truncated: x-long/);
    assert.match(empty.text(), /Status\s+—/); assert.match(empty.text(), /API\s+a/);
});

test("detail scroll and page keys are independent; back preserves list cursor, checks and wheeled offset", () => {
    const records = Array.from({ length: 200 }, (_, i) => ({ ...record(String(i)), previews: Array.from({ length: 40 }, (_, j) => `preview ${j}`) }));
    const h = picker(200, 12, { records }); h.component.handleInput(input.end); h.component.handleInput(" "); h.text();
    h.component.handleMouse(wheel(5, 5, -3));
    const before = h.component.viewport;
    h.component.handleInput(input.enter); h.text();
    h.component.handleInput(input.pgDown); h.text(); assert.ok(h.component.viewport.detailOffset > 0);
    h.component.handleInput(input.end); h.text(); assert.match(h.text(), /preview 39/);
    h.component.handleInput(input.home); h.text(); assert.equal(h.component.viewport.detailOffset, 0);
    h.component.handleMouse(wheel(5, 5, 3)); assert.equal(h.component.viewport.detailOffset, 3);
    h.component.handleInput(input.left); h.text();
    assert.equal(h.component.viewport.cursor, before.cursor); assert.equal(h.component.viewport.offset, before.offset);
    assert.deepEqual(h.component.viewport.selected, before.selected);
    h.component.handleInput(input.enter); h.text(); assert.equal(h.component.viewport.detailOffset, 0);
});

test("detail y copies only current record, stays open and reports success/failure without shifting body", async () => {
    let fail = true;
    const copies: (readonly number[])[] = [];
    const h = picker(4, 12, { copy: async indices => { copies.push(indices); if (fail) throw Error("clipboard unavailable"); } });
    h.component.handleInput("a"); h.component.handleInput("j"); h.component.handleInput(input.enter);
    const before = h.lines().slice(0, -2);
    h.component.handleInput("y"); await h.component.waitForPending();
    assert.deepEqual(copies, [[1]]); assert.match(h.text(), /Copy failed: clipboard unavailable/);
    assert.deepEqual(h.lines().slice(0, -2), before);
    fail = false; h.component.handleInput("y"); await h.component.waitForPending();
    assert.match(h.text(), /Copied 1 record as JSONL/); assert.equal(h.component.viewport.page, "detail");
    assert.deepEqual(h.completed, []); assert.deepEqual(h.component.viewport.selected, [0, 1, 2, 3]);
});

test("busy copy ignores repeated y; completion after back, reopen or dispose never leaks stale feedback", async () => {
    let release!: () => void; let copies = 0;
    const h = picker(3, 12, { copy: async () => { copies++; await new Promise<void>(resolve => { release = resolve; }); } });
    h.component.handleInput(input.enter); h.component.handleInput("y"); h.component.handleInput("y");
    await Promise.resolve(); assert.equal(copies, 1); assert.match(h.text(), /Copying/);
    h.component.handleInput(input.escape); h.component.handleInput("j"); h.component.handleInput(input.enter);
    release(); await h.component.waitForPending();
    assert.doesNotMatch(h.text(), /Copied 1 record/); assert.deepEqual(h.completed, []);
    h.component.handleInput("y"); await Promise.resolve();
    h.component.dispose(); const renders = h.tui.renders;
    release(); await h.component.waitForPending(); assert.equal(h.tui.renders, renders);
    h.component.handleInput("y"); assert.equal(copies, 2);
});

test("tool previews retain whole-item fitting and external controls cannot style list rows", () => {
    const r = record("tools");
    r.previews = ['bash {"command":"npm test"}', 'read {"path":"README.md"}', 'edit {"path":"src/index.ts"}'];
    const h = picker(1, 12, { records: [r] });
    const wide = h.text(180);
    assert.match(wide, /README\.md/); assert.match(wide, /src\/index\.ts/);
    const narrow = h.text(55);
    assert.match(narrow, /bash \{"command":"npm test"\}/); assert.doesNotMatch(narrow, /README\.md/);
    r.previews = ["中文 e\u0301\x1b[31m reply\x07"];
    const sanitized = picker(1, 12, { records: [r] }).text(80);
    assert.match(sanitized, /中文 e\u0301/); assert.ok(!sanitized.includes("[31m") && !sanitized.includes("\x07"));
});

test("cancel, empty snapshots and layout failure finish safely; dispose does not complete twice", () => {
    const h = picker(); h.component.handleInput(input.escape); h.component.dispose(); h.component.handleInput("y");
    assert.deepEqual(h.completed, [undefined]);
    const empty = picker(0); empty.component.handleInput(" "); empty.component.handleInput("y");
    assert.match(empty.text(), /no records/); assert.deepEqual(empty.copied, []);
    const broken = picker(2, 12, { layout: { ...layout, render() { throw Error("fixture layout failure"); } } });
    assert.equal(broken.lines().length, 12); assert.equal(broken.errors.length, 1);
    assert.deepEqual(broken.completed, [undefined]);
});
