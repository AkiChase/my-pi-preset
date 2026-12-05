import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, formatMs, formatTokens, formatTurns } from "../src/activity.ts";

test("token counts use the shared plural wording", () => {
  assert.equal(formatTokens(1), "1 token");
  assert.equal(formatTokens(512), "512 tokens");
  assert.equal(formatTokens(442_800), "442.8k tokens");
  assert.equal(formatTokens(1_200_000), "1.2M tokens");
});

test("turn counts include units and an optional limit", () => {
  assert.equal(formatTurns(1), "1 turn");
  assert.equal(formatTurns(26), "26 turns");
  assert.equal(formatTurns(1, 50), "1/50 turns");
  assert.equal(formatTurns(26, 50), "26/50 turns");
});

test("millisecond formatting matches workflow duration formatting", () => {
  assert.equal(formatMs(340), "340ms");
  assert.equal(formatMs(9_000), "9s");
  assert.equal(formatMs(405_000), "6m45s");
});

test("timestamp duration formatting keeps its running suffix", (t) => {
  t.mock.method(Date, "now", () => 406_000);
  assert.equal(formatDuration(1_000, 406_000), "6m45s");
  assert.equal(formatDuration(1_000), "6m45s (running)");
});
