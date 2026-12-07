import { visibleWidth } from "@earendil-works/pi-tui";

import { formatTokens } from "./format.ts";
import type { RequestRecord } from "./records.ts";

export type ChartColor = "read" | "write" | "input" | "failed" | "axis" | "selected";

export interface ChartOptions {
	/** Total terminal columns, including the axis labels. */
	width: number;
	/** Plot rows, excluding the axis, tick, and legend rows. */
	height: number;
	selectedIndex?: number;
	/** End a historical chart window at this request without changing session legend totals. */
	lastVisibleIndex?: number;
	paint?: (color: ChartColor, text: string) => string;
}

type SegmentColor = "read" | "write" | "input";
const SEGMENTS: readonly { color: SegmentColor; glyph: string; key: "cacheRead" | "cacheWrite" | "input" }[] = [
	{ color: "read", glyph: "█", key: "cacheRead" },
	{ color: "write", glyph: "█", key: "cacheWrite" },
	{ color: "input", glyph: "█", key: "input" },
];
const EIGHTHS = "▁▂▃▄▅▆▇";
/** Legend swatches reuse the plot glyphs, so both rows share one full-cell height. */
const FAILED_GLYPH = "·";

/**
 * Column cells from the bottom up, measured in eighths of a row. Segment
 * boundaries are cumulative, so the column height always equals the prompt
 * size; a segment smaller than half a row owns no cell (the table and detail
 * page carry exact values). Only the topmost partial cell uses an eighth block.
 */
function columnCells(record: RequestRecord, maxPrompt: number, height: number): { glyph: string; color: SegmentColor }[] {
	if (maxPrompt <= 0 || height <= 0) return [];
	const scale = (height * 8) / maxPrompt;
	let cumulative = 0;
	const bounds = SEGMENTS.map((segment) => {
		cumulative += Math.max(0, record.usage[segment.key]);
		return { ...segment, end: Math.round(cumulative * scale) };
	});
	const top = bounds[bounds.length - 1]!.end;
	const segmentAt = (unit: number) => bounds.find((segment) => unit < segment.end) ?? bounds[bounds.length - 1]!;
	const cells: { glyph: string; color: SegmentColor }[] = [];
	for (let row = 0; row * 8 < top && row < height; row++) {
		const filled = Math.min(8, top - row * 8);
		if (filled === 8) {
			const segment = segmentAt(row * 8 + 4);
			cells.push({ glyph: segment.glyph, color: segment.color });
		} else {
			cells.push({ glyph: EIGHTHS[filled - 1]!, color: segmentAt(top - 1).color });
		}
	}
	return cells;
}

function clip(text: string, width: number): string {
	let result = "";
	for (const character of text) {
		if (visibleWidth(result + character) > width) break;
		result += character;
	}
	return result;
}

function paintClipped(parts: readonly { color: ChartColor; text: string }[], width: number, paint: (color: ChartColor, text: string) => string): string {
	let remaining = Math.max(0, width);
	let result = "";
	for (const part of parts) {
		if (remaining === 0) break;
		const text = clip(part.text, remaining);
		result += paint(part.color, text);
		remaining -= visibleWidth(text);
	}
	return result;
}

function sparkline(records: readonly RequestRecord[], width: number, options: ChartOptions): string[] {
	const end = options.lastVisibleIndex === undefined ? records.length : Math.max(1, records.findIndex(record => record.index === options.lastVisibleIndex) + 1);
	const visible = records.slice(Math.max(0, end - width), end);
	const max = visible.reduce((largest, record) => Math.max(largest, record.prompt), 0);
	const paint = options.paint ?? ((_color: ChartColor, text: string) => text);
	const text = visible.map(record => {
		const glyph = record.kind === "error" ? FAILED_GLYPH : max <= 0 ? "▁" : (EIGHTHS[Math.round((Math.max(0, record.prompt) / max) * 7)] ?? "█");
		return paint(record.index === options.selectedIndex ? "selected" : record.kind === "error" ? "failed" : "read", glyph);
	}).join("");
	return [text];
}

/** Compute plot geometry shared by window sizing and chart rendering. */
function plotGeometry(records: readonly RequestRecord[], width: number): { axisWidth: number; plotWidth: number; barWidth: number; capacity: number } {
	const axisWidth = Math.max(...records.map((record) => formatTokens(record.prompt).length));
	const plotWidth = Math.max(1, width - (axisWidth + 2));
	// Bars stretch to use the plot: a 2-column minimum keeps segments legible,
	// and wide terminals widen the bars instead of leaving the right side empty.
	const barWidth = Math.min(10, Math.max(1, Math.floor(plotWidth / records.length) - 1));
	const gapHint = barWidth >= 2 ? 1 : 0;
	const capacity = Math.max(1, Math.floor((plotWidth + gapHint) / (barWidth + gapHint)));
	return { axisWidth, plotWidth, barWidth, capacity };
}

/** Number of request columns that fit in the chart plot at `width`. */
export function chartWindowCapacity(records: readonly RequestRecord[], width: number): number {
	const columns = Math.max(0, Math.floor(width));
	if (records.length === 0 || columns === 0) return 0;
	if (columns < 20) return Math.max(1, columns);
	return plotGeometry(records, columns).capacity;
}

/**
 * Stabilize the 1-based exclusive end offset of a sliding chart window so the
 * window stays put while `selected` moves inside it and shifts only when needed.
 */
export function resolveChartWindow(total: number, capacity: number, selected: number, previousEnd?: number): number {
	if (total <= 0) return 0;
	const size = Math.min(total, Math.max(1, Math.floor(capacity)));
	const target = Math.max(0, Math.min(total - 1, Math.floor(selected)));
	let end = previousEnd === undefined ? total : Math.max(size, Math.min(total, Math.floor(previousEnd)));
	const start = end - size;
	if (target < start) end = Math.min(total, target + size);
	else if (target >= end) end = target + 1;
	return end;
}

/** Render a terminal-width-bounded stacked chart without themes or I/O. */
export function renderStackedChart(records: readonly RequestRecord[], options: ChartOptions): string[] {
	const width = Math.max(0, Math.floor(options.width));
	const height = Math.max(0, Math.floor(options.height));
	const paint = options.paint ?? ((_color: ChartColor, text: string) => text);
	if (records.length === 0) return [clip("暂无请求", width)];
	if (width < 20) return sparkline(records, width, options);

	const { axisWidth, plotWidth, barWidth, capacity } = plotGeometry(records, width);
	const windowEnd = options.lastVisibleIndex === undefined ? records.length : Math.max(1, records.findIndex(record => record.index === options.lastVisibleIndex) + 1);
	const windowRecords = records.slice(0, windowEnd);
	const visible = windowRecords.length > capacity ? windowRecords.slice(-capacity) : windowRecords;
	// Widen bars (up to 8) and then the gaps, so a short session still spans the frame.
	const bar = visible.length > 1
		? Math.max(1, Math.min(barWidth, Math.floor((plotWidth - (visible.length - 1)) / visible.length)))
		: barWidth;
	const gap = visible.length > 1 ? Math.max(0, Math.min(2, Math.floor((plotWidth - bar * visible.length) / (visible.length - 1)))) : 0;
	const step = bar + gap;
	const maxPrompt = visible.reduce((largest, record) => Math.max(largest, record.prompt), 0);
	const cells = Array.from({ length: height }, () => Array<string>(plotWidth).fill(" "));
	const colors = Array.from({ length: height }, () => Array<ChartColor>(plotWidth).fill("axis"));
	const topLabel = formatTokens(maxPrompt);
	const halfLabel = formatTokens(Math.round(maxPrompt / 2));
	const halfRow = Math.floor(height / 2);

	for (let position = 0; position < visible.length; position++) {
		const record = visible[position]!;
		const start = position * step;
		if (record.kind === "error") {
			if (height > 0) {
				for (let offset = 0; offset < bar; offset++) {
					cells[height - 1]![start + offset] = FAILED_GLYPH;
					colors[height - 1]![start + offset] = "failed";
				}
			}
			continue;
		}

		const column = columnCells(record, maxPrompt, height);
		for (let fromBottom = 0; fromBottom < column.length; fromBottom++) {
			const cell = column[fromBottom]!;
			const row = height - 1 - fromBottom;
			for (let offset = 0; offset < bar; offset++) {
				cells[row]![start + offset] = cell.glyph;
				colors[row]![start + offset] = cell.color;
			}
		}
	}

	const lines = cells.map((rowCells, row) => {
		const prefix = row === 0
			? `${topLabel.padStart(axisWidth)} ┤`
			: row === halfRow
				? `${halfLabel.padStart(axisWidth)} ┤`
				: `${" ".repeat(axisWidth)} ┤`;
		return paint("axis", prefix) + rowCells.map((cell, column) => paint(colors[row]![column] ?? "axis", cell)).join("");
	});

	const ticks = tickLabels(visible, plotWidth, bar, gap, record => record.index === options.selectedIndex);
	const marker = ticks.indexOf("▲");
	lines.push(paint("axis", `${" ".repeat(axisWidth)} └${marker < 0 ? ticks : ticks.slice(0, marker)}`)
		+ (marker < 0 ? "" : paint("selected", "▲") + paint("axis", ticks.slice(marker + 1))));

	const totals: { color: ChartColor; text: string }[] = SEGMENTS.map(({ color, glyph, key }, index) => ({
		color,
		text: `${index === 0 ? "" : "  "}${glyph} ${key === "cacheRead" ? "cacheRead" : key === "cacheWrite" ? "cacheWrite" : "input"} ${formatTokens(records.reduce((sum, record) => sum + record.usage[key], 0))}`,
	}));
	if (visible.some((record) => record.kind === "error")) totals.push({ color: "failed", text: `  ${FAILED_GLYPH} 失败` });
	lines.push(paintClipped(totals, width, paint));

	if (visible.length !== records.length) lines.unshift(clip(options.lastVisibleIndex === undefined || windowEnd === records.length ? `最近 ${visible.length} / 共 ${records.length} 次` : `#${visible[0]!.index}–#${visible.at(-1)!.index} / 共 ${records.length} 次`, width));
	return lines;
}

function tickLabels(records: readonly RequestRecord[], plotWidth: number, barWidth: number, gap: number, selected: (record: RequestRecord) => boolean): string {
	const cells = Array<string>(plotWidth).fill(" ");
	const marks = Array<boolean>(plotWidth).fill(false);
	for (let position = 0; position < records.length; position++) {
		const record = records[position]!;
		const start = position * (barWidth + gap);
		if (selected(record)) {
			marks[start] = true;
			continue;
		}
		if (record.index === 1 || record.index % 5 === 0) {
			const label = String(record.index);
			if (start + label.length <= plotWidth) cells.splice(start, label.length, ...Array.from(label));
		}
	}
	// A selected marker replaces an existing tick label rather than shifting it.
	for (let position = 0; position < plotWidth; position++) {
		if (marks[position]) cells[position] = "▲";
	}
	return cells.join("").trimEnd();
}
