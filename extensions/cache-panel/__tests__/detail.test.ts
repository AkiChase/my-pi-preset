import assert from "node:assert/strict";
import { it } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { buildDetailBody, buildDetailHeader, diagnosis, sanitize, shortCause } from "../detail.ts";
import { DERIVE_CONSTANTS, type RequestRecord } from "../../shared/cache-stats/records.ts";
import { assistantEntry, customEntry, snapshotOf } from "./helpers.ts";

const paint = (_color: string, text: string) => text;
const fixtures = () => {
  const entries = [assistantEntry("base", { input: 100, cacheRead: 9000, cacheWrite: 1000, output: 10 }), customEntry("edit", "context_edit", {}), customEntry("edit2", "context_edit", {}), assistantEntry("current", { input: 2, cacheRead: 0, cacheWrite: 10000, output: 20 })];
  const snapshot = snapshotOf(entries); return { record: snapshot.records[1]!, base: snapshot.records[0]!, context: { ...snapshot.details[1]!, userText: "用户\u0007中文" } };
};
const render = (record: RequestRecord, previous?: RequestRecord, context = fixtures().context, width = 78) => [...buildDetailHeader(record, width, paint), ...buildDetailBody(record, { ...context, previousValid: previous }, width, paint)];

it("covers every diagnosis table case", () => {
  const { record, base } = fixtures();
  assert.deepEqual(diagnosis({ ...record, kind: "first" }, { sinceBase: [] }), ["首次请求 · 建立缓存"]);
  assert.deepEqual(diagnosis({ ...record, kind: "error", stopReason: "503", prompt: 0, usage: { ...record.usage, output: 0 } }, { sinceBase: [] }), ["请求失败 · 503", "无用量数据"]);
  assert.deepEqual(diagnosis({ ...record, kind: "ok", hitRate: 0.99 }, { previousValid: base, sinceBase: [] }), ["命中 99%", "间隔 0s"]);
  assert.equal(diagnosis({ ...record, cause: "edited" }, { previousValid: base, sinceBase: fixtures().context.sinceBase })[0], "缓存命中下降 · 区间内有上下文变更");
  assert.equal(diagnosis({ ...record, cause: "switch", model: "new" }, { previousValid: base, sinceBase: [] })[0], "缓存命中下降 · 模型变更");
  assert.match(diagnosis({ ...record, cause: "switch", model: "new" }, { previousValid: base, sinceBase: [] })[1]!, /m → new/);
  assert.equal(diagnosis({ ...record, cause: "ttl", gapMs: DERIVE_CONSTANTS.ttlMs + 1000 }, { previousValid: base, sinceBase: [] })[0], "缓存命中下降 · 超出估计 TTL");
  assert.equal(diagnosis(record, { previousValid: base, sinceBase: [] })[0], "缓存命中下降 · 无缓存读取");
  assert.match(diagnosis({ ...record, usage: { ...record.usage, cacheRead: 12345 }, prompt: record.prompt + 12345 }, { previousValid: base, sinceBase: [] })[0], /缓存命中下降 · 读取减少/);
  // Facts, not causes: the numbers being compared are stated explicitly.
  assert.match(diagnosis(record, { previousValid: base, sinceBase: [] })[1]!, /上一条 prompt .* · 本次读取 .* · 未读回 /);
});

it("Token secondary row appears only for non-zero 1h/reasoning and numbers are grouped", () => {
  const { record } = fixtures();
  const plain = render(record).join("\n"); assert.match(plain, /10,002/); assert.doesNotMatch(plain, /1h 50|reasoning 56/);
  const secondary = render({ ...record, usage: { ...record.usage, cacheWrite1h: 50377, reasoning: 56 } }).join("\n");
  assert.match(secondary, /1h 50,377/); assert.match(secondary, /reasoning 56/);
});

it("composition percentages include tiny non-zero segments and Unicode width bounds", () => {
  const { record } = fixtures();
  const text = render({ ...record, prompt: 1000000, usage: { ...record.usage, input: 1, cacheRead: 999999, cacheWrite: 0 } }).join("\n");
  assert.match(text, /read 100%[\s\S]*write 0%[\s\S]*input <0.1%/);
  for (const width of [1, 8, 20, 40, 78, 120]) {
    const lines = render(record, undefined, undefined, width);
    assert.ok(lines.every(line => visibleWidth(line) <= width), `${width}: ${lines.join("\n")}`);
  }
});

it("interval event counts include custom types; trace status and attributes are listed", () => {
  const { record } = fixtures();
  const traceEntry = customEntry("trace", "preset.response-trace.v2", {});
  const trace = { version: 2 as const, targetEntryId: record.entryId, status: 200, provider: "p", api: "a", model: "m", receivedAt: "2026-12-02T06:11:32.037Z",
    attributes: { "x-trace-id": "38d3b9c3123456789534953", usage: { output: 3 }, "\x1b[31mbad": "x\ny" }, truncated: ["usage"] };
  const synthetic = { ...trace, status: undefined, attributes: {}, truncated: undefined };
  const text = render(record, undefined, { ...fixtures().context, trace, traceEntry, additionalTraces: [{ data: synthetic, entry: traceEntry }] }).join("\n");
  assert.match(text, /context_edit ×2/); assert.match(text, /Trace\s+200 · \d\d:\d\d:\d\d\.\d{3}/);
  assert.match(text, /x-trace-id  38d3b9c3123456789534953/); assert.match(text, /usage  \{"output":3\}/);
  assert.match(text, /bad  x y/); assert.ok(!text.includes("\x1b[31mbad"));
  assert.match(text, /truncated: usage/);
  assert.match(text, /\n\s+— · \d\d:\d\d/); assert.match(text, /\(no attributes\)/);
  assert.match(text, /preset.response-trace.v2/);
  const absent = render(record).join("\n"); assert.match(absent, /Trace\s+—  response-trace 未记录/);
  assert.match(absent, /用户\s+用户 中文/); assert.match(absent, /响应\s+response/);
});

it("raw JSON is pretty, bounded per entry and truncated with marker", () => {
  const { record } = fixtures();
  const entry = assistantEntry(record.entryId, undefined, { content: [{ type: "text", text: "x".repeat(5000) }] });
  const lines = [...buildDetailHeader(record, 78, paint), ...buildDetailBody(record, { entry, userText: "", sinceBase: [] }, 78, paint)];
  const text = lines.join("\n");
  assert.match(text, /\n   \{\n     "type": "message"/); assert.match(text, /… truncated/);
  assert.ok(text.length < 9000);
});

it("sanitizes terminal sequences and controls, collapses external text before styling", () => {
  assert.equal(sanitize("\x1b[31m中文\x1b[0m\u0000\x07\n text"), "中文 text");
  const { record } = fixtures();
  const context = { entry: assistantEntry(record.entryId, undefined, { model: "\x1b]52;unsafe\x07模型", content: [{ type: "text", text: "line\n\u0000response" }] }), userText: "\u001b[31mred\u0007中文" };
  const text = [...buildDetailHeader(record, 78, paint), ...buildDetailBody(record, { ...context, sinceBase: [] }, 78, paint)].join("\n");
  const display = text.split(" 原始记录 ")[0]!;
  assert.doesNotMatch(display, /unsafe|\u0000|\u0007/); assert.match(display, /red 中文/);
  // Raw JSON preserves the exact node; escaped control characters are inert text.
  assert.match(text, /\\u001b/);
});

it("failed responses retain reported tokens and provider-only switches identify the provider", () => {
  const { record, base, context } = fixtures();
  const failed = { ...record, kind: "error" as const, stopReason: "error" };
  assert.equal(diagnosis(failed, { previousValid: base, sinceBase: [] })[1], "已记录部分用量");
  assert.match(buildDetailBody(failed, context, 78, paint).join("\n"), /10,002/);
  const changed = { ...record, kind: "lost" as const, cause: "switch" as const, switched: "provider" as const, provider: "other" };
  assert.equal(diagnosis(changed, { previousValid: base, sinceBase: [] })[0], "缓存命中下降 · provider 变更");
  assert.match(diagnosis(changed, { previousValid: base, sinceBase: [] })[1]!, /p → other/);
  assert.equal(shortCause(changed), "provider 变更");
  const modelChanged = { ...changed, switched: "model" as const, provider: base.provider, model: "m2" };
  assert.equal(shortCause(modelChanged), "模型变更");
  assert.equal(shortCause({ ...changed, switched: "both" as const }), "模型与 provider 变更");
});
