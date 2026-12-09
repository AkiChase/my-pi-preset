import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import type { TrellisRole } from "./task-context.ts";

/** One record file per dispatch, named by its request UUID. */
export const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECORD_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
export const MAX_RECORDS = 64;
const MAX_RECORD_BYTES = 65536;
const ACTIVE = new Set(["starting", "running", "unknown"]);

export function requireRequestId(requestId: string): string {
	if (!REQUEST_ID.test(requestId)) throw new Error("Invalid execution request id");
	return requestId;
}

/**
 * Hosts alive in this process. Agents run in-process and are stopped with
 * their session, so a record whose same-process owner token is no longer
 * registered cannot still have a running child. Kept on globalThis so a
 * reloaded module still sees tokens of hosts that are alive.
 */
const LIVE = Symbol.for("pi-trellis.live-dispatch-hosts");
function liveHosts(): Set<string> {
	const store = globalThis as unknown as Record<symbol, Set<string> | undefined>;
	return (store[LIVE] ??= new Set<string>());
}
export function registerHost(): { token: string; release: () => void } {
	const token = randomUUID();
	liveHosts().add(token);
	return { token, release: () => { liveHosts().delete(token); } };
}

/** A dead owner (or a closed same-process host) cannot still run its child. */
export function ownerAlive(record: { ownerPid: number; ownerToken: string }): boolean {
	if (record.ownerPid === process.pid) return liveHosts().has(record.ownerToken);
	try { process.kill(record.ownerPid, 0); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export interface StoredRecord<T> { file: string; record: T }
export function isActive(record: { state: string; ownerPid: number; ownerToken: string }): boolean {
	return ACTIVE.has(record.state) && ownerAlive(record);
}

/** Read every record in a directory; malformed records fail closed, vanished files are absent. */
export function listRecords<T extends { requestId: string }>(directory: string, parse: (value: unknown) => T): StoredRecord<T>[] {
	let names: string[];
	try { names = readdirSync(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
	const matched = names.filter((name) => RECORD_NAME.test(name));
	if (matched.length > MAX_RECORDS) throw new Error(`Execution record limit reached in ${directory}; inspect stale records`);
	const records: StoredRecord<T>[] = [];
	for (const name of matched) {
		const file = `${directory}/${name}`;
		let raw: string;
		try {
			const info = lstatSync(file);
			if (!info.isFile() || info.size > MAX_RECORD_BYTES) throw new Error(`Execution record must be a bounded regular file: ${file}`);
			raw = readFileSync(file, "utf8");
		} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
		const record = parse(JSON.parse(raw));
		if (`${record.requestId}.json` !== name) throw new Error(`Execution record name mismatch: ${file}`);
		records.push({ file, record });
	}
	return records;
}

export function removeRecord(file: string): void {
	try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/** Research may share a directory with research; implement/check need it exclusively. */
export function admit(role: TrellisRole, active: readonly { role: string }[]): void {
	if (!active.length) return;
	if (role === "trellis-research" && active.every((record) => record.role === "trellis-research")) return;
	throw new Error(`Task has running/unknown ${[...new Set(active.map((record) => record.role))].join(", ")}; ${role} cannot run concurrently`);
}
