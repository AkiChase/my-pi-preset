import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFileSync, lstatSync } from "node:fs";
import { canonicalPath, containsPath } from "./config.ts";
import { atomicJson, runtimeDirectory, type WorktreeBinding } from "./bindings.ts";

export interface ExecutionRecord {
	bindingId: string; requestId: string; agentId?: string; role: string;
	state: "starting" | "running" | "completed" | "failed" | "stopped" | "unknown";
	ownerPid: number; ownerToken: string; createdAt: string; error?: string;
	materialRevision?: string; sourceFingerprint?: string;
}
export const processToken = randomUUID();
export function executionFile(binding: WorktreeBinding): string {
	const directory = runtimeDirectory(binding.sourceRoot);
	const file = join(directory, `execution-${binding.bindingId}.json`);
	if (!/^[A-Za-z0-9-]+$/.test(binding.bindingId) || !containsPath(directory, canonicalPath(file))) throw new Error("Execution record escapes runtime");
	return file;
}
export function readExecution(binding: WorktreeBinding): ExecutionRecord | undefined {
	const file = executionFile(binding);
	try {
		const stat = lstatSync(file);
		if (!stat.isFile() || stat.size > 65536) throw new Error("Invalid execution record file");
		const record = JSON.parse(readFileSync(file, "utf8")) as ExecutionRecord;
		if (record.bindingId !== binding.bindingId || typeof record.requestId !== "string" || !["starting", "running", "completed", "failed", "stopped", "unknown"].includes(record.state) || !Number.isSafeInteger(record.ownerPid)) throw new Error("Invalid execution record");
		for (const key of ["materialRevision", "sourceFingerprint"] as const) {
			if (record[key] !== undefined && (typeof record[key] !== "string" || !(key === "materialRevision" ? /^[A-Za-z0-9-]{1,80}$/ : /^[a-f0-9]{64}$/).test(record[key]))) throw new Error("Invalid execution material facts");
		}
		return record;
	} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export function writeExecution(binding: WorktreeBinding, record: ExecutionRecord): void { atomicJson(executionFile(binding), record); }
export function activeExecution(binding: WorktreeBinding): boolean {
	const record = readExecution(binding);
	return !!record && ["starting", "running", "unknown"].includes(record.state);
}
