import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalPath, containsPath } from "./config.ts";

/** Checkout-local Trellis runtime. All ancestors and the final record stay local. */
export function runtimeDirectory(root: string): string {
	root = canonicalPath(root);
	const path = join(root, ".trellis", ".runtime", "pi-trellis");
	if (!containsPath(root, canonicalPath(path))) throw new Error("pi-trellis runtime cannot symlink outside the project");
	return path;
}

export function atomicJson(file: string, value: unknown): void {
	const requireRegular = () => {
		try { if (!lstatSync(file).isFile()) throw new Error(`Record must be a local regular file: ${file}`); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	};
	requireRegular();
	const parent = join(file, "..");
	mkdirSync(parent, { recursive: true });
	const temp = join(parent, `.record-${randomUUID()}.tmp`);
	try {
		writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
		requireRegular();
		renameSync(temp, file);
	} finally {
		try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	}
}

/** Serializes checkout-local runtime mutations without selecting another root. */
export function acquireRuntimeLock(root: string): () => void {
	const directory = runtimeDirectory(root);
	mkdirSync(directory, { recursive: true });
	const file = join(directory, "worktrees.lock");
	let fd: number;
	try { fd = openSync(file, "wx", 0o600); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Worktree operation already locked; inspect ${file} before explicitly recovering a stale lock`);
		throw error;
	}
	try { writeFileSync(fd, `${JSON.stringify({ pid: process.pid, token: randomUUID(), createdAt: new Date().toISOString() })}\n`); }
	catch (error) { closeSync(fd); unlinkSync(file); throw error; }
	return () => { closeSync(fd); unlinkSync(file); };
}
