import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createOutputFilePath, sessionTaskDir } from "../src/output-file.ts";

it("session transcripts are keyed only by session id across an in-place cwd change", t => {
  const sessionId = `session-cd-${process.pid}-${Date.now()}`;
  const root = join(tmpdir(), `pi-subagents-${process.getuid?.() ?? 0}`);
  t.after(() => rmSync(join(root, sessionId), { recursive: true, force: true }));
  const first = sessionTaskDir("/old/project", sessionId);
  const second = sessionTaskDir("/new/worktree", sessionId);
  assert.equal(first, second);
  assert.equal(first, join(root, sessionId, "tasks"));
  assert.equal(createOutputFilePath("/old/project", "agent", sessionId), createOutputFilePath("/new/worktree", "agent", sessionId));
  assert.equal(first.includes("old-project"), false);
  assert.equal(first.includes("new-worktree"), false);
});
