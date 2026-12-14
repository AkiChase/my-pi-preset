import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { canonicalPath, containsPath } from "./config.ts";

export interface LegacyRuntimeDiagnostic {
	paths: string[];
	message: string;
}

/** Read-only inventory of obsolete v2 records. Never follows a symlink. */
export function detectLegacyRuntime(root: string): LegacyRuntimeDiagnostic | undefined {
	const canonicalRoot = canonicalPath(root);
	const runtime = join(canonicalRoot, ".trellis/.runtime");
	const trellis = join(runtime, "pi-trellis");
	const paths: string[] = [];
	const visit = (path: string, directory: boolean): void => {
		let info;
		try { info = lstatSync(path); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
		if (info.isSymbolicLink() || !containsPath(canonicalRoot, canonicalPath(path)) || (!directory && !info.isFile())) throw new Error(`Unsafe legacy runtime path: ${path}`);
		if (!directory) { paths.push(relative(canonicalRoot, path)); return; }
		let entries: string[];
		entries = readdirSync(path);
		if (!entries.length) paths.push(relative(canonicalRoot, path));
		for (const entry of entries) {
			const child = join(path, entry);
			const childInfo = lstatSync(child);
			if (childInfo.isSymbolicLink()) throw new Error(`Unsafe legacy runtime path: ${child}`);
			if (childInfo.isDirectory()) visit(child, true);
			else if (childInfo.isFile()) visit(child, false);
			else throw new Error(`Unsafe legacy runtime path: ${child}`);
		}
	};
	for (const path of [join(runtime, "worktree-marker.json"), join(trellis, "binding.json")]) visit(path, false);
	for (const path of [join(trellis, "bindings"), join(trellis, "executions")]) visit(path, true);
	if (!paths.length) return undefined;
	return { paths: paths.sort(), message: `Legacy v2 worktree runtime records are ignored: ${paths.length} record(s) under .trellis/.runtime/. Preview cleanup with python3 .trellis/scripts/worktree.py cleanup-legacy, then rerun with --confirm. Git worktrees and branches are never removed.` };
}

/** Remove only verified legacy v2 records under .trellis/.runtime/. Never touches Git worktrees or branches. */
export function removeLegacyRuntime(root: string, expectedPaths: readonly string[]): void {
	const canonicalRoot = canonicalPath(root);
	const current = detectLegacyRuntime(canonicalRoot);
	const actual = current?.paths ?? [];
	const expected = [...expectedPaths].sort();
	if (actual.length !== expected.length || actual.some((path, index) => path !== expected[index])) {
		throw new Error("Legacy runtime records changed before cleanup; review again");
	}
	if (!actual.length) return;
	const runtime = join(canonicalRoot, ".trellis/.runtime");
	const trellis = join(runtime, "pi-trellis");
	for (const path of [join(runtime, "worktree-marker.json"), join(trellis, "binding.json")]) {
		try {
			const info = lstatSync(path);
			if (info.isSymbolicLink() || !info.isFile()) throw new Error(`Unsafe legacy runtime path: ${path}`);
			rmSync(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	for (const dir of [join(trellis, "bindings"), join(trellis, "executions")]) {
		try {
			const info = lstatSync(dir);
			if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Unsafe legacy runtime path: ${dir}`);
			rmSync(dir, { recursive: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}
