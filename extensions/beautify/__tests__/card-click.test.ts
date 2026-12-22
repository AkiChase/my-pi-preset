import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters as plain } from "node:util";
import { CustomMessageComponent, type MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Text, TuiMainScreen, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { createNotificationCard } from "../notification-card.ts";
import { loadExtensions, resolver, ToolExecutionComponent, themeSdk } from "./renderer-host.mjs";

const WIDTH = 80;
const screen = new TuiMainScreen({ columns: 120, rows: 40, kittyProtocolActive: false, start() {}, stop() {}, async drainInput() {}, write() {}, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {} });
screen.requestRender = () => {};
test.after(() => screen.stop());

interface Card { render(width: number): readonly string[]; handleMouse(event: TuiMouseEvent): unknown; setExpanded(expanded: boolean): void }
const output = Array.from({ length: 15 }, (_, index) => `line ${index}`).join("\n");
const isExpanded = (card: Card) => /line 14/.test(plain(card.render(WIDTH).join("\n")));
function mouse(card: Card, x: number, y: number, type: TuiMouseEvent["type"] = "click", button: TuiMouseEvent["button"] = "left") {
  const height = card.render(WIDTH).length;
  return card.handleMouse({ type, button, x, y, screenX: x, screenY: y, width: WIDTH, height, shift: false, alt: false, ctrl: false } as TuiMouseEvent);
}

/** Row 0 is host spacing; every painted row and column toggles in both states. */
function assertWholeCardToggles(card: Card, label: string) {
  for (const start of [false, true]) {
    card.setExpanded(!start); card.setExpanded(start);
    const height = card.render(WIDTH).length;
    for (let y = 0; y < height; y++) for (const x of [0, 5, WIDTH - 1]) {
      card.setExpanded(!start); card.setExpanded(start);
      for (const type of ["press", "drag", "release"] as const) assert.equal(mouse(card, x, y, type), undefined, `${label} must not consume ${type}`);
      assert.equal(mouse(card, x, y, "click", "right"), undefined);
      assert.equal(isExpanded(card), start);
      mouse(card, x, y);
      assert.equal(isExpanded(card), y === 0 ? start : !start, `${label} ${start ? "expanded" : "collapsed"} ${x},${y}`);
    }
  }
}

test("registered tool cards toggle anywhere inside the painted card and leave selection events alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beautify-click-"));
  const loaded = await loadExtensions([fileURLToPath(new URL("../../beautify.ts", import.meta.url))], dir);
  try {
    assert.deepEqual(loaded.errors, []);
    const runner = resolver(loaded, dir);
    for (const [name, args] of [["read", { path: "a.txt" }], ["bash", { command: "ls" }], ["find", { pattern: "*" }], ["grep", { pattern: "line" }], ["process_manage", {}], ["foreign_tool", { a: 1 }]] as const) {
      const card = new ToolExecutionComponent(name, name, args, { outputPad: 1 }, runner.resolveToolRenderers(name, () => undefined), screen, dir);
      for (const [isError, background] of [[false, "toolSuccessBg"], [true, "toolErrorBg"]] as const) {
        card.updateResult({ content: [{ type: "text", text: output }], isError });
        for (const row of card.render(WIDTH).slice(1)) assert.ok(row.includes(themeSdk.theme.getBgAnsi(background)), `${name} ${background}`);
        assertWholeCardToggles(card, name);
      }
    }
    for (const handler of loaded.extensions[0].handlers.get("session_shutdown") ?? []) await handler({}, { mode: "rpc" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("notification cards toggle per card and still follow the global expansion state", () => {
  const renderers: Record<string, MessageRenderer> = {
    text: (_message, options, theme) => createNotificationCard({ identity: "process", summary: "done", textBody: output }, options, theme),
    rich: (_message, options, theme) => createNotificationCard({ identity: "process", body: expanded => new Text(expanded ? output : "line 0", 0, 0) }, options, theme),
  };
  for (const [label, renderer] of Object.entries(renderers)) {
    const card = new CustomMessageComponent({ role: "custom", customType: "x", content: output, display: true, timestamp: 0 }, renderer) as unknown as Card;
    assertWholeCardToggles(card, label);
    card.setExpanded(false); mouse(card, 5, 2); assert.equal(isExpanded(card), true);
    card.setExpanded(true); assert.equal(isExpanded(card), true);
    card.setExpanded(false); assert.equal(isExpanded(card), false);
  }
});
