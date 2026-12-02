import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { DERIVE_CONSTANTS, type RequestRecord } from "./records.ts";

function isEdited(entry: SessionEntry): boolean {
	return entry.type === "context_edit" || entry.type === "compaction" || entry.type === "branch_summary";
}

/** A baseline that wrote 1h cache is assumed to have extended the prefix TTL to one hour. */
export function ttlFor(base: RequestRecord): number {
	return (base.usage.cacheWrite1h ?? 0) > 0 ? DERIVE_CONSTANTS.ttl1hMs : DERIVE_CONSTANTS.ttlMs;
}

/** Derive request records from an already-selected session branch. */
export function deriveRequests(entries: readonly SessionEntry[]): RequestRecord[] {
	const records: RequestRecord[] = [];
	let previousAssistant: { entry: SessionEntry; position: number } | undefined;
	let previousValid: { record: RequestRecord; position: number } | undefined;

	for (let position = 0; position < entries.length; position++) {
		const entry = entries[position]!;
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;

		const message = entry.message;
		const usage = message.usage;
		const input = usage?.input ?? 0;
		const cacheRead = usage?.cacheRead ?? 0;
		const cacheWrite = usage?.cacheWrite ?? 0;
		const output = usage?.output ?? 0;
		const prompt = input + cacheRead + cacheWrite;
		const failed = prompt === 0 || message.stopReason === "error";
		const at = new Date(entry.timestamp);
		const between = previousAssistant ? entries.slice(previousAssistant.position + 1, position) : [];
		const gapMs = previousAssistant ? at.getTime() - new Date(previousAssistant.entry.timestamp).getTime() : undefined;
		const index = records.length + 1;
		const record: RequestRecord = {
			index,
			entryId: entry.id,
			at,
			...(gapMs === undefined ? {} : { gapMs }),
			model: message.model,
			provider: message.provider,
			...(message.api === undefined ? {} : { api: message.api }),
			...(message.stopReason === undefined ? {} : { stopReason: message.stopReason }),
			usage: {
				input,
				cacheRead,
				cacheWrite,
				...(usage?.cacheWrite1h === undefined ? {} : { cacheWrite1h: usage.cacheWrite1h }),
				output,
				...(usage?.reasoning === undefined ? {} : { reasoning: usage.reasoning }),
				total: usage?.totalTokens ?? 0,
				cost: usage?.cost?.total ?? 0,
			},
			prompt,
			...(prompt === 0 ? {} : { hitRate: cacheRead / prompt }),
			between,
			kind: failed ? "error" : previousValid ? "ok" : "first",
		};

		if (failed) {
			record.cause = "error";
		} else if (!previousValid) {
			record.cause = "first";
		} else {
			const base = previousValid.record;
			const lost = Math.max(0, base.prompt - cacheRead);
			record.deltaPrompt = prompt - base.prompt;
			record.lost = lost;
			const anomalous = lost >= DERIVE_CONSTANTS.lostMinTokens && lost >= DERIVE_CONSTANTS.lostMinRatio * base.prompt;
			if (anomalous) {
				record.kind = "lost";
				// Edits are searched back to the comparison baseline, so an edit before a failed request still counts.
				const sinceBase = entries.slice(previousValid.position + 1, position);
				const sinceBaseMs = at.getTime() - base.at.getTime();
				if (sinceBase.some(isEdited)) record.cause = "edited";
				else if (record.model !== base.model || record.provider !== base.provider) {
					record.cause = "switch";
					const modelChanged = record.model !== base.model;
					const providerChanged = record.provider !== base.provider;
					record.switched = modelChanged && providerChanged ? "both" : modelChanged ? "model" : "provider";
				}
				else if (sinceBaseMs > ttlFor(base)) record.cause = "ttl";
				else record.cause = "prefix";
			}
		}

		records.push(record);
		previousAssistant = { entry, position };
		if (!failed) previousValid = { record, position };
	}

	return records;
}
