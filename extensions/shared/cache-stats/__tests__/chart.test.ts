import assert from "node:assert/strict";
import { it } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

import { chartWindowCapacity, renderStackedChart, resolveChartWindow, type ChartColor } from "../chart.ts";
import type { RequestRecord } from "../records.ts";

function record(
	index: number,
	kind: RequestRecord["kind"],
	cacheRead: number,
	cacheWrite: number,
	input: number,
): RequestRecord {
	return {
		index,
		entryId: `request-${index}`,
		at: new Date("2026-12-02T06:00:00Z"),
		model: "model",
		provider: "provider",
		usage: { cacheRead, cacheWrite, input, output: 1, total: cacheRead + cacheWrite + input + 1, cost: 0 },
		prompt: cacheRead + cacheWrite + input,
		between: [],
		kind,
	};
}

const mixed = [
	record(1, "first", 400, 30, 100),
	record(2, "ok", 400, 30, 200),
	record(3, "lost", 100, 30, 600),
	record(4, "error", 0, 0, 0),
];

void it("fills the plot with wide bars, axes, partial cells, failure, and legend", () => {
	assert.deepEqual(renderStackedChart(mixed, { width: 60, height: 8 }), [
		"730 ┤                        ██████████                     ",
		"    ┤            ▇▇▇▇▇▇▇▇▇▇  ██████████                     ",
		"    ┤▆▆▆▆▆▆▆▆▆▆  ██████████  ██████████                     ",
		"    ┤██████████  ██████████  ██████████                     ",
		"365 ┤██████████  ██████████  ██████████                     ",
		"    ┤██████████  ██████████  ██████████                     ",
		"    ┤██████████  ██████████  ██████████                     ",
		"    ┤██████████  ██████████  ██████████  ··········         ",
		"    └1",
		"█ cacheRead 900  █ cacheWrite 90  █ input 900  · 失败",
	]);
	const painted = renderStackedChart(mixed, {
		width: 60,
		height: 8,
		paint: (color, text) => color === "read" || color === "write" || color === "input" ? `${color[0]}:${text}` : text,
	});
	assert.match(painted[0]!, /i:█/);
	assert.match(painted[2]!, /i:▆.*i:█/);
	assert.match(painted[3]!, /w:█.*w:█.*i:█/);
	assert.match(painted[4]!, /r:█.*r:█.*i:█/);
	assert.match(renderStackedChart(mixed, { width: 80, height: 8 }).at(-1)!, /· 失败$/);
});

void it("falls back to one column per request when the frame is dense", () => {
	const records = [...mixed.slice(0, 3), ...Array.from({ length: 5 }, (_, position) => record(position + 5, "ok", 10_000, 0, 0)), mixed[3]!];
	const rows = renderStackedChart(records, { width: 20, height: 1 });
	assert.match(rows[0]!, /▁▁█████·/);
	assert.equal(rows[1], "    └1  5");
	// Wide frames give the same requests multi-column bars instead of 1-column ones.
	assert.ok(renderStackedChart(mixed, { width: 60, height: 1 })[0]?.includes("··········"));
});

void it("shows only the most recent records when all columns cannot fit", () => {
	const many = Array.from({ length: 20 }, (_, position) => record(position + 1, position === 19 ? "error" : "ok", 4_000, 0, 0));
	const rows = renderStackedChart(many, { width: 20, height: 2 });
	assert.equal(rows[0], "最近 14 / 共 20 次");
	assert.equal(rows.length, 5);
	assert.match(rows.at(-2)!, /^ {5}└ {3}10/);
	assert.doesNotMatch(rows.at(-1)!, /· 失败/);
});

void it("always includes all legend totals, including zero totals", () => {
	assert.equal(
		renderStackedChart([record(1, "first", 0, 0, 10)], { width: 60, height: 2 }).at(-1),
		"█ cacheRead 0  █ cacheWrite 0  █ input 10",
	);
});

void it("does not inflate a segment smaller than half a row", () => {
	const rows = renderStackedChart([record(1, "first", 99, 0, 1)], { width: 30, height: 2 });
	assert.equal(rows[0], "100 ┤██████████               ");
	assert.equal(rows[1], " 50 ┤██████████               ");
	assert.equal(rows[2], "    └1");
});

void it("paints failed placeholders only on the bottom row", () => {
	const rows = renderStackedChart([record(1, "error", 0, 0, 0)], { width: 60, height: 3 });
	assert.equal(rows.filter((line) => line.includes("·")).length, 2);
	assert.match(rows[2]!, /^  ┤··········  /);
	assert.match(rows.at(-1)!, /· 失败$/);
});

void it("highlights the selected column and replaces its tick with a marker", () => {
	const records = Array.from({ length: 5 }, (_, position) => record(position + 1, "ok", 10, 0, 0));
	const calls: { color: ChartColor; text: string }[] = [];
	const rows = renderStackedChart(records, {
		width: 30,
		height: 2,
		selectedIndex: 5,
		paint: (color, text) => {
			calls.push({ color, text });
			return text;
		},
	});
	// Selection marks the tick only: bar cells keep their segment colour.
	assert.ok(!calls.some(({ color, text }) => color === "selected" && !text.includes("▲")));
	assert.equal(calls.filter(({ color }) => color === "selected").length, 1);
	assert.ok(calls.some(({ color, text }) => color === "read" && text === "█"));
	assert.match(rows.at(-2)!, /^ {3}└1 +▲$/);
	const ten = Array.from({ length: 10 }, (_, position) => record(position + 1, "ok", 10, 0, 0));
	assert.match(renderStackedChart(ten, { width: 30, height: 1, selectedIndex: 10 }).at(-2)!, /└1 +5 +▲$/);
});

void it("handles empty data and narrow sparklines", () => {
	assert.deepEqual(renderStackedChart([], { width: 60, height: 8 }), ["暂无请求"]);
	const prompts = [record(1, "error", 0, 0, 0), record(2, "ok", 0, 0, 1), record(3, "ok", 0, 0, 2), record(4, "ok", 0, 0, 4), record(5, "ok", 0, 0, 8)];
	assert.deepEqual(renderStackedChart(prompts, { width: 19, height: 8 }), ["·▂▃▅█"]);
	assert.deepEqual(renderStackedChart(prompts, { width: 3, height: 8 }), ["▃▅█"]);
});

void it("bounds every visible line to the requested terminal width", () => {
	for (let width = 0; width <= 70; width++) {
		for (const records of [mixed, Array.from({ length: 35 }, (_, position) => record(position + 1, position % 7 === 0 ? "error" : "ok", 900, 100, 2))]) {
			for (const line of renderStackedChart(records, { width, height: 5, selectedIndex: 3 })) {
				assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
			}
		}
	}
	for (const line of renderStackedChart(mixed, { width: 20, height: 3, paint: (_color, text) => `\x1b[31m${text}\x1b[0m` })) {
		assert.ok(visibleWidth(line) <= 20);
	}
});

void it("keeps shorter columns below the tallest instead of filling every column", () => {
	const rows = renderStackedChart([record(1, "first", 0, 1_000, 0), record(2, "ok", 4_000, 0, 0)], { width: 30, height: 4 });
	assert.match(rows[0]!, /┤ +██████████ *$/);
	assert.match(rows[3]!, /┤██████████ +██████████ *$/);
});

void it("historical windows preserve full-session legend totals and selected tick", () => {
  const records = [record(1, "first", 0, 100, 10), record(2, "ok", 100, 20, 10), record(3, "ok", 120, 20, 10)];
  const rows = renderStackedChart(records, { width: 78, height: 4, lastVisibleIndex: 1, selectedIndex: 1 });
  assert.match(rows[0]!, /#1–#1 \/ 共 3 次/);
  assert.ok(rows.some(line => line.includes("▲")));
  assert.match(rows.at(-1)!, /cacheRead 220.*cacheWrite 140.*input 30/);
});

void it("narrow charts retain the most recent window and selected painting", () => {
  const records = [record(1, "first", 10, 0, 0), record(2, "error", 0, 0, 0), record(3, "ok", 100, 0, 0)];
  const rows = renderStackedChart(records, { width: 2, height: 4, selectedIndex: 3, paint: (color, text) => color === "selected" ? `\x1b[31m${text}\x1b[0m` : text });
  assert.equal(rows[0], "·\x1b[31m█\x1b[0m");
  assert.equal(renderStackedChart(records, { width: 2, height: 4, lastVisibleIndex: 2 })[0], "█·");
});

void it("stabilizes sliding chart windows until selection crosses window bounds", () => {
  const many = Array.from({ length: 20 }, (_, position) => record(position + 1, "ok", 4_000, 0, 0));
  assert.equal(chartWindowCapacity([], 40), 0);
  assert.equal(chartWindowCapacity(many, 12), 12);
  assert.equal(chartWindowCapacity(many, 20), 14);
  assert.equal(resolveChartWindow(0, 14, 0), 0);
  // Default window ends at total; moving inside [6, 20) keeps end fixed at 20.
  assert.equal(resolveChartWindow(20, 14, 19), 20);
  assert.equal(resolveChartWindow(20, 14, 10, 20), 20);
  assert.equal(resolveChartWindow(20, 14, 6, 20), 20);
  // Crossing left edge slides just enough to include target while preserving capacity.
  assert.equal(resolveChartWindow(20, 14, 5, 20), 19);
  assert.equal(resolveChartWindow(20, 14, 0, 19), 14);
  // Moving inside [0, 14) keeps end fixed at 14; crossing right edge slides by 1.
  assert.equal(resolveChartWindow(20, 14, 13, 14), 14);
  assert.equal(resolveChartWindow(20, 14, 14, 14), 15);
});
