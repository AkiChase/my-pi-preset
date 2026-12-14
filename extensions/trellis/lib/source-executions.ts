import { createHash } from "node:crypto";
import { atomicJson, runtimeDirectory } from "./runtime-files.ts";
import { canonicalPath, taskSlug } from "./config.ts";
import { checkedPath } from "./initialization/engine.ts";
import { isTrellisRole, type TrellisRole } from "./task-context.ts";
import { isActive, listRecords, removeRecord, requireRequestId, type StoredRecord } from "./execution-records.ts";

export interface SourceIdentity { sourceRoot: string; repositoryIdentity: string; taskDir: string }
export interface SourceExecution extends SourceIdentity {
	version: 1; mode: "source"; requestId: string; role: TrellisRole; agentId?: string;
	state: "starting" | "running" | "unknown";
	ownerPid: number; ownerToken: string; createdAt: string; error?: string;
}
function sourceRelative(identity: SourceIdentity): string {
	taskSlug(identity.taskDir);
	const root = canonicalPath(identity.sourceRoot);
	if (root !== identity.sourceRoot || canonicalPath(identity.repositoryIdentity) !== identity.repositoryIdentity) throw new Error("Invalid source execution identity");
	runtimeDirectory(root);
	return `.trellis/.runtime/pi-trellis/source-executions/${createHash("sha256").update(identity.taskDir).digest("hex")}`;
}
/** Per-task directory holding one record per running dispatch. */
export function sourceExecutionDir(identity: SourceIdentity): string {
	return checkedPath(identity.sourceRoot, sourceRelative(identity));
}
export function sourceExecutionFile(record: SourceIdentity & { requestId: string }): string {
	return checkedPath(record.sourceRoot, `${sourceRelative(record)}/${requireRequestId(record.requestId)}.json`);
}
export function parseSourceExecution(value: unknown, identity: SourceIdentity): SourceExecution {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid source execution record");
	const r = value as SourceExecution;
	if (r.version !== 1 || r.mode !== "source" || !isTrellisRole(r.role) || !["starting", "running", "unknown"].includes(r.state) || !Number.isSafeInteger(r.ownerPid) || r.ownerPid <= 0) throw new Error("Invalid source execution state/owner");
	for (const key of ["sourceRoot", "repositoryIdentity", "taskDir"] as const) if (r[key] !== identity[key]) throw new Error("Source execution identity mismatch");
	for (const key of ["requestId", "ownerToken", "createdAt"] as const) if (typeof r[key] !== "string" || !r[key] || r[key].length > 256 || /[\0\r\n]/.test(r[key])) throw new Error("Invalid source execution identifier");
	requireRequestId(r.requestId);
	if (r.agentId !== undefined && (typeof r.agentId !== "string" || !r.agentId || r.agentId.length > 1024 || /[\0\r\n]/.test(r.agentId))) throw new Error("Invalid source agent id");
	if (r.error !== undefined && (typeof r.error !== "string" || r.error.length > 4096)) throw new Error("Invalid source execution error");
	return r;
}
/** All records of a task, including stale ones; callers decide with `isActive`. */
export function listSourceExecutions(identity: SourceIdentity): StoredRecord<SourceExecution>[] {
	return listRecords(sourceExecutionDir(identity), (value) => parseSourceExecution(value, identity));
}
export function activeSourceExecutions(identity: SourceIdentity): SourceExecution[] {
	return listSourceExecutions(identity).map(({ record }) => record).filter(isActive);
}
export function writeSourceExecution(record: SourceExecution): void {
	parseSourceExecution(record, record);
	atomicJson(sourceExecutionFile(record), record);
}
export function removeSourceExecution(record: SourceIdentity & { requestId: string }): void {
	removeRecord(sourceExecutionFile(record));
}
/** Delete records that can no longer represent a running child (dead or closed owner). */
export function pruneSourceExecutions(identity: SourceIdentity): void {
	for (const { file, record } of listSourceExecutions(identity)) if (!isActive(record)) removeRecord(file);
}
