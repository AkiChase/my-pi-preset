import assert from "node:assert/strict";
import { appendFileSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { performSessionCd } from "../controller.ts";
import { readSessionFile, rewrittenSessionBytes, validateSessionFile } from "../session-file.ts";
import { harness } from "./helpers.ts";

function rewriteHeader(h: ReturnType<typeof harness>, change: (header: Record<string, unknown>) => void): void {
  const bytes = readFileSync(h.file!);
  const newline = bytes.indexOf(0x0a);
  const header = JSON.parse(bytes.subarray(0, newline).toString("utf8")) as Record<string, unknown>;
  change(header);
  writeFileSync(h.file!, Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), bytes.subarray(newline + 1)]));
}

it("rewrites only the first-line cwd token and preserves every later byte", t => {
  const h = harness(t);
  const snapshot = validateSessionFile(h.ctx);
  const original = readFileSync(h.file!);
  const rewritten = rewrittenSessionBytes(snapshot, h.newCwd);
  const originalLines = original.toString("utf8").split("\n");
  const rewrittenLines = rewritten.toString("utf8").split("\n");
  assert.equal(JSON.parse(rewrittenLines[0]!).cwd, h.newCwd);
  assert.deepEqual(rewrittenLines.slice(1), originalLines.slice(1));
  assert.ok(rewritten.subarray(rewritten.indexOf(0x0a) + 1).equals(original.subarray(original.indexOf(0x0a) + 1)));
});

for (const [name, change, pattern] of [
  ["wrong header type", (header: Record<string, unknown>) => { header.type = "other"; }, /type/],
  ["wrong header version", (header: Record<string, unknown>) => { header.version = 2; }, /version/],
  ["missing header cwd", (header: Record<string, unknown>) => { delete header.cwd; }, /cwd/],
] as const) {
  it(`refuses ${name} before mutation`, async t => {
    const h = harness(t);
    rewriteHeader(h, change);
    const before = readFileSync(h.file!);
    await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), pattern);
    assert.deepEqual(readFileSync(h.file!), before);
    assert.equal(process.cwd(), h.oldCwd);
  });
}

it("refuses malformed header JSON before mutation", async t => {
  const h = harness(t);
  writeFileSync(h.file!, "not-json\n");
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /JSON|header/i);
  assert.equal(readFileSync(h.file!, "utf8"), "not-json\n");
  assert.equal(process.cwd(), h.oldCwd);
});

it("refuses memory/disk mismatch without rewriting either side", async t => {
  const h = harness(t);
  appendFileSync(h.file!, `${JSON.stringify({ type: "custom", id: "external", parentId: null, timestamp: new Date().toISOString(), customType: "external", data: {} })}\n`);
  const before = readFileSync(h.file!);
  const entries = h.manager.getEntries();
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /memory and disk differ/);
  assert.deepEqual(readFileSync(h.file!), before);
  assert.deepEqual(h.manager.getEntries(), entries);
  assert.equal(process.cwd(), h.oldCwd);
});

it("refuses a non-persisted session", async t => {
  const h = harness(t, { persisted: false });
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /no persisted file/);
  assert.equal(process.cwd(), h.oldCwd);
});

it("refuses a missing session file", async t => {
  const h = harness(t);
  unlinkSync(h.file!);
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /does not exist|cannot be read/);
  assert.equal(process.cwd(), h.oldCwd);
});

it("refuses missing and non-directory targets before session mutation", async t => {
  const h = harness(t);
  const before = readFileSync(h.file!);
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: join(h.root, "missing") }), /does not exist/);
  const file = join(h.root, "plain-file"); writeFileSync(file, "x");
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: file }), /not a directory/);
  assert.deepEqual(readFileSync(h.file!), before);
  assert.equal(process.cwd(), h.oldCwd);
});

it("reads canonical v3 headers and all persisted entries", t => {
  const h = harness(t);
  const snapshot = readSessionFile(h.file!);
  assert.equal(snapshot.header.version, 3);
  assert.equal(snapshot.entries.length, h.manager.getEntries().length);
});
