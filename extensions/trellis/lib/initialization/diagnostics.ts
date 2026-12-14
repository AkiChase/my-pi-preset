import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { discoverProject } from "../project-state.ts";
import { containsPath } from "../config.ts";
import { binarySkillFile, checkedPath, digest, packageRoot, validateUsername, packageProvenance, normalizeManifest, validateOperationEnvelope, type PackageProvenance, type InstalledManifest } from "./engine.ts";
import { reviewSkills } from "./skills.ts";
import { RETIRED_MANAGED_FILES, RETIRED_TEMPLATES } from "./resources.ts";
import { PRESERVED_ROOT_BLOCK_STATES, ROOT_BLOCKS, reviewRootBlocks, skipRootBlockForTemplate } from "./root-blocks.ts";

/** Deployment-check scope: the project directory only. No session/task identity. */
export interface DiagnosticScope {
	cwd: string;
	isProjectTrusted?: boolean;
}
export interface DiagnosticItem {
	id: string;
	category: string;
	status: "pass" | "issue" | "blocked" | "skipped" | "cancelled";
	severity: "error" | "warning" | "info";
	summary: string;
	evidence: string[];
	impact: string;
	advice: string;
}
export interface DiagnosticResult {
	schemaVersion: 1;
	scope: DiagnosticScope & { executionRoot?: string };
	items: DiagnosticItem[];
	omitted: number;
	omittedCategories?: string[];
	/** Static orchestration facts only, NOT publication or execution authority. */
	facts: {
		project: "fresh" | "existing" | "unsafe";
		packageValid: boolean;
		manifest?: InstalledManifest;
		runtimeStaticValid: boolean;
		resourcesRestorable: boolean;
		developer?: string;
		operation?: "incomplete" | "complete";
		operationInvalid: boolean;
		locked: boolean;
		managedMarker: boolean;
	};
}
export const DIAGNOSTIC_LIMITS = Object.freeze({ file: 4 * 1024 * 1024, record: 1024 * 1024, text: 8 * 1024 * 1024, inventory: 64 * 1024 * 1024, entries: 512, items: 64, report: 16 * 1024 });
const MANIFEST = ".trellis/.pi-trellis.json", OPERATION = ".trellis/.runtime/init-operation.json", LOCK = ".trellis/.runtime/init.lock";
const TEMPLATE_TARGETS: Record<string, string> = {
	"workflow.md": ".trellis/workflow.md", "config.yaml": ".trellis/config.yaml", "trellis.gitignore": ".trellis/.gitignore",
	"spec/index.md": ".trellis/spec/index.md", "spec/guides/index.md": ".trellis/spec/guides/index.md", "spec/guides/code-reuse-thinking-guide.md": ".trellis/spec/guides/code-reuse-thinking-guide.md", "spec/guides/cross-layer-thinking-guide.md": ".trellis/spec/guides/cross-layer-thinking-guide.md",
};
function object(value: unknown): value is Record<string, any> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function fields(value: unknown, keys: string[], label: string): asserts value is Record<string, any> {
	if (!object(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw Error(`Malformed ${label} schema`);
}
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) && value.length === 64;
function safePath(path: unknown): asserts path is string {
	if (typeof path !== "string" || path.length > 8192 || !path || isAbsolute(path) || /[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(path) || path.split("/").some(p => !p || p === "." || p === "..")) throw Error("Invalid bounded resource path");
}
const clean = (value: string, limit = 500) => value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").slice(0, limit);
// chmod/atime/ctime are not content drift; keep descriptor, type and write-time fences.
const identity = (s: Stats) => [s.dev, s.ino, s.isFile(), s.size, s.mtimeMs].join(":");
class Cancelled extends Error {}
/** S1 has byte budgets/cooperative checkpoints, NOT a hard wall-clock deadline. S2 owns the terminable worker. */
export class DiagnosticReader {
	textBytes = 0;
	inventoryBytes = 0;
	signal?: AbortSignal;
	constructor(signal?: AbortSignal) { this.signal = signal; }
 path(root: string, path: string) { this.root(root); safePath(path); return checkedPath(root, path); }
	checkpoint() { if (this.signal?.aborted) throw new Cancelled("Check cancelled"); }
	root(root: string) {
		this.checkpoint();
		if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw Error("Diagnostic root changed or is unsafe");
	}
	stat(root: string, path: string) {
		this.root(root); const file = checkedPath(root, path);
		try { return lstatSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
	}
	file(root: string, path: string, limit = DIAGNOSTIC_LIMITS.file, inventory = false, binary = false): { data: Buffer; text?: string; sha256: string; bytes: number } | undefined {
		this.checkpoint(); safePath(path); const file = checkedPath(root, path), before = this.stat(root, path);
		if (!before) return undefined;
		if (!before.isFile() || before.size > limit) throw Error(`Expected regular file no larger than ${limit} bytes`);
		const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
		try {
			// Recheck routes before consuming the opened descriptor, not only afterwards.
			// This detects persistent ancestor replacement; it is not an openat/OS sandbox.
			this.root(root); checkedPath(root, path);
			const opened = fstatSync(fd);
			if (!opened.isFile() || identity(opened) !== identity(before)) throw Error("File changed during open");
			const chunks: Buffer[] = [], hasher = createHash("sha256"), buffer = Buffer.alloc(64 * 1024); let length = 0;
			for (;;) {
				this.checkpoint();
				const remaining = (inventory ? DIAGNOSTIC_LIMITS.inventory - this.inventoryBytes : DIAGNOSTIC_LIMITS.text - this.textBytes);
				if (remaining < 0) throw Error("Diagnostic read byte budget exceeded");
				// At most one sentinel byte beyond the shared cap, not one chunk per file.
				const count = readSync(fd, buffer, 0, Math.min(buffer.length, limit + 1 - length, remaining + 1), null);
				if (!count) break;
				length += count;
				if (inventory) this.inventoryBytes += count; else this.textBytes += count;
				if (length > limit || (inventory ? this.inventoryBytes > DIAGNOSTIC_LIMITS.inventory : this.textBytes > DIAGNOSTIC_LIMITS.text)) throw Error("Diagnostic read byte budget exceeded");
				const part = buffer.subarray(0, count);
				// Even fixed Python/role resources are text; NUL and malformed UTF-8 never pass.
				chunks.push(Buffer.from(part)); hasher.update(part);
			}
			if (length !== before.size || identity(fstatSync(fd)) !== identity(before) || identity(this.stat(root, path)!) !== identity(before) || checkedPath(root, path) !== file) throw Error("File changed during bounded read");
			const bytes = Buffer.concat(chunks, length);
			// Only skill assets are byte/hash-checked without text validation.
			if (!binary && (!isUtf8(bytes) || bytes.includes(0))) throw Error("Invalid UTF-8 or NUL bytes");
			return { data: bytes, ...(inventory || binary ? {} : { text: bytes.toString("utf8") }), sha256: hasher.digest("hex"), bytes: length };
		} finally { closeSync(fd); }
	}
	json(root: string, path: string, limit = DIAGNOSTIC_LIMITS.file): unknown {
		const file = this.file(root, path, limit); if (!file) return undefined;
		// Never echo JSON parser excerpts (settings can contain secrets).
		try { return JSON.parse(file.text!); } catch { throw Error(file.bytes ? "Invalid JSON" : "File is empty; expected JSON"); }
	}
}
export function diagnosticExecutionRoot(cwd: string): string {
	const found = discoverProject(cwd);
	return realpathSync(found.root ?? found.gitRoot ?? resolve(cwd));
}
/** Static diagnostic projection only: never use these facts as execution/publication authority.
 * S2 must use the shared strict provenance reader seam before any runtime execution. */
type PackageSnapshot = PackageProvenance;
/** Static provenance snapshot only. No unbounded engine validators, dynamic imports or project code. */
function packageSnapshot(reader: DiagnosticReader): PackageSnapshot { return packageProvenance(reader); }
function manifestEnvelope(value: unknown): InstalledManifest {
 const manifest = normalizeManifest(value);
 for (const [path, row] of Object.entries({ ...manifest.files, ...manifest.skills })) { safePath(path); safePath(row.source); }
 for (const [path, row] of Object.entries(manifest.templates)) { safePath(path); if (row.origin === "package-default") safePath(row.source); }
 return manifest;
}
function manifestSnapshot(value: unknown, pkg: PackageSnapshot): InstalledManifest {
 const manifest = manifestEnvelope(value), older = manifest.runtimeReleaseId !== pkg.release;
 for (const [path, row] of Object.entries(manifest.skills ?? {})) if (!Object.hasOwn(pkg.skills, path) || row.source !== pkg.skills[path].source) throw Error(`Unknown or invalid skill provenance: ${path}`);
 const unknownFile = Object.keys(manifest.files).some(path => !Object.hasOwn(pkg.files, path) && !(older && Object.hasOwn(RETIRED_MANAGED_FILES, path)));
 const missingCurrentFile = !older && Object.keys(pkg.files).some(path => !Object.hasOwn(manifest.files, path));
 const missingTemplate = Object.keys(pkg.templates).some(path => !Object.hasOwn(manifest.templates, path));
 const unknownTemplate = Object.keys(manifest.templates).some(path => !Object.hasOwn(pkg.templates, path) && !(older && Object.hasOwn(RETIRED_TEMPLATES, path)));
 if (unknownFile || missingCurrentFile || missingTemplate || unknownTemplate) throw Error("Incomplete or unknown managed resource entries");
 for (const [path, expected] of Object.entries(pkg.files)) {
  if (older && !Object.hasOwn(manifest.files, path)) continue;
  const row = manifest.files[path];
  if (!row || row.source !== expected.source || row.kind !== expected.kind || (!older && expected.kind === "runtime" && row.sha256 !== expected.sha256)) throw Error(`Malformed project resource provenance: ${path}`);
 }
 for (const [path, row] of Object.entries(manifest.files)) {
  if (Object.hasOwn(pkg.files, path)) continue;
  const retired = RETIRED_MANAGED_FILES[path];
  if (!retired || row.source !== retired.source || row.kind !== retired.kind) throw Error(`Malformed project resource provenance: ${path}`);
 }
 for (const [path, expected] of Object.entries(pkg.templates)) {
  const row = manifest.templates[path];
  if (!row || row.origin === "package-default" && row.source !== expected.source) throw Error(`Malformed package template provenance: ${path}`);
 }
 for (const [path, row] of Object.entries(manifest.templates)) {
  if (Object.hasOwn(pkg.templates, path)) continue;
  const retired = RETIRED_TEMPLATES[path];
  if (!retired || row.origin === "package-default" && row.source !== retired.source) throw Error(`Malformed package template provenance: ${path}`);
 }
 return manifest;
}
function operationSnapshot(value: unknown, root: string): "incomplete" | "complete" {
 // Bounded structural/history validation only; no historical output reconstruction or route I/O.
 validateOperationEnvelope(value, root, safePath);
 return value.status;
}
export function collectDiagnostics(scope: DiagnosticScope, options: { signal?: AbortSignal; reader?: DiagnosticReader } = {}): DiagnosticResult {
	const reader = options.reader ?? new DiagnosticReader(options.signal), result: DiagnosticResult = { schemaVersion: 1, scope: { ...scope }, items: [], omitted: 0, facts: { project: "unsafe", packageValid: false, runtimeStaticValid: false, resourcesRestorable: false, operationInvalid: false, locked: false, managedMarker: false } };
	const add = (id: string, category: string, status: DiagnosticItem["status"], summary: string, evidence: string[] = [], impact = "", advice = "", severity: DiagnosticItem["severity"] = status === "issue" ? "error" : "info") => {
		if (result.items.length === DIAGNOSTIC_LIMITS.items) {
			result.omitted++;
			const categories = result.omittedCategories ??= [];
			const label = clean(category, 32);
			if (categories.length < 16 && !categories.includes(label)) categories.push(label);
			return;
		}
		result.items.push({ id, category: clean(category, 32), status, severity, summary: clean(summary), evidence: evidence.slice(0, 12).map(v => clean(v)), impact: clean(impact), advice: clean(advice) });
	};
	const attempt = (id: string, category: string, location: string, action: () => void, impact: string, advice: string) => {
		try { reader.checkpoint(); action(); } catch (error) { add(id, category, error instanceof Cancelled ? "cancelled" : "issue", error instanceof Error ? error.message : "Read failed", [location], impact, advice); }
	};
	let root: string | undefined, pkg: PackageSnapshot | undefined;
	attempt("project", "project", scope.cwd, () => {
		root = diagnosticExecutionRoot(scope.cwd); result.scope.executionRoot = root;
		if (!lstatSync(root).isDirectory()) throw Error("Project root is not a directory");
		const marker = reader.stat(root, ".trellis");
		if (marker && !marker.isDirectory()) throw Error("Trellis marker must be a local directory");
		result.facts.project = marker ? "existing" : "fresh";
		add("project", "project", "pass", marker ? "Project discovered" : "Not initialized", [root], marker ? "" : "No project runtime is authorized.", marker ? "" : "Use /trellis-init and explicitly confirm Initialize project.");
	}, "Project discovery is unsafe; local project checks are blocked.", "Inspect this marker/path; Check does not skip to an ancestor.");
	attempt("package", "package", packageRoot, () => { pkg = packageSnapshot(reader); result.facts.packageValid = true; add("package", "package", "pass", "Package provenance verified (static)"); }, "Package damage is separate from project damage; execution remains unverified.", "Review the installed package/source provenance; do not repair project files to bypass it.");
	if (root && result.facts.project !== "unsafe") {
		attempt("operation", "initialization", OPERATION, () => {
			const value = reader.json(root!, OPERATION); if (value === undefined) { add("operation", "initialization", "pass", "No interrupted initialization record"); return; }
			try { result.facts.operation = operationSnapshot(value, root!); } catch (error) { result.facts.operationInvalid = true; throw error; }
			add("operation", "initialization", result.facts.operation === "incomplete" ? "issue" : "pass", result.facts.operation === "incomplete" ? "Initialization is incomplete" : "Completed initialization audit envelope is valid", [OPERATION], result.facts.operation === "incomplete" ? "Runtime execution is blocked; partial files are preserved." : "Historical outputs/tasks were not revalidated.", "Recovery output safety/retryability was not checked; no recovery was executed.");
		}, "Runtime execution is blocked; recovery content was not executed.", "Review the operation record before explicitly selecting a supported retry.");
		// Any unsafe/unreadable operation must block even if its JSON never parsed.
		if (result.items.some(i => i.id === "operation" && i.status !== "pass")) result.facts.operationInvalid = result.facts.operation !== "incomplete";
		attempt("lock", "initialization", LOCK, () => {
			result.facts.locked = !!reader.stat(root!, LOCK);
			const file = reader.file(root!, LOCK, DIAGNOSTIC_LIMITS.record); if (!file) { add("lock", "initialization", "pass", "No initialization lock"); return; }
			result.facts.locked = true;
			if (file.bytes) {
				let value: unknown; try { value = JSON.parse(file.text!); } catch { throw Error("Invalid lock JSON; owner is unknown"); }
				fields(value, ["schemaVersion", "pid", "planHash"], "initialization lock"); if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.pid) || value.pid <= 0 || !hash(value.planHash)) throw Error("Invalid PID lock envelope");
			}
			add("lock", "initialization", "issue", file.bytes ? "Initialization PID lock exists" : "Resource lock exists (legal empty lock)", [LOCK], "Concurrent state is uncertain; no stale-owner inference or lock removal.", "Inspect the owner before explicit resource changes.", "warning");
		}, "Lock ownership is unknown; no lock was removed.", "Inspect the existing lock; an invalid lock does not authorize recovery.");
		attempt("legacy-worktree-runtime", "project", ".trellis/.runtime legacy records", () => {
			const paths = [".trellis/.runtime/worktree-marker.json", ".trellis/.runtime/pi-trellis/binding.json", ".trellis/.runtime/pi-trellis/bindings", ".trellis/.runtime/pi-trellis/executions"].filter(path => reader.stat(root!, path));
			if (paths.length) add("legacy-worktree-runtime", "project", "issue", "Legacy v2 worktree runtime records are ignored", paths, "These records no longer select a source checkout or block runtime execution.", "Preview with python3 .trellis/scripts/worktree.py cleanup-legacy; use --confirm to delete only legacy runtime records.", "warning");
			else add("legacy-worktree-runtime", "project", "pass", "No legacy worktree runtime records");
		}, "Legacy runtime records could not be inspected safely.", "Inspect .trellis/.runtime; no records were changed.");
		let raw: InstalledManifest | undefined;
		const configurationFiles = new Map<string, { file?: ReturnType<typeof reader.file>; error?: unknown }>();
		attempt("manifest", "resources", MANIFEST, () => {
			const value = reader.json(root!, MANIFEST);
			raw = value === undefined ? undefined : manifestEnvelope(value);
			if (raw === undefined) { add("manifest", "resources", result.facts.project === "fresh" ? "skipped" : "issue", result.facts.project === "fresh" ? "No manifest: project is not initialized" : "No managed project manifest", [MANIFEST], "No project code is authorized.", "Use /trellis-init; review and explicitly confirm Initialize project or Adopt project."); return; }
						if (!pkg) { add("manifest", "resources", "blocked", "Manifest provenance blocked by package validation", [MANIFEST], "Only its envelope was checked; no execution authorization.", "Review the package error first."); return; }
			result.facts.manifest = manifestSnapshot(raw, pkg);
			add("manifest", "resources", raw.runtimeReleaseId === pkg.release ? "pass" : "issue", raw.runtimeReleaseId === pkg.release ? "Nonempty manifest provenance verified" : "Unsupported project runtime release", [MANIFEST], raw.runtimeReleaseId === pkg.release ? "" : "Old project code remains unauthorized.", raw.runtimeReleaseId === pkg.release ? "" : "Review an explicit resource update; Check does not upgrade.");
		}, "Manifest is not execution authority; fixed inventory checks continue independently.", "Review the manifest and explicitly reconcile/update through the supported menu.");
		for (const configRoot of [root!]) {
			for (const path of [".trellis/config.yaml", ".pi/pi-trellis.json", ".pi/settings.json"]) attempt(`config:${configRoot}:${path}`, "configuration", join(configRoot, path), () => {
				try {
					const file = reader.file(configRoot, path); configurationFiles.set(path, { file }); if (!file) { add(`config:${configRoot}:${path}`, "configuration", "pass", `Optional configuration absent: ${path}`); return; }
					if (path.endsWith(".json")) { let value: unknown; try { value = JSON.parse(file.text!); } catch { throw Error("Invalid configuration JSON"); } if (!object(value)) throw Error("Configuration JSON must be an object"); }
					add(`config:${configRoot}:${path}`, "configuration", "pass", `${path.endsWith(".json") ? "JSON parsed" : "YAML text safely read (not parsed)"}: ${path}`, [], "Effective values/consumer fallback were not probed.");
				} catch (error) { configurationFiles.set(path, { error }); throw error; }
			}, "This present configuration could not be safely consumed; effective settings are unverified.", "Inspect the indicated file without publishing or creating configuration locks.");
		}
		attempt("developer", "identity", join(root!, ".trellis/.developer"), () => {
			const file = reader.file(root!, ".trellis/.developer", DIAGNOSTIC_LIMITS.record);
			if (!file) { add("developer", "identity", "skipped", "Local developer identity not set", [], "Environment/main-checkout effective identity was not probed."); return; }
			const names = file.text!.split(/\r?\n/).filter(line => line.startsWith("name=")); if (names.length !== 1) throw Error("Developer identity is malformed");
			const name = validateUsername(names[0].slice(5)); result.facts.developer = name;
			add("developer", "identity", "pass", `Developer: ${name}`, [join(root!, ".trellis/.developer")], "Local identity only; runtime fallback was not probed.");
			if (reader.stat(root!, ".trellis/workspace")) add("legacy-workspace", "identity", "pass", "Session journals have been removed; .trellis/workspace/ is no longer used", [".trellis/workspace"], "The directory was preserved; no files were read or changed.", "Remove it yourself only if no longer needed.", "info");
		}, "Local developer identity could not be read.", "Review .developer; Check does not guess a replacement identity.");
		// Fixed, metadata-only routes: do not infer paths from an untrusted manifest.
		let templateRoutesValid = true;
		if (result.facts.project === "existing") attempt("template-routes", "resources", ".trellis template routes", () => {
			const errors: string[] = [];
			for (const path of Object.values(TEMPLATE_TARGETS)) {
				try { reader.stat(root!, path); } catch (error) { templateRoutesValid = false; if (error instanceof Cancelled) throw error; errors.push(`${path}: ${error instanceof Error ? error.message : "Unsafe route"}`); }
			}
			if (errors.length) add("template-routes", "resources", "issue", "Editable template route is unsafe", errors, "Static runtime path safety is incomplete; no execution authorization.", "Inspect the local route; custom document bytes are not hash failures.");
			else add("template-routes", "resources", "pass", "Fixed editable template routes checked (metadata only)");
		}, "Template route checks are incomplete.", "Inspect local editable routes without replacing user bytes.");
		// Fixed package inventory, never paths from an untrusted project manifest. Fresh projects do not produce a missing-file avalanche.
		if (!pkg && result.facts.project === "existing") add("inventory:runtime", "resources", "blocked", "Fixed resource inventory unavailable: package validation failed", [], "Runtime/role byte comparison was not performed.", "Review the package cause; independent required documents are still checked.");
		if (pkg && result.facts.project === "existing") {
			let runtimeValid = true, restorable = !!result.facts.manifest;
			for (const kind of ["runtime", "agent"] as const) {
				const problems: string[] = []; let total = 0, inventoryCancelled = false;
				for (const [path, expected] of Object.entries(pkg.files).filter(([, r]) => r.kind === kind)) {
					try {
						const actual = reader.file(root, path, DIAGNOSTIC_LIMITS.file, true), installed = result.facts.manifest?.files[path];
						if (!actual) { total++; if (problems.length < 12) problems.push(`Missing: ${path}`); if (kind === "runtime") runtimeValid = false; continue; }
						if (actual.sha256 !== expected.sha256) {
							total++; if (problems.length < 12) problems.push(`Hash mismatch: ${path}`);
							if (kind === "runtime") runtimeValid = false;
							if (!installed || actual.sha256 !== installed.sha256) restorable = false;
						}
					} catch (error) { if (error instanceof Cancelled) { inventoryCancelled = true; runtimeValid = false; restorable = false; break; } total++; restorable = false; if (kind === "runtime") runtimeValid = false; if (problems.length < 12) problems.push(`${path}: ${error instanceof Error ? error.message : "read failed"}`); }
				}
				add(`inventory:${kind}`, "resources", inventoryCancelled ? "cancelled" : total ? "issue" : "pass", inventoryCancelled ? "Inventory cancelled; checks not completed" : total ? `${total} fixed ${kind} resource problem(s)${total > problems.length ? `; ${total - problems.length} path details omitted` : ""}` : `Fixed ${kind} inventory verified (static)`, problems, kind === "runtime" && total ? "Runtime bytes do not authorize execution." : total ? "Missing/modified roles affect dispatch or explicit update conflicts; customization alone does not prove runtime failure." : "", total ? "Review these fixed paths; explicitly update/restore resources. Custom bytes are never overwritten by Check." : "", kind === "agent" ? "warning" : total ? "error" : "info");
			}
			result.facts.resourcesRestorable = restorable;
			// Project skills: same classification as Update resources; never part of runtime validity.
			if (result.facts.manifest) attempt("inventory:skill", "resources", ".pi/skills", () => {
				const review = reviewSkills(root!, result.facts.manifest!.skills ?? {}, pkg!.skills, path => {
					try { const file = reader.file(root!, path, DIAGNOSTIC_LIMITS.file, true, binarySkillFile(path)); return file ? { sha256: file.sha256 } : null; }
					catch (error) { if (error instanceof Cancelled) throw error; return { sha256: "unreadable" }; }
				});
				const problems = review.rows.filter(row => row.state !== "Current"), conflicts = review.conflicts.length;
				if (!problems.length) { add("inventory:skill", "resources", "pass", "Project skills match the package (static)"); return; }
				add("inventory:skill", "resources", "issue", `${problems.length} project skill item(s) need attention${conflicts ? `; ${conflicts} preserved conflict(s)` : ""}${problems.length > 12 ? `; ${problems.length - 12} path details omitted` : ""}`, problems.slice(0, 12).map(row => `${row.state}: ${row.path}`), "Skills load through Pi project discovery; runtime execution is unaffected.", conflicts ? "Resolve modified/unmanaged skill files (rename, move or restore), then choose /trellis-init → Update resources." : "Choose /trellis-init → Update resources, then /reload or start a new session.", "warning");
			}, "Project skill state is unverified; runtime execution is unaffected.", "Inspect .pi/skills; Check never changes skill files.");
			// Trellis blocks in AGENTS.md/.gitignore and preserved config: same comparison as Update resources.
			attempt("inventory:root-block", "resources", ROOT_BLOCKS.map(block => block.path).join("; "), () => {
				const blockFiles = new Map<string, ReturnType<typeof reader.file>>();
				const readBlock = (path: string) => {
					if (path === ".trellis/config.yaml" && configurationFiles.has(path)) {
						const saved = configurationFiles.get(path)!;
						if (saved.error) { if (saved.error instanceof Cancelled) throw saved.error; throw Error("Configuration read failed"); }
						return saved.file;
					}
					if (!blockFiles.has(path)) blockFiles.set(path, reader.file(root!, path, DIAGNOSTIC_LIMITS.file));
					return blockFiles.get(path);
				};
				const skip = new Set(ROOT_BLOCKS.map(block => block.path).filter(path => {
					try { return skipRootBlockForTemplate(path, result.facts.manifest!.templates[path], readBlock(path)); }
					catch (error) { if (error instanceof Cancelled) throw error; return false; }
				}));
				const review = reviewRootBlocks(readBlock, reader, skip);
				// Read failures become preserved rows; a cancellation swallowed there is surfaced here.
				reader.checkpoint();
				const stale = review.filter(row => row.state !== "Current block"), malformed = stale.filter(row => PRESERVED_ROOT_BLOCK_STATES.includes(row.state));
				if (!stale.length) { add("inventory:root-block", "resources", "pass", "Trellis blocks in root files match the package"); return; }
				add("inventory:root-block", "resources", "issue", `${stale.length} Trellis root block(s) need attention${malformed.length ? `; ${malformed.length} malformed` : ""}`, stale.map(row => `${row.state}: ${row.path}${row.reason ? ` (${row.reason})` : ""}`), "Agents read the AGENTS.md block every session; an outdated block can carry outdated rules.", malformed.length ? "Fix the repeated or incomplete Trellis markers (or the unreadable file) by hand, then choose /trellis-init → Update resources." : "Choose /trellis-init → Update resources (the previous file is backed up).", malformed.length ? "error" : "warning");
			}, "Trellis root block state is unverified.", "Inspect AGENTS.md, .gitignore and .trellis/config.yaml; Check never changes them.");
			result.facts.runtimeStaticValid = runtimeValid && templateRoutesValid && result.facts.manifest?.runtimeReleaseId === pkg.release && !result.facts.operationInvalid && result.facts.operation !== "incomplete" && !result.facts.locked;
		}
		// Required editable entries have no package-integrity dependency.
		if (result.facts.project === "existing") {
			attempt("documents", "resources", ".trellis/workflow.md; .trellis/spec/index.md; .trellis/spec/guides/index.md", () => {
				const missing: string[] = [], unreadable: string[] = [];
				for (const path of [".trellis/workflow.md", ".trellis/spec/index.md", ".trellis/spec/guides/index.md"]) {
					try { const file = reader.file(root!, path); if (!file?.bytes) missing.push(path); }
					catch (error) { if (error instanceof Cancelled) throw error; unreadable.push(`${path}: ${error instanceof Error ? error.message : "read failed"}`); }
				}
				if (missing.length || unreadable.length) add("documents", "resources", "issue", "Required workflow/spec entry missing, empty or unreadable", [...missing, ...unreadable], "Workflow/guideline discovery is incomplete.", "Review/restore required entries explicitly; user document custom bytes are not hash failures.");
				else add("documents", "resources", "pass", "Required workflow/spec entries safely read", [], "Customized user documents are preserved; Phase Index was not probed.");
			}, "Workflow/spec entry could not be safely read.", "Inspect the indicated local entries; custom document hashes are not enforced.");
		}
	}
	const cancelled = options.signal?.aborted;
	add("runtime-probe", "runtime", cancelled ? "cancelled" : "blocked", "Python runtime probe not performed (static collector)", [], "Static provenance is not proof of a working runtime.", "Use the bounded runtime probe.");
	add("effective-config", "configuration", cancelled ? "cancelled" : "skipped", "Effective configuration/identity consumer parsing not probed (static collector)");
	add("host-resources", "host", "skipped", "Host loaded resources/custom agent-dir state is not publicly verified", [], "Project trust was supplied only when visible; no settings manager/resource resolver was created.");
	return result;
}

/** Persist only bounded, sanitized presentation data, never collector facts or controllers. */
export interface DiagnosticReportLine {
	text: string;
	tone: "text" | "accent" | "error" | "warning" | "success" | "muted";
}
export interface DiagnosticReport {
	version: 1;
	compact: DiagnosticReportLine[];
	expanded: DiagnosticReportLine[];
}
export function buildDiagnosticReport(result: DiagnosticResult): DiagnosticReport {
	const groups = [
		{ label: "Error", plural: "Errors", icon: "✗", tone: "error", items: result.items.filter(i => i.status === "issue" && i.severity !== "warning") },
		{ label: "Warning", plural: "Warnings", icon: "⚠", tone: "warning", items: result.items.filter(i => i.status === "issue" && i.severity === "warning") },
		{ label: "Blocked", plural: "Blocked", icon: "⊘", tone: "warning", items: result.items.filter(i => i.status === "blocked") },
		{ label: "Skipped", plural: "Skipped", icon: "—", tone: "muted", items: result.items.filter(i => i.status === "skipped") },
		{ label: "Cancelled", plural: "Cancelled", icon: "—", tone: "muted", items: result.items.filter(i => i.status === "cancelled") },
		{ label: "Passed", plural: "Passed", icon: "✓", tone: "success", items: result.items.filter(i => i.status === "pass") },
	] as const;
	const [errors, warnings, blocked, skipped, cancelled, passed] = groups;
	const partial = blocked.items.length + skipped.items.length > 0;
	const outcome = errors.items.length ? "Needs attention" : warnings.items.length ? "Warnings found" : "No errors found";
	const title = `Check project · ${outcome}${cancelled.items.length ? " · Cancelled" : partial ? " · Verification incomplete" : ""}${result.omitted ? " · Results incomplete" : ""}`;
	const tone = errors.items.length ? "error" : warnings.items.length || blocked.items.length ? "warning" : partial || cancelled.items.length || result.omitted ? "accent" : "success";
	const header: DiagnosticReportLine[] = [
		{ text: title, tone },
		{ text: `${errors.icon} Errors ${errors.items.length}   ${warnings.icon} Warnings ${warnings.items.length}   ${passed.icon} Passed ${passed.items.length}`, tone: "text" },
		{ text: `⊘ Blocked ${blocked.items.length}   — Skipped ${skipped.items.length}   — Cancelled ${cancelled.items.length}`, tone: "muted" },
		{ text: `Project: ${clean(result.scope.executionRoot ?? result.scope.cwd, 1000)}`, tone: "muted" },
		{ text: "Scope: Trellis deployment in this project", tone: "muted" },
	];
	const make = (expanded: boolean): DiagnosticReportLine[] => {
		const lines = [...header];
		let omitted = result.omitted, hidden = 0;
		const categories = new Set((result.omittedCategories ?? []).slice(0, 16).map(c => clean(c, 32)));
		let bytes = Buffer.byteLength(lines.map(l => l.text).join("\n"));
		const append = (block: DiagnosticReportLine[]) => {
			const size = Buffer.byteLength(block.map(l => l.text).join("\n")) + 1;
			if (bytes + size > DIAGNOSTIC_LIMITS.report - 2048) return false;
			lines.push(...block); bytes += size; return true;
		};
		for (const group of groups) {
			if (!group.items.length) continue;
			if (!expanded && group.label === "Passed") {
				append([{ text: `\n✓ Passed: ${clean([...new Set(group.items.map(i => clean(i.category, 32)))].join(", "), 256)}`, tone: "success" }]);
				continue;
			}
			append([{ text: `\n${group.plural}`, tone: group.tone }]);
			for (const [index, item] of group.items.entries()) {
				if (!expanded && index >= (group.label === "Error" || group.label === "Warning" ? 3 : 2)) { hidden++; continue; }
				const block: DiagnosticReportLine[] = [{ text: `${group.icon} [${group.label}] ${clean(item.summary, expanded ? 500 : 180)}`, tone: group.tone }];
				if (expanded && group.label !== "Passed") {
					block.push(...item.evidence.slice(0, 12).map(v => ({ text: `  Location/evidence: ${clean(v)}`, tone: "muted" as const })));
				}
				if (expanded && item.impact) block.push({ text: `  Impact: ${clean(item.impact)}`, tone: "muted" });
				if (item.advice && (expanded || group.label === "Error" || group.label === "Warning" || group.label === "Blocked")) block.push({ text: `  Next: ${clean(item.advice, expanded ? 500 : 180)}`, tone: "text" });
				if (!append(block)) { omitted++; categories.add(clean(item.category, 32)); }
			}
		}
		if (!expanded) lines.push({ text: `\nExpand for evidence and check details${hidden ? ` (${hidden} more items hidden)` : ""}.`, tone: "muted" });
		if (omitted) {
			lines[0] = { ...lines[0], text: lines[0].text.includes("Results incomplete") ? lines[0].text : `${lines[0].text} · Results incomplete`, tone: errors.items.length ? "error" : "warning" };
			lines.push({ text: `\n${omitted} diagnostic item(s) omitted by the report budget; additional checks/details are not displayed. Omitted categories: ${clean([...categories].join(", "), 200) || "not recorded"}.`, tone: "warning" });
		}
		lines.push({ text: "\nRead-only: no files were changed.", tone: "muted" });
		return lines;
	};
	const expanded = make(true), compact = make(false);
	// Detail-budget omissions must remain visible before the user expands the message.
	if (expanded[0].text.includes("Results incomplete") && !compact[0].text.includes("Results incomplete")) {
		compact[0] = { ...expanded[0] };
		compact.splice(compact.length - 1, 0, { text: "Some diagnostic details were omitted by the report budget; expand for the omission summary.", tone: "warning" });
	}
	return { version: 1, compact, expanded };
}

/** Bounded English fallback, without persisted ANSI colors. */
export function formatDiagnostics(result: DiagnosticResult): string {
	return buildDiagnosticReport(result).expanded.map(line => line.text).join("\n");
}
