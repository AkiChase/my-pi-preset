import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters as plain } from "node:util";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, TuiMainScreen, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { withToolCardTiming } from "../../beautify/tool-card.ts";
import { loadExtensions, ToolExecutionComponent, themeSdk } from "../../beautify/__tests__/renderer-host.mjs";
import registerPresentExtension from "../index.ts";
import { createPresentFileRenderers } from "../renderer.ts";
import type { LoadedPreview } from "../loader.ts";
import type { PresentFileDetails } from "../schema.ts";

// Valid 1x1 transparent PNG.
const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1sAAAAASUVORK5CYII=",
  "base64",
);

const screen = new TuiMainScreen({
  columns: 120,
  rows: 40,
  kittyProtocolActive: false,
  start() {},
  stop() {},
  async drainInput() {},
  write() {},
  moveBy() {},
  hideCursor() {},
  showCursor() {},
  clearLine() {},
  clearFromCursor() {},
  clearScreen() {},
  setTitle() {},
  setProgress() {},
  setProgramStatus() {},
});
screen.requestRender = () => {};
after(() => screen.stop());

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-present-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sendMouse(
  card: InstanceType<typeof ToolExecutionComponent>,
  width: number,
  x: number,
  y: number,
  type: TuiMouseEvent["type"] = "click",
  button: TuiMouseEvent["button"] = "left",
) {
  const height = card.render(width).length;
  return card.handleMouse({
    type,
    button,
    x,
    y,
    screenX: x,
    screenY: y,
    width,
    height,
    shift: false,
    alt: false,
    ctrl: false,
  } as TuiMouseEvent);
}

describe("present_file renderer and extension", () => {
  it("keeps collapsed cards zero-I/O, loads lazily on expand, and ignores stale callbacks after collapse or shutdown", async (t) => {
    const dir = makeTempDir(t);
    let active = true;
    let loadCount = 0;
    let resolveLoad!: (preview: LoadedPreview) => void;

    const renderers = createPresentFileRenderers({
      isActive: () => active,
      loadPreview: () => {
        loadCount++;
        return new Promise<LoadedPreview>(resolve => {
          resolveLoad = resolve;
        });
      },
    });

    const details: PresentFileDetails = {
      version: 1,
      path: "src/demo.ts",
      resolvedPath: join(dir, "src/demo.ts"),
      kind: "code",
      language: "typescript",
      fileBytes: 128,
      totalLines: 2,
    };

    const card = new ToolExecutionComponent(
      "present_file",
      "call-1",
      { path: "src/demo.ts" },
      { showImages: false },
      { name: "present_file", label: "present_file", ...renderers } as unknown as ToolDefinition,
      screen,
      dir,
    );
    card.updateResult({ content: [{ type: "text", text: "Presented typescript code to user: src/demo.ts (2 lines, 128 B)." }], details, isError: false });

    // Collapsed render must NOT trigger any file I/O.
    const collapsed = plain(card.render(80).join("\n"));
    assert.match(collapsed, /present_file/);
    assert.match(collapsed, /src\/demo\.ts/);
    assert.equal(loadCount, 0);

    // Expanding starts async load and renders loading placeholder synchronously.
    card.setExpanded(true);
    const loading = plain(card.render(80).join("\n"));
    assert.equal(loadCount, 1);
    assert.match(loading, /Loading preview/);

    // Collapsing before async load finishes invalidates the pending callback.
    card.setExpanded(false);
    card.render(80);
    resolveLoad({
      kind: "code",
      lines: ["const stale = 1;"],
      startLine: 1,
      totalLines: 1,
      truncatedByLines: false,
      truncatedByBytes: false,
      language: "typescript",
      empty: false,
    });
    await new Promise(r => setTimeout(r, 10));
    assert.doesNotMatch(plain(card.render(80).join("\n")), /stale/);

    // Re-expanding loads again and displays highlighted numbered lines + truncation notice.
    card.setExpanded(true);
    card.render(80);
    assert.equal(loadCount, 2);
    resolveLoad({
      kind: "code",
      lines: ["const alpha = 1;", "const beta = 2;"],
      startLine: 10,
      totalLines: 500,
      truncatedByLines: true,
      truncatedByBytes: false,
      language: "typescript",
      empty: false,
    });
    await new Promise(r => setTimeout(r, 10));
    const ready = plain(card.render(80).join("\n"));
    assert.match(ready, /10 │ const alpha = 1;/);
    assert.match(ready, /11 │ const beta = 2;/);
    assert.match(ready, /showing lines 10-11 of 500/);

    // Shutdown prevents late callbacks from rendering.
    card.setExpanded(false);
    card.render(80);
    card.setExpanded(true);
    card.render(80);
    active = false;
    resolveLoad({
      kind: "code",
      lines: ["const afterShutdown = true;"],
      startLine: 1,
      totalLines: 1,
      truncatedByLines: false,
      truncatedByBytes: false,
      language: "typescript",
      empty: false,
    });
    await new Promise(r => setTimeout(r, 10));
    assert.doesNotMatch(plain(card.render(80).join("\n")), /afterShutdown/);
  });

  it("renders markdown and handles missing file errors gracefully", async (t) => {
    const dir = makeTempDir(t);
    const mdDetails: PresentFileDetails = {
      version: 1,
      path: "guide.md",
      resolvedPath: join(dir, "guide.md"),
      kind: "markdown",
      title: "User Guide",
      caption: "Key notes",
      fileBytes: 64,
      totalLines: 3,
    };

    const mdRenderers = createPresentFileRenderers({
      loadPreview: async () => ({
        kind: "markdown",
        lines: ["# Welcome", "", "- item one"],
        startLine: 1,
        totalLines: 3,
        truncatedByLines: false,
        truncatedByBytes: false,
        empty: false,
      }),
    });

    const mdCard = new ToolExecutionComponent(
      "present_file",
      "call-md",
      { path: "guide.md", title: "User Guide", caption: "Key notes" },
      { showImages: false },
      { name: "present_file", label: "present_file", ...mdRenderers } as unknown as ToolDefinition,
      screen,
      dir,
    );
    mdCard.updateResult({ content: [{ type: "text", text: "Presented markdown to user: guide.md (3 lines, 64 B)." }], details: mdDetails, isError: false });
    mdCard.setExpanded(true);
    mdCard.render(80);
    await new Promise(r => setTimeout(r, 10));
    const mdOutput = plain(mdCard.render(80).join("\n"));
    assert.match(mdOutput, /User Guide/);
    assert.match(mdOutput, /path: guide\.md/);
    assert.match(mdOutput, /Key notes/);
    assert.match(mdOutput, /Welcome/);
    assert.match(mdOutput, /item one/);

    // Missing file on expand shows readable warning without throwing.
    const missingRenderers = createPresentFileRenderers({
      loadPreview: async () => {
        throw new Error("ENOENT: no such file or directory");
      },
    });
    const missingCard = new ToolExecutionComponent(
      "present_file",
      "call-missing",
      { path: "gone.txt" },
      { showImages: false },
      { name: "present_file", label: "present_file", ...missingRenderers } as unknown as ToolDefinition,
      screen,
      dir,
    );
    missingCard.updateResult({
      content: [{ type: "text", text: "Presented text to user: gone.txt (1 line, 10 B)." }],
      details: { ...mdDetails, path: "gone.txt", title: undefined, caption: undefined, kind: "text" },
      isError: false,
    });
    missingCard.setExpanded(true);
    missingCard.render(80);
    await new Promise(r => setTimeout(r, 10));
    const errOutput = plain(missingCard.render(80).join("\n"));
    assert.match(errOutput, /File unavailable:/);
    assert.match(errOutput, /gone\.txt/);
  });

  it("toggles image zoom (60 cols <-> fit) on image click without collapsing the card, while header/hint clicks still collapse", async (t) => {
    const dir = makeTempDir(t);
    const prevCaps = getCapabilities();
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    t.after(() => setCapabilities(prevCaps));

    const imgDetails: PresentFileDetails = {
      version: 1,
      path: "plot.png",
      resolvedPath: join(dir, "plot.png"),
      kind: "image",
      mimeType: "image/png",
      widthPx: 800,
      heightPx: 400,
      fileBytes: ONE_BY_ONE_PNG.length,
    };

    const renderers = createPresentFileRenderers({
      loadPreview: async () => ({
        kind: "image",
        base64: ONE_BY_ONE_PNG.toString("base64"),
        mimeType: "image/png",
        widthPx: 800,
        heightPx: 400,
        wasResized: false,
      }),
    });

    // Verify Beautify cooperative timing adapter seam works.
    const timed = withToolCardTiming(renderers, () => ({ kind: "execution", durationMs: 250 }));
    assert.ok(timed, "present_file renderers must cooperate with Beautify timing adapter");

    const width = 100;
    const card = new ToolExecutionComponent(
      "present_file",
      "call-img",
      { path: "plot.png" },
      { showImages: false },
      { name: "present_file", label: "present_file", ...timed } as unknown as ToolDefinition,
      screen,
      dir,
    );
    card.updateResult({ content: [{ type: "text", text: "Presented image to user: plot.png (800x400, 67 B)." }], details: imgDetails, isError: false });

    // Click card header row (row 2: spacer=0, box top pad=1, heading=2) to expand.
    sendMouse(card, width, 5, 2, "click", "left");
    card.render(width);
    await new Promise(r => setTimeout(r, 10));

    const rowsCompact = card.render(width);
    const compactText = plain(rowsCompact.join("\n"));
    assert.match(compactText, /60 cols · click image for fit/);
    assert.match(compactText, /execution 0\.3s/);

    // Locate the Kitty image sequence row inside the rendered card.
    const imageRow = rowsCompact.findIndex((line: string) => line.includes("\x1b_G"));
    assert.ok(imageRow > 0, "expected Kitty image escape sequence in expanded card");

    // Drag/right-click on image must not be consumed or toggle zoom.
    assert.equal(sendMouse(card, width, 5, imageRow, "drag", "left"), undefined);
    assert.equal(sendMouse(card, width, 5, imageRow, "click", "right"), undefined);
    assert.match(plain(card.render(width).join("\n")), /60 cols · click image for fit/);

    // Left click on image switches to fit WITHOUT collapsing the card.
    const zoomClick = sendMouse(card, width, 5, imageRow, "click", "left");
    assert.equal(zoomClick?.handled, true);
    const rowsFit = card.render(width);
    const fitText = plain(rowsFit.join("\n"));
    assert.match(fitText, /fit \(\d+ cols\) · click image for 60 cols/);

    // Second left click on image switches back to 60 cols.
    const fitImageRow = rowsFit.findIndex((line: string) => line.includes("\x1b_G"));
    assert.ok(fitImageRow > 0);
    sendMouse(card, width, 5, fitImageRow, "click", "left");
    assert.match(plain(card.render(width).join("\n")), /60 cols · click image for fit/);

    // Clicking empty space to the right of the 60-col image (x = 80) must collapse the card, not zoom.
    const compactImageRow = card.render(width).findIndex((line: string) => line.includes("\x1b_G"));
    assert.ok(compactImageRow > 0);
    sendMouse(card, width, 80, compactImageRow, "click", "left");
    const collapsedByRightSpace = plain(card.render(width).join("\n"));
    assert.doesNotMatch(collapsedByRightSpace, /click image for/);

    // Re-expand and verify clicking heading row (row 2) also collapses the card.
    sendMouse(card, width, 5, 2, "click", "left");
    card.render(width);
    await new Promise(r => setTimeout(r, 10));
    assert.match(plain(card.render(width).join("\n")), /click image for fit/);
    sendMouse(card, width, 5, 2, "click", "left");
    const collapsedAgain = plain(card.render(width).join("\n"));
    assert.doesNotMatch(collapsedAgain, /click image for/);
  });

  it("registers cleanly via real host extension loader and produces lightweight results", async (t) => {
    const dir = makeTempDir(t);
    writeFileSync(join(dir, "sample.png"), ONE_BY_ONE_PNG);

    // 1. Direct registration check with fake pi.
    const tools: ToolDefinition[] = [];
    const handlers = new Map<string, () => void>();
    const fakePi = {
      registerTool(def: ToolDefinition) { tools.push(def); },
      on(event: string, fn: () => void) { handlers.set(event, fn); },
    } as unknown as ExtensionAPI;
    registerPresentExtension(fakePi);
    assert.equal(tools.length, 1);
    assert.equal(tools[0]!.name, "present_file");
    assert.ok(tools[0]!.promptSnippet);
    assert.ok(tools[0]!.promptGuidelines?.some(g => g.includes("Present_file usage:")));

    const res = await tools[0]!.execute(
      "t1",
      { path: "sample.png", title: "Sample", caption: "null", offset: "null", limit: "null" },
      undefined,
      undefined,
      { cwd: dir } as never,
    );
    assert.equal(res.content.some(b => b.type === "image"), false, "content must never include image blocks");
    assert.equal(res.content.length, 1);
    assert.match((res.content[0] as { text: string }).text, /Presented image to user: sample\.png/);
    assert.equal((res.details as PresentFileDetails).kind, "image");
    assert.equal("base64" in (res.details as Record<string, unknown>), false);

    // Pending/error card hides "null"/"default" sentinels and formats integer-string ranges.
    const sentinelCard = new ToolExecutionComponent(
      "present_file",
      "call-sentinel",
      { path: "src/app.ts", title: "null", caption: "null", offset: "10", limit: "20" },
      { showImages: false },
      tools[0]!,
      screen,
      dir,
    );
    const sentinelSummary = plain(sentinelCard.render(80).join("\n"));
    assert.doesNotMatch(sentinelSummary, /\bnull\b/);
    assert.match(sentinelSummary, /src\/app\.ts:10-29/);

    handlers.get("session_shutdown")?.();

    // 2. Real Pi extension loader check.
    const loaded = await loadExtensions([fileURLToPath(new URL("../../present.ts", import.meta.url))], dir);
    assert.equal(loaded.errors.length, 0, `extension load errors: ${JSON.stringify(loaded.errors)}`);
    assert.ok(loaded.extensions.some((ext: { tools: Map<string, unknown> }) => ext.tools.has("present_file")));
  });
});

// Keep themeSdk referenced to ensure theme initialization matches host tests.
assert.ok(themeSdk);
