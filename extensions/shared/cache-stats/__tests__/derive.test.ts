import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { deriveRequests } from "../derive.ts";

const start = Date.UTC(2026, 11, 2, 6, 0, 0);
let nextId = 0;

type AssistantOptions = {
	input?: number;
	cacheRead?: number;
	cacheWrite?: number;
	output?: number;
	cacheWrite1h?: number;
	stopReason?: string;
	model?: string;
	provider?: string;
};

function assistant(at: number, options: AssistantOptions = {}): SessionEntry {
	const input = options.input ?? 0;
	const cacheRead = options.cacheRead ?? 0;
	const cacheWrite = options.cacheWrite ?? 0;
	const output = options.output ?? 10;
	return {
		type: "message",
		id: `assistant-${++nextId}`,
		parentId: null,
		timestamp: new Date(start + at).toISOString(),
		message: {
			role: "assistant",
			content: [],
			api: "anthropic-messages",
			provider: options.provider ?? "provider",
			model: options.model ?? "model",
			usage: {
				input,
				output,
				cacheRead,
				cacheWrite,
				...(options.cacheWrite1h === undefined ? {} : { cacheWrite1h: options.cacheWrite1h }),
				totalTokens: input + cacheRead + cacheWrite + output,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: options.stopReason ?? "stop",
			timestamp: start + at,
		},
	} as unknown as SessionEntry;
}

function entry(type: string, at: number, extra: Record<string, unknown> = {}): SessionEntry {
	return {
		type,
		id: `${type}-${++nextId}`,
		parentId: null,
		timestamp: new Date(start + at).toISOString(),
		...extra,
	} as unknown as SessionEntry;
}

function pair(previousPrompt: number, cacheRead: number, gapMs = 8_000) {
	return deriveRequests([
		assistant(0, { input: previousPrompt }),
		assistant(gapMs, { input: 1_000, cacheRead }),
	]);
}

void it("returns no records for empty input and ignores non-assistant entries", () => {
	assert.deepEqual(deriveRequests([]), []);
	const records = deriveRequests([
		entry("message", 0, { message: { role: "user", content: "hello", timestamp: start } }),
		entry("usage", 1, { kind: "cache_warm", provider: "p", model: "m", usage: { input: 999 } }),
		assistant(2, { input: 100, cacheRead: 900 }),
	]);
	assert.equal(records.length, 1);
	assert.equal(records[0]?.entryId, `assistant-${nextId}`);
});

void it("derives first and normal records with prompt, hit rate, delta, loss, gap, and strict between entries", () => {
	const first = assistant(0, { input: 100, cacheRead: 900 });
	const middle = entry("usage", 1_000, { kind: "cache_warm", provider: "p", model: "m", usage: {} });
	const user = entry("message", 2_000, { message: { role: "user", content: "next", timestamp: start + 2_000 } });
	const second = assistant(8_000, { input: 150, cacheRead: 850 });
	const records = deriveRequests([first, middle, user, second]);

	assert.equal(records[0]?.kind, "first");
	assert.equal(records[0]?.cause, "first");
	assert.equal(records[0]?.prompt, 1_000);
	assert.equal(records[0]?.hitRate, 0.9);
	assert.equal(records[0]?.gapMs, undefined);
	assert.equal(records[0]?.lost, undefined);
	assert.deepEqual(records[0]?.between, []);

	assert.equal(records[1]?.kind, "ok");
	assert.equal(records[1]?.cause, undefined);
	assert.equal(records[1]?.prompt, 1_000);
	assert.equal(records[1]?.hitRate, 0.85);
	assert.equal(records[1]?.deltaPrompt, 0);
	assert.equal(records[1]?.lost, 150);
	assert.equal(records[1]?.gapMs, 8_000);
	assert.deepEqual(records[1]?.between, [middle, user]);
});

void it("marks a material prefix loss and keeps partial cache reads in the prompt total", () => {
	const [first, second] = deriveRequests([
		assistant(0, { input: 10_000 }),
		assistant(8_000, { input: 1_000, cacheRead: 2_500 }),
	]);
	assert.equal(first?.prompt, 10_000);
	assert.equal(second?.kind, "lost");
	assert.equal(second?.cause, "prefix");
	assert.equal(second?.lost, 7_500);
	assert.equal(second?.deltaPrompt, -6_500);

	const withWrite = deriveRequests([
		assistant(0, { input: 1_000, cacheRead: 8_000, cacheWrite: 1_000 }),
		assistant(8_000, { input: 1_000, cacheRead: 8_000 }),
	]);
	assert.equal(withWrite[0]?.prompt, 10_000);
	assert.equal(withWrite[1]?.lost, 2_000);
	assert.equal(withWrite[1]?.kind, "lost");
});

void it("keeps errors in index and gap while carrying the last valid loss baseline forward", () => {
	const error = assistant(8_000, { stopReason: "error" });
	const middle = entry("usage", 12_000, { kind: "cache_warm", provider: "p", model: "m", usage: {} });
	const records = deriveRequests([
		assistant(0, { input: 1_000, cacheRead: 9_000 }),
		error,
		middle,
		assistant(16_000, { input: 1_000, cacheRead: 8_000 }),
	]);

	assert.equal(records[1]?.index, 2);
	assert.equal(records[1]?.kind, "error");
	assert.equal(records[1]?.cause, "error");
	assert.equal(records[1]?.gapMs, 8_000);
	assert.equal(records[1]?.lost, undefined);
	assert.equal(records[1]?.hitRate, undefined);

	assert.equal(records[2]?.index, 3);
	assert.equal(records[2]?.gapMs, 8_000, "the failed assistant entry participates in the next gap");
	assert.equal(records[2]?.lost, 2_000, "the failed entry does not replace the valid baseline");
	assert.equal(records[2]?.deltaPrompt, -1_000);
	assert.deepEqual(records[2]?.between, [middle]);
});

void it("treats a zero-prompt response as an error and lets the next valid request be first", () => {
	const records = deriveRequests([
		assistant(0),
		assistant(8_000, { input: 100, cacheRead: 900 }),
	]);
	assert.equal(records[0]?.kind, "error");
	assert.equal(records[0]?.cause, "error");
	assert.equal(records[1]?.kind, "first");
	assert.equal(records[1]?.cause, "first");
	assert.equal(records[1]?.lost, undefined);
});

void it("attributes losses to context edits, compaction, and branch summaries before other causes", () => {
	for (const type of ["context_edit", "compaction", "branch_summary"]) {
		const records = deriveRequests([
			assistant(0, { input: 10_000 }),
			entry(type, 1_000),
			assistant(301_000, { input: 1_000, cacheRead: 0, model: "other" }),
		]);
		assert.equal(records[1]?.kind, "lost");
		assert.equal(records[1]?.cause, "edited", type);
	}
});

void it("attributes losses to model or provider switches before TTL", () => {
	for (const options of [{ model: "other" }, { provider: "other" }]) {
		const records = deriveRequests([
			assistant(0, { input: 10_000 }),
			assistant(301_000, { input: 1_000, cacheRead: 0, ...options }),
		]);
		assert.equal(records[1]?.cause, "switch");
	}
});

void it("uses TTL only above five minutes and otherwise falls back to prefix", () => {
	assert.equal(pair(10_000, 0, 300_000)[1]?.cause, "prefix");
	assert.equal(pair(10_000, 0, 300_001)[1]?.cause, "ttl");
});

void it("enforces both lost-token and lost-ratio threshold boundaries", () => {
	assert.equal(pair(10_000, 8_001)[1]?.lost, 1_999);
	assert.equal(pair(10_000, 8_001)[1]?.kind, "ok");
	assert.equal(pair(10_000, 8_000)[1]?.lost, 2_000);
	assert.equal(pair(10_000, 8_000)[1]?.kind, "lost");

	assert.equal(pair(100_000, 81_000)[1]?.lost, 19_000);
	assert.equal(pair(100_000, 81_000)[1]?.kind, "ok");
	assert.equal(pair(100_000, 80_000)[1]?.lost, 20_000);
	assert.equal(pair(100_000, 80_000)[1]?.kind, "lost");
});

it("searches for context edits back to the last valid baseline across a failed request", () => {
	const records = deriveRequests([
		assistant(0, { cacheWrite: 10_000 }),
		entry("context_edit", 1_000),
		assistant(2_000, { stopReason: "error" }),
		assistant(4_000, { cacheWrite: 10_000 }),
	]);
	assert.equal(records[2]?.kind, "lost");
	assert.equal(records[2]?.cause, "edited");
});

it("uses a one-hour TTL when the baseline wrote 1h cache", () => {
	const within = deriveRequests([
		assistant(0, { cacheWrite: 10_000, cacheWrite1h: 10_000 }),
		assistant(30 * 60_000, { cacheWrite: 10_000 }),
	]);
	assert.equal(within[1]?.cause, "prefix");
	const beyond = deriveRequests([
		assistant(0, { cacheWrite: 10_000, cacheWrite1h: 10_000 }),
		assistant(3_600_001, { cacheWrite: 10_000 }),
	]);
	assert.equal(beyond[1]?.cause, "ttl");
});
