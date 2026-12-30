import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { inspectPresentFile } from "../inspect.ts";
import { loadPresentPreview } from "../loader.ts";
import {
  DEFAULT_TEXT_LINES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_LINES,
  parsePresentFileArguments,
  PresentFileSchema,
} from "../schema.ts";

// Valid 1x1 transparent PNG (67 bytes).
const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1sAAAAASUVORK5CYII=",
  "base64",
);

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-present-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("present_file schema and argument validation", () => {
  const toolSpec = { name: "present_file", description: "present", parameters: PresentFileSchema };
  const fullArgs = (overrides: Record<string, string | number | boolean | null> = {}): Record<string, string | number | boolean | null> => ({
    path: "docs/readme.md",
    title: "null",
    caption: "null",
    offset: "null",
    limit: "default",
    ...overrides,
  });

  it("exposes an all-required closed schema without JSON null and accepts string sentinels", () => {
    assert.equal((PresentFileSchema as unknown as Record<string, unknown>).additionalProperties, false);
    assert.deepEqual(PresentFileSchema.required, ["path", "title", "caption", "offset", "limit"]);
    for (const field of PresentFileSchema.required) {
      assert.notEqual(PresentFileSchema.properties[field as keyof typeof PresentFileSchema.properties].type, "null");
    }

    const raw = { path: "docs/readme.md", title: "Readme", caption: "Overview", offset: "2", limit: "50" };
    const validated = validateToolArguments(toolSpec, { type: "toolCall", id: "1", name: "present_file", arguments: raw });
    assert.deepEqual(parsePresentFileArguments(validated), {
      path: "docs/readme.md",
      title: "Readme",
      caption: "Overview",
      offset: 2,
      limit: 50,
    });

    const sentinelRaw = fullArgs({ limit: "null" });
    const sentinelValidated = validateToolArguments(toolSpec, { type: "toolCall", id: "1b", name: "present_file", arguments: sentinelRaw });
    assert.deepEqual(parsePresentFileArguments(sentinelValidated), {
      path: "docs/readme.md",
      limitSentinel: "null",
    });

    // Host coerces JSON null to "null" for string schemas before validation.
    const coerced = validateToolArguments(toolSpec, {
      type: "toolCall",
      id: "1c",
      name: "present_file",
      arguments: { path: "chart.png", title: null, caption: null, offset: null, limit: null },
    });
    assert.deepEqual(parsePresentFileArguments(coerced), {
      path: "chart.png",
      limitSentinel: "null",
    });
  });

  it("rejects missing/unknown fields, JSON null, empty controls, and invalid integer strings at host and direct boundaries", () => {
    const badHostCases: Record<string, string | number | boolean | null>[] = [
      { path: "a.txt" },
      fullArgs({ extra: 1 }),
      fullArgs({ path: "" }),
      fullArgs({ offset: "1.5" }),
      fullArgs({ offset: "default" }),
      fullArgs({ limit: "-3" }),
      fullArgs({ limit: "1.5" }),
    ];
    for (const bad of badHostCases) {
      assert.throws(() => validateToolArguments(toolSpec, { type: "toolCall", id: "2", name: "present_file", arguments: bad }));
    }

    // "0" matches integerString's non-negative schema pattern and is rejected by min: 1 in parsePresentFileArguments.
    const zeroOffsetValidated = validateToolArguments(toolSpec, { type: "toolCall", id: "2z", name: "present_file", arguments: fullArgs({ offset: "0" }) });
    assert.throws(() => parsePresentFileArguments(zeroOffsetValidated), /positive integer/);

    assert.throws(() => parsePresentFileArguments({ path: "a.txt" }), /must be provided/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ path: "   " })), /non-empty/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ title: null })), /must not be JSON null/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ title: "" })), /is empty/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ caption: "   " })), /is empty/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ offset: "1.5" })), /positive integer/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ offset: "0" })), /positive integer/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ offset: "default" })), /positive integer/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ limit: "0" })), /positive integer/);
    assert.throws(() => parsePresentFileArguments(fullArgs({ unknown: true })), /not accepted/);
  });
});

describe("inspectPresentFile", () => {
  it("inspects PNG image into lightweight details without base64", async (t) => {
    const dir = makeTempDir(t);
    const imgPath = join(dir, "chart.png");
    writeFileSync(imgPath, ONE_BY_ONE_PNG);

    const { details, summaryText } = await inspectPresentFile(
      { path: "chart.png", title: "Daily Chart", caption: "Generated by script" },
      dir,
    );
    assert.equal(details.kind, "image");
    assert.equal(details.mimeType, "image/png");
    assert.equal(details.widthPx, 1);
    assert.equal(details.heightPx, 1);
    assert.equal(details.path, "chart.png");
    assert.equal(details.resolvedPath, imgPath);
    assert.equal(details.title, "Daily Chart");
    assert.equal(details.caption, "Generated by script");
    assert.equal("base64" in details, false);
    assert.match(summaryText, /Presented image to user: chart\.png \(1x1/);
  });

  it("rejects offset/limit for images and oversized images", async (t) => {
    const dir = makeTempDir(t);
    const imgPath = join(dir, "pic.png");
    writeFileSync(imgPath, ONE_BY_ONE_PNG);

    await assert.rejects(
      () => inspectPresentFile({ path: "pic.png", offset: 1 }, dir),
      /not images/,
    );
    await assert.rejects(
      () => inspectPresentFile(parsePresentFileArguments({
        path: "pic.png",
        title: "null",
        caption: "null",
        offset: "null",
        limit: "default",
      }), dir),
      /not images/,
    );
    await assert.doesNotReject(
      () => inspectPresentFile(parsePresentFileArguments({
        path: "pic.png",
        title: "null",
        caption: "null",
        offset: "null",
        limit: "null",
      }), dir),
    );
    await assert.rejects(
      () => inspectPresentFile({ path: "pic.png" }, dir, {
        stat: async () => ({ isFile: () => true, size: MAX_IMAGE_BYTES + 1 }) as never,
      }),
      /display limit/,
    );
  });

  it("classifies markdown, code, and plain text, and rejects missing/dir/binary/out-of-range", async (t) => {
    const dir = makeTempDir(t);
    writeFileSync(join(dir, "note.md"), "# Title\n\nBody\n");
    writeFileSync(join(dir, "app.ts"), "export const x = 1;\nconsole.log(x);\n");
    writeFileSync(join(dir, "plain.log"), "line1\nline2\nline3");
    writeFileSync(join(dir, "bin.dat"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));

    const md = await inspectPresentFile({ path: "note.md" }, dir);
    assert.equal(md.details.kind, "markdown");
    assert.equal(md.details.totalLines, 3);

    const code = await inspectPresentFile({ path: "app.ts", limit: MAX_TEXT_LINES + 500 }, dir);
    assert.equal(code.details.kind, "code");
    assert.equal(code.details.language, "typescript");
    assert.equal(code.details.limit, MAX_TEXT_LINES);

    const txt = await inspectPresentFile({ path: "plain.log", offset: 2, limit: 2 }, dir);
    assert.equal(txt.details.kind, "text");
    assert.equal(txt.details.totalLines, 3);
    assert.equal(txt.details.offset, 2);

    await assert.rejects(() => inspectPresentFile({ path: "missing.txt" }, dir), /File not found/);
    await assert.rejects(() => inspectPresentFile({ path: "." }, dir), /Not a regular file/);
    await assert.rejects(() => inspectPresentFile({ path: "bin.dat" }, dir), /binary file/i);
    await assert.rejects(() => inspectPresentFile({ path: "plain.log", offset: 10 }, dir), /exceeds file length/);
  });
});

describe("loadPresentPreview", () => {
  it("loads bounded text lines with offset/limit, UTF-8 byte cap, and handles missing files", async (t) => {
    const dir = makeTempDir(t);
    const lines = Array.from({ length: 250 }, (_, i) => `row-${i + 1}`);
    writeFileSync(join(dir, "many.txt"), lines.join("\n"));

    const { details } = await inspectPresentFile({ path: "many.txt" }, dir);
    const preview = await loadPresentPreview(details);
    assert.equal(preview.kind, "text");
    assert.equal(preview.lines.length, DEFAULT_TEXT_LINES);
    assert.equal(preview.startLine, 1);
    assert.equal(preview.lines[0], "row-1");
    assert.equal(preview.lines[DEFAULT_TEXT_LINES - 1], `row-${DEFAULT_TEXT_LINES}`);
    assert.equal(preview.truncatedByLines, true);
    assert.equal(preview.truncatedByBytes, false);

    // Byte-cap with multi-byte Chinese characters must not produce replacement chars.
    writeFileSync(join(dir, "cjk.txt"), "中文测试内容".repeat(50));
    const cjkInspect = await inspectPresentFile({ path: "cjk.txt" }, dir);
    const cjkPreview = await loadPresentPreview(cjkInspect.details, { maxTextBytes: 25 });
    assert.equal(cjkPreview.kind, "text");
    assert.equal(cjkPreview.truncatedByBytes, true);
    assert.equal(cjkPreview.lines.length, 1);
    assert.equal(cjkPreview.lines[0]!.includes("\uFFFD"), false);
    assert.ok(Buffer.byteLength(cjkPreview.lines[0]!, "utf8") <= 25);

    // Deleted file after presentation fails cleanly on load.
    unlinkSync(join(dir, "many.txt"));
    await assert.rejects(() => loadPresentPreview(details), /ENOENT/);
  });

  it("loads image preview on demand and invokes optional resize for large images", async (t) => {
    const dir = makeTempDir(t);
    writeFileSync(join(dir, "small.png"), ONE_BY_ONE_PNG);
    const { details } = await inspectPresentFile({ path: "small.png" }, dir);

    let resizeCalls = 0;
    const small = await loadPresentPreview(details, {
      resize: async () => {
        resizeCalls++;
        return null;
      },
    });
    assert.equal(small.kind, "image");
    assert.equal(small.mimeType, "image/png");
    assert.equal(small.widthPx, 1);
    assert.equal(small.heightPx, 1);
    assert.equal(resizeCalls, 0);

    // Trigger resize path when metadata dimensions exceed threshold.
    const largeDetails = { ...details, widthPx: 4000, heightPx: 3000 };
    // Simulate a PNG whose header dimensions are 4000x3000 by editing width/height bytes in IHDR.
    const bigHeaderPng = Buffer.from(ONE_BY_ONE_PNG);
    bigHeaderPng.writeUInt32BE(4000, 16);
    bigHeaderPng.writeUInt32BE(3000, 20);
    writeFileSync(join(dir, "big.png"), bigHeaderPng);
    const bigResized = await loadPresentPreview(
      { ...largeDetails, resolvedPath: join(dir, "big.png"), path: "big.png" },
      {
        resize: async () => {
          resizeCalls++;
          return {
            data: ONE_BY_ONE_PNG.toString("base64"),
            mimeType: "image/png",
            originalWidth: 4000,
            originalHeight: 3000,
            width: 1600,
            height: 1200,
            wasResized: true,
          };
        },
      },
    );
    assert.equal(resizeCalls, 1);
    assert.equal(bigResized.kind, "image");
    assert.equal(bigResized.wasResized, true);
    assert.equal(bigResized.widthPx, 1600);
    assert.equal(bigResized.heightPx, 1200);
  });
});
