import { parseControls, rejectInapplicable } from "../../shared/tool-arguments.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { acquireBindingLock, sameIdentity, type WorktreeBinding } from "./bindings.ts";
import { activeExecutions, executionDir, pruneExecutions, removeExecution, writeExecution, type ExecutionRecord } from "./executions.ts";
import { concurrencyNotice, registerHost } from "./execution-records.ts";
import { queryWorktree, requireMaterials, type MaterialRole } from "./worktree-query.ts";
import { canonicalPath, validateText } from "./config.ts";
import { assembleDispatchPrompt, isTrellisRole, readTaskRecord, requireDispatchStatus, type TrellisRole } from "./task-context.ts";
import { activeSourceExecutions, pruneSourceExecutions, removeSourceExecution, sourceExecutionDir, writeSourceExecution, type SourceExecution } from "./source-executions.ts";

import { adapterConfigured } from "./adapter-resources.ts";
import { verifyRuntime } from "./initialization/engine.ts";

export type DispatchParams =
	| { action: "dispatch"; agent: TrellisRole; prompt: string; task?: string; model?: string }
	| { action: "stop"; task?: string };

/** Validate direct callers as well as host-normalized arguments before any query or RPC. */
export function validateDispatchParams(input: unknown): DispatchParams {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("trellis_dispatch input must be an object with action, agent, task, prompt and model fields only");
	const parsed = parseControls(input, ["action", "agent", "task", "prompt", "model"], { agent: { kind: "nullable" }, task: { kind: "defaultable" }, prompt: { kind: "nullable" }, model: { kind: "defaultable" } });
	const args = parsed.values;
	const action = args.action;
	if (action !== "dispatch" && action !== "stop") throw new Error("`action` must be \"dispatch\" or \"stop\"");
	if (action === "stop") rejectInapplicable(parsed, ["agent", "prompt", "model"], "to stop (stop uses action and task only)");
	const task = args.task;
	if (task !== undefined) validateText(task, "task");
	const optionalTask = task === undefined ? {} : { task: task as string };
	if (action === "stop") return { action, ...optionalTask };
	if (!isTrellisRole(args.agent)) throw new Error("`agent` must be trellis-implement, trellis-check or trellis-research for dispatch");
	// Prompt is prose, not a CLI identifier: preserve newlines/tabs and spacing.
	if (typeof args.prompt !== "string" || !args.prompt.trim() || args.prompt.includes("\0")) throw new Error("`prompt` must be non-empty text without NUL for dispatch");
	const model = args.model;
	if (model !== undefined && (typeof model !== "string" || !model.trim() || model.includes("\0"))) throw new Error("`model` must be non-empty text without NUL for dispatch; use \"default\" for configuration/defaults");
	return { action, agent: args.agent, prompt: args.prompt, ...optionalTask, ...(model === undefined ? {} : { model }) };
}

interface RpcReply { success: boolean; data?: { agent_id?: string; version?: number }; error?: string }
export function rpc(pi: ExtensionAPI, method: string, payload: Record<string, unknown>, timeout = 15000): Promise<RpcReply> {
	return new Promise((done, reject) => {
		const requestId = typeof payload.requestId === "string" ? payload.requestId : randomUUID();
		const timer = setTimeout(() => { off(); reject(new Error(`Subagent ${method} reply timed out; execution may already exist`)); }, timeout);
		const off = pi.events.on(`subagents:rpc:${method}:reply:${requestId}`, (reply) => { clearTimeout(timer); off(); done(reply as RpcReply); });
		try { pi.events.emit(`subagents:rpc:${method}`, { ...payload, requestId }); } catch (error) { clearTimeout(timer); off(); reject(error); }
	});
}

type OwnedRecord =
	| { kind: "source"; record: SourceExecution }
	| { kind: "managed"; binding: WorktreeBinding; record: ExecutionRecord };

export function registerDispatchTool(pi: ExtensionAPI, activeTask: (ctx: ExtensionContext) => Promise<string | undefined>): void {
	let shuttingDown = false;
	// Agents run in this process and stop with this session; the host token lets
	// any reader treat records of a closed host as stale.
	const host = registerHost();
	// Records created by this host, keyed by request id.
	const ownedRecords = new Map<string, OwnedRecord>();
	const early = new Map<string, { state: "completed" | "failed"; error?: string }>();
	const removeOwned = (owned: OwnedRecord) => {
		if (owned.kind === "source") removeSourceExecution(owned.record); else removeExecution(owned.binding, owned.record);
		ownedRecords.delete(owned.record.requestId);
	};
	const off = ["subagents:completed", "subagents:failed"].map((event) => pi.events.on(event, (data: any) => {
		if (typeof data?.id !== "string") return;
		const owned = [...ownedRecords.values()].find(({ record }) => record.agentId === data.id);
		if (owned) {
			// A failed removal keeps the record until shutdown; the host token still bounds it.
			try { removeOwned(owned); } catch { /* retried at shutdown */ }
			return;
		}
		if (early.size >= 128) early.delete(early.keys().next().value!);
		early.set(data.id, { state: event === "subagents:completed" ? "completed" : "failed", error: data.error });
	}));
	pi.on("session_shutdown", () => {
		shuttingDown = true;
		off.forEach((unsubscribe) => unsubscribe());
		// The provider stops every in-process child with this session, so its records are released.
		for (const owned of [...ownedRecords.values()]) {
			try { removeOwned(owned); } catch { /* host token release below marks it stale */ }
		}
		ownedRecords.clear(); early.clear();
		host.release();
	});
	pi.registerTool({
		name: "trellis_dispatch", label: "Trellis Dispatch",
		description: "Dispatch an approved Trellis role in the shared source directory when unbound, or its prepared managed worktree when bound. Research accepts planning or in_progress tasks; implement/check require in_progress. Any roles may run concurrently for one task; the result lists other running executions of the task so main can coordinate file scope. Dispatch never starts or approves a task. Never creates worktrees or falls back from a binding. Returns a real agent ID. Stop requests provider cancellation for every running execution of the task and retains occupancy until terminal evidence. Main coordinates shared-directory edits and phases. Use agent_manage status/output/wait with the returned agent_id; successful final retrieval consumes that run. Use subagent_message with agent_id/message to steer a running agent.",
		parameters: { type: "object", properties: {
			action: { type: "string", enum: ["dispatch", "stop"], description: "\"dispatch\" starts a role; \"stop\" stops the task's running executions" },
			agent: { type: "string", enum: ["trellis-implement", "trellis-check", "trellis-research", "null"], description: "Trellis role for dispatch; \"null\" for stop" },
			task: { type: "string", description: "Approved task reference; \"default\" uses the local/active task" },
			prompt: { type: "string", description: "Non-empty text for dispatch; newlines/tabs are preserved, NUL is forbidden; \"null\" for stop" },
			model: { type: "string", description: "Model override for dispatch. Accepts provider/modelId or a fuzzy name. An explicit model takes precedence over role configuration; \"default\" uses role configuration, otherwise the parent session model. \"null\" for stop." },
		}, required: ["action", "agent", "task", "prompt", "model"], additionalProperties: false } as unknown as Parameters<ExtensionAPI["registerTool"]>[0]["parameters"],
		executionMode: "sequential",
		async execute(_id, input, signal, _update, ctx) {
			if (shuttingDown) throw new Error("Host session shut down; reload before execution");
			const args = validateDispatchParams(input);
			const action = args.action;
			const { source, local } = await queryWorktree(ctx.cwd, undefined, false, signal);
			if (canonicalPath(process.cwd()) !== source.root || canonicalPath(ctx.cwd) !== source.root) throw new Error("Dispatch from a Pi host opened at the source project root; provider role discovery/config must not silently fall back to generic agents");
			if (!verifyRuntime(source.root)) throw new Error("Supported Pi Trellis runtime manifest required before dispatch; no child was started");
			if (!await adapterConfigured(source.root)) throw new Error("Persist the my-pi-preset package (its extensions/trellis.ts entry) in source/user settings (not only a one-shot -e path), so child sessions can load the context adapter");
			const task = args.task ?? local?.taskDir ?? await activeTask(ctx);
			if (!task) throw new Error("No task selected; provide task explicitly or bind an active task");
			const { binding: initialBinding } = await queryWorktree(ctx.cwd, task, false, signal);
			const identity = { sourceRoot: source.root, repositoryIdentity: source.commonDir, taskDir: task };
			if (action === "stop") {
				const running = [...activeSourceExecutions(identity), ...(initialBinding ? activeExecutions(initialBinding) : [])];
				const agentIds = running.flatMap((record) => record.agentId ? [record.agentId] : []);
				const unidentified = running.length - agentIds.length;
				if (!agentIds.length) throw new Error(running.length ? `No known agent id; ${unidentified} running/unknown startup record(s) need inspection: ${initialBinding ? executionDir(initialBinding) : sourceExecutionDir(identity)}` : "No known agent id; the task has no running execution");
				const failures: string[] = [];
				for (const agentId of agentIds) {
					try {
						const reply = await rpc(pi, "stop", { agentId });
						if (!reply.success) failures.push(`${agentId}: ${reply.error || "stop failed"}`);
					} catch (error) { failures.push(`${agentId}: ${String(error)}`); }
				}
				if (failures.length) throw new Error(`Stop failed for ${failures.join("; ")}; leases retained${failures.length < agentIds.length ? "; stop was requested for the other agents" : ""}`);
				const note = unidentified ? ` ${unidentified} startup record(s) without an agent id were not stopped.` : "";
				return { content: [{ type: "text", text: `Stop requested through provider for ${agentIds.join(", ")}. Leases retained until terminal evidence; directory/code preserved.${note}` }], details: { agentIds } };
			}
			if (!isTrellisRole(args.agent)) throw new Error("Unknown Trellis role");
			requireDispatchStatus(args.agent, readTaskRecord(source.root, task).status);
			// Preserve custom agents; reject config that would silently defeat cwd/context rather than overwrite it.
			const definition = readFileSync(join(source.root, ".pi/agents", `${args.agent}.md`), "utf8");
			const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(definition)?.[1];
			const name = header && /^name:\s*(.+)$/m.exec(header)?.[1].trim();
			const isolation = header && /^isolation:\s*(.+)$/m.exec(header)?.[1].trim();
			const extensions = header && /^extensions:\s*(.+)$/m.exec(header)?.[1].trim();
			if (!header || name !== args.agent || isolation !== "off" || extensions !== "true" || /^\s*(?:isolated:\s*true|enabled:\s*false)\s*$/m.test(header)) throw new Error("Agent definition disables required context or conflicts with existing-directory execution; require isolation: off and extensions: true (custom file preserved)");
			const tools = header && /^tools:\s*(.+)$/m.exec(header)?.[1].split(",").map((name) => name.trim());
			const required = args.agent === "trellis-research" ? ["read", "write", "bash", "find", "grep"] : ["read", "write", "edit", "bash", "find", "grep"];
			if (!tools || required.some((name) => !tools.includes(name))) throw new Error("Custom agent tool list omits required role capabilities; file is preserved");
			const ping = await rpc(pi, "ping", {}, 3000); if (!ping.success) throw new Error(ping.error || "Subagent provider unavailable");
			const role = args.agent;
			const release = acquireBindingLock(source.root);
			try {
				if (!initialBinding) {
					pruneSourceExecutions(identity);
					const selectedRole = role.slice("trellis-".length) as MaterialRole;
					const assertSource = async () => {
						const latest = await queryWorktree(ctx.cwd, task, false, signal, false, selectedRole);
						if (latest.binding) throw new Error("Task became bound before source dispatch; inspect and retry");
						requireDispatchStatus(role, readTaskRecord(source.root, task).status);
						return requireMaterials(latest);
					};
					const facts = await assertSource();
					const prompt = assembleDispatchPrompt({ prompt: `Shared directory: Other agents may be working here. Stay within your assigned scope, preserve unrelated changes, and report overlapping edits to the main agent.\n\n${args.prompt}`, contextId: `pi-source-${randomUUID()}`, role, materials: facts, executionRoot: source.root });
					const final = await assertSource();
					if (final.sourceFingerprint !== facts.sourceFingerprint) throw new Error("Source materials changed during prompt rendering; inspect and retry dispatch");
					signal?.throwIfAborted();
					if (shuttingDown) throw new Error("Host session shut down before spawn");
					const notice = concurrencyNotice(activeSourceExecutions(identity));
					const record: SourceExecution = { ...identity, version: 1, mode: "source", requestId: randomUUID(), role, state: "starting", ownerPid: process.pid, ownerToken: host.token, createdAt: new Date().toISOString() };
					writeSourceExecution(record);
					const owned: OwnedRecord = { kind: "source", record };
					ownedRecords.set(record.requestId, owned);
					const agentId = await spawnOwned(owned, prompt, source.root, args.model);
					return { content: [{ type: "text", text: `Agent ID: ${agentId}\nDirectory: ${source.root}\nShared source directory — no filesystem isolation. Coordinate overlapping edits.${notice}\nUse agent_manage status/output/wait with agent_id=${agentId}; subagent_message uses agent_id/message for running agents.` }], details: { agentId, mode: "source", cwd: source.root } };
				}
				const selectedRole = role.slice("trellis-".length) as MaterialRole;
				const latest = await queryWorktree(ctx.cwd, task, true, signal, true, selectedRole);
				if (!latest.binding || !sameIdentity(latest.binding, initialBinding)) throw new Error("Binding changed before dispatch");
				const executionBinding = latest.binding;
				const facts = requireMaterials(latest);
				if (!await adapterConfigured(executionBinding.worktreePath)) throw new Error("Persist the my-pi-preset package (its extensions/trellis.ts entry) in target/user settings so the managed child can load the context adapter; no child was started");
				pruneExecutions(executionBinding);
				const prompt = assembleDispatchPrompt({ prompt: `Review base: ${executionBinding.baseCommit}\n\n${args.prompt}`, contextId: executionBinding.contextId, role, materials: facts, executionRoot: executionBinding.worktreePath });
				const final = await queryWorktree(ctx.cwd, task, true, signal, true, selectedRole);
				if (!final.binding || !sameIdentity(final.binding, executionBinding) || requireMaterials(final).sourceFingerprint !== facts.sourceFingerprint) throw new Error("Materials or binding changed during prompt rendering; inspect and retry dispatch");
				requireDispatchStatus(role, readTaskRecord(source.root, task).status);
				signal?.throwIfAborted();
				if (shuttingDown) throw new Error("Host session shut down before spawn");
				const binding = executionBinding;
				const notice = concurrencyNotice(activeExecutions(binding));
				const record: ExecutionRecord = { bindingId: binding.bindingId, requestId: randomUUID(), role, state: "starting", ownerPid: process.pid, ownerToken: host.token, createdAt: new Date().toISOString(), materialRevision: facts.revision, sourceFingerprint: facts.sourceFingerprint };
				writeExecution(binding, record);
				const owned: OwnedRecord = { kind: "managed", binding, record };
				ownedRecords.set(record.requestId, owned);
				const agentId = await spawnOwned(owned, prompt, binding.worktreePath, args.model);
				return { content: [{ type: "text", text: `Agent ID: ${agentId}\nWorktree: ${binding.worktreePath}\nBinding: ${binding.bindingId}${notice}\nUse agent_manage status/output/wait with agent_id=${agentId}; subagent_message uses agent_id/message for running agents. No automatic next phase or cleanup.` }], details: { agentId, bindingId: binding.bindingId, mode: "managed", cwd: binding.worktreePath } };
			} finally { release(); }
		},
	});

	/** Spawn the child for a reserved record; terminal/early evidence removes the record. */
	async function spawnOwned(owned: OwnedRecord, prompt: string, cwd: string, model: string | undefined): Promise<string> {
		const { record } = owned;
		const persist = () => { if (owned.kind === "source") writeSourceExecution(owned.record); else writeExecution(owned.binding, owned.record); };
		try {
			// No call-time abort forwarded: cancellation of waiting cannot prove the detached child stopped.
			const reply = await rpc(pi, "spawn", { requestId: record.requestId, type: record.role, prompt, options: { cwd, isolation: "off", ...(model === undefined ? {} : { model }) } });
			if (!reply.success || typeof reply.data?.agent_id !== "string" || !reply.data.agent_id) throw new Error(reply.error || "Spawn returned no valid agent id");
			const agentId = reply.data.agent_id;
			record.agentId = agentId;
			if (shuttingDown) throw new Error("Host session shut down during spawn; the provider stops its children with the session");
			const finished = early.get(agentId); early.delete(agentId);
			if (finished) removeOwned(owned);
			else { record.state = "running"; persist(); }
			return agentId;
		} catch (error) {
			// Shutdown already released this host's records; otherwise keep an ambiguous start until shutdown.
			if (!shuttingDown) { record.state = "unknown"; record.error = String(error).slice(0, 4096); persist(); }
			throw error;
		}
	}
}
