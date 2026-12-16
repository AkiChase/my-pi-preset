import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHybridSearchQuery, scoreMemoryDocsBm25, tokenizeHybridText } from "../search.ts";

describe("memory hybrid CJK + ASCII BM25 search", () => {
  it("tokenizes continuous Chinese runs into overlapping bigrams and splits hyphenated ASCII identifiers", () => {
    const tokens = tokenizeHybridText("网关下划线请求头 code-wiki/v2");
    assert.ok(tokens.includes("网关"));
    assert.ok(tokens.includes("下划"));
    assert.ok(tokens.includes("划线"));
    assert.ok(tokens.includes("请求"));
    assert.ok(tokens.includes("code-wiki/v2"));
    assert.ok(tokens.includes("code"));
    assert.ok(tokens.includes("wiki"));
  });

  it("ranks relevant Chinese and English entries above noise and prioritizes active over archive", () => {
    const parsed = parseHybridSearchQuery("网关下划线请求头");
    const docs = [
      { id: "active", text: "请求头名称不能包含下划线，否则会被网关直接拒绝", headingText: "网关拒绝下划线请求头", kindBonus: 3.2, dateStr: "2026-12-16" },
      { id: "archive", text: "请求头名称不能包含下划线，否则会被网关直接拒绝", headingText: "网关拒绝下划线请求头", kindBonus: 0.8, dateStr: "2026-01-01" },
      { id: "unrelated", text: "pnpm workspace autoInstallPeers false", headingText: "pnpm", kindBonus: 3.2, dateStr: "2026-12-16" },
    ];
    const scored = scoreMemoryDocsBm25(parsed, docs, Date.parse("2026-12-16T00:00:00Z"));
    scored.sort((a, b) => b.score - a.score);
    assert.equal(scored.length, 2);
    assert.equal(scored[0]!.id, "active");
    assert.equal(scored[1]!.id, "archive");
    assert.ok(scored[0]!.score > scored[1]!.score);
  });
});
