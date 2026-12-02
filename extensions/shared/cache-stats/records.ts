import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface DeriveConstants {
	lostMinTokens: number;
	lostMinRatio: number;
	ttlMs: number;
	ttl1hMs: number;
}

/** A lost prefix must be both material in size and material relative to the prior prompt. */
export const DERIVE_CONSTANTS: DeriveConstants = {
	lostMinTokens: 2_000,
	lostMinRatio: 0.2,
	// Provider default prompt-cache TTL, and the extended TTL used when a request writes 1h cache.
	ttlMs: 300_000,
	ttl1hMs: 3_600_000,
};

export interface RequestRecord {
	index: number;
	entryId: string;
	at: Date;
	gapMs?: number;
	model: string;
	provider: string;
	api?: string;
	stopReason?: string;
	usage: {
		input: number;
		cacheRead: number;
		cacheWrite: number;
		cacheWrite1h?: number;
		output: number;
		reasoning?: number;
		total: number;
		cost: number;
	};
	prompt: number;
	hitRate?: number;
	deltaPrompt?: number;
	lost?: number;
	between: SessionEntry[];
	kind: "first" | "ok" | "lost" | "error";
	cause?: "first" | "ttl" | "edited" | "switch" | "prefix" | "error";
	/** Which identity changed for a "switch" cause; exactly what the numbers compare. */
	switched?: "model" | "provider" | "both";
}
