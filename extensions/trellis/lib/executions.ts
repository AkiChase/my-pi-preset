import { join } from "node:path";
import { canonicalPath, containsPath } from "./config.ts";
import { atomicJson, runtimeDirectory, type WorktreeBinding } from "./bindings.ts";
import { isActive, listRecords, removeRecord, requireRequestId, type StoredRecord } from "./execution-records.ts";

export interface ExecutionRecord {
	bindingId: string; requestId: string; agentId?: string; role: string;
	state: "starting" | "running" | "unknown";
	ownerPid: number; ownerToken: string; createdAt: string; error?: string;
	materialRevision?: string; sourceFingerprint?: string;
}
/** Per-binding directory holding one record per running dispatch. */
export function executionDir(binding: WorktreeBinding): string {
	const directory = runtimeDirectory(binding.sourceRoot);
	if (!/^[A-Za-z0-9-]+$/.test(binding.bindingId)) throw new Error("Invalid execution binding id");
	const path = join(directory, "executions", binding.bindingId);
	if (!containsPath(directory, canonicalPath(path))) throw new Error("Execution records escape runtime");
	return path;
}
export function executionFile(binding: WorktreeBinding, requestId: string): string {
	const directory = executionDir(binding);
	const file = join(directory, `${requireRequestId(requestId)}.json`);
	if (!containsPath(directory, canonicalPath(file))) throw new Error("Execution record escapes runtime");
	return file;
}
export function parseExecution(value: unknown, binding: WorktreeBinding): ExecutionRecord {
	const record = value as ExecutionRecord;
	if (!record || typeof record !== "object" || Array.isArray(record) || record.bindingId !== binding.bindingId || typeof record.requestId !== "string" || typeof record.role !== "string" || typeof record.ownerToken !== "string" || !["starting", "running", "unknown"].includes(record.state) || !Number.isSafeInteger(record.ownerPid)) throw new Error("Invalid execution record");
	requireRequestId(record.requestId);
	for (const key of ["materialRevision", "sourceFingerprint"] as const) {
		if (record[key] !== undefined && (typeof record[key] !== "string" || !(key === "materialRevision" ? /^[A-Za-z0-9-]{1,80}$/ : /^[a-f0-9]{64}$/).test(record[key]))) throw new Error("Invalid execution material facts");
	}
	return record;
}
/** All records of a binding, including stale ones; callers decide with `isActive`. */
export function listExecutions(binding: WorktreeBinding): StoredRecord<ExecutionRecord>[] {
	return listRecords(executionDir(binding), (value) => parseExecution(value, binding));
}
export function activeExecutions(binding: WorktreeBinding): ExecutionRecord[] {
	return listExecutions(binding).map(({ record }) => record).filter(isActive);
}
export function writeExecution(binding: WorktreeBinding, record: ExecutionRecord): void { parseExecution(record, binding); atomicJson(executionFile(binding, record.requestId), record); }
export function removeExecution(binding: WorktreeBinding, record: { requestId: string }): void { removeRecord(executionFile(binding, record.requestId)); }
/** Delete records that can no longer represent a running child (dead or closed owner). */
export function pruneExecutions(binding: WorktreeBinding): void {
	for (const { file, record } of listExecutions(binding)) if (!isActive(record)) removeRecord(file);
}
