import { parseControls, rejectInapplicable } from "../../shared/tool-arguments.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { concurrencyNotice, registerHost } from "./execution-records.ts";
import { queryWorktree, requireMaterials, type MaterialRole } from "./worktree-query.ts";
import { canonicalPath, validateText } from "./config.ts";
import { assembleDispatchPrompt, isTrellisRole, readTaskRecord, requireDispatchStatus, type TrellisRole } from "./task-context.ts";
import { activeSourceExecutions, pruneSourceExecutions, removeSourceExecution, sourceExecutionDir, writeSourceExecution, type SourceExecution } from "./source-executions.ts";
import { acquireRuntimeLock } from "./runtime-files.ts";
import { adapterConfigured } from "./adapter-resources.ts";
import { verifyRuntime } from "./initialization/engine.ts";
import { createDispatchCardRenderers } from "./dispatch-card.ts";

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

export function registerDispatchTool(pi: ExtensionAPI, activeTask: (ctx: ExtensionContext) => Promise<string | undefined>): void {
	let shuttingDown = false;
	const host = registerHost();
	const ownedRecords = new Map<string, SourceExecution>();
	const early = new Map<string, { state: "completed" | "failed"; error?: string }>();
	const removeOwned = (record: SourceExecution) => {
		removeSourceExecution(record);
		ownedRecords.delete(record.requestId);
	};
	const off = ["subagents:completed", "subagents:failed"].map((event) => pi.events.on(event, (data: any) => {
		if (typeof data?.id !== "string") return;
		const owned = [...ownedRecords.values()].find((record) => record.agentId === data.id);
		if (owned) {
			try { removeOwned(owned); } catch { /* retried at shutdown */ }
			return;
		}
		if (early.size >= 128) early.delete(early.keys().next().value!);
		early.set(data.id, { state: event === "subagents:completed" ? "completed" : "failed", error: data.error });
	}));
	pi.on("session_shutdown", () => {
		shuttingDown = true;
		off.forEach((unsubscribe) => unsubscribe());
		for (const owned of [...ownedRecords.values()]) {
			try { removeOwned(owned); } catch { /* host token release marks it stale */ }
		}
		ownedRecords.clear(); early.clear();
		host.release();
	});
	pi.registerTool({
		name: "trellis_dispatch", label: "Trellis Dispatch",
		description: "Dispatch an approved Trellis role in the current checkout. Research accepts planning or in_progress tasks; implement/check require in_progress. Any roles may run concurrently for one task; the result lists other running executions of the task so main can coordinate file scope. Dispatch never starts or approves a task or creates worktrees. Returns a real agent ID. Stop requests provider cancellation for every running execution of the task and retains occupancy until terminal evidence. Use agent_manage status/output/wait with the returned agent_id; successful final retrieval consumes that run. Use subagent_message with agent_id/message to steer a running agent.",
		parameters: { type: "object", properties: {
			action: { type: "string", enum: ["dispatch", "stop"], description: "\"dispatch\" starts a role; \"stop\" stops the task's running executions" },
			agent: { type: "string", enum: ["trellis-implement", "trellis-check", "trellis-research", "null"], description: "Trellis role for dispatch; \"null\" for stop" },
			task: { type: "string", description: "Approved task reference; \"default\" uses the current checkout's active task" },
			prompt: { type: "string", description: "Non-empty text for dispatch; newlines/tabs are preserved, NUL is forbidden; \"null\" for stop" },
			model: { type: "string", description: "Model override for dispatch. Accepts provider/modelId or a fuzzy name. An explicit model takes precedence over role configuration; \"default\" uses role configuration, otherwise the parent session model. \"null\" for stop." },
		}, required: ["action", "agent", "task", "prompt", "model"], additionalProperties: false } as unknown as Parameters<ExtensionAPI["registerTool"]>[0]["parameters"],
		...createDispatchCardRenderers(),
		executionMode: "sequential",
		async execute(_id, input, signal, _update, ctx) {
			if (shuttingDown) throw new Error("Host session shut down; reload before execution");
			const args = validateDispatchParams(input);
			const action = args.action;
			const { source } = await queryWorktree(ctx.cwd, undefined, false, signal);
			if (canonicalPath(ctx.cwd) !== source.root) throw new Error("Dispatch must run from the current checkout root; provider role discovery/config must not fall back to another directory");
			if (!verifyRuntime(source.root)) throw new Error("Supported checkout runtime manifest required before dispatch; no child was started");
			if (!await adapterConfigured(source.root)) throw new Error("Persist the my-pi-preset package (its extensions/trellis.ts entry) in checkout/user settings so child sessions can load the context adapter");
			const task = args.task ?? await activeTask(ctx);
			if (!task) throw new Error("No task selected; provide task explicitly or bind an active task");
			const identity = { sourceRoot: source.root, repositoryIdentity: source.commonDir, taskDir: task };
			if (action === "stop") {
				const running = activeSourceExecutions(identity);
				const agentIds = running.flatMap((record) => record.agentId ? [record.agentId] : []);
				const unidentified = running.length - agentIds.length;
				if (!agentIds.length) throw new Error(running.length ? `No known agent id; ${unidentified} running/unknown startup record(s) need inspection: ${sourceExecutionDir(identity)}` : "No known agent id; the task has no running execution");
				const failures: string[] = [];
				for (const agentId of agentIds) {
					try {
						const reply = await rpc(pi, "stop", { agentId });
						if (!reply.success) failures.push(`${agentId}: ${reply.error || "stop failed"}`);
					} catch (error) { failures.push(`${agentId}: ${String(error)}`); }
				}
				if (failures.length) throw new Error(`Stop failed for ${failures.join("; ")}; leases retained${failures.length < agentIds.length ? "; stop was requested for the other agents" : ""}`);
				const note = unidentified ? ` ${unidentified} startup record(s) without an agent id were not stopped.` : "";
				return {
					content: [{ type: "text", text: `Stop requested through provider for ${agentIds.join(", ")}. Leases retained until terminal evidence; directory/code preserved.${note}` }],
					details: { action: "stop" as const, agentIds, task, ...(unidentified ? { unidentified } : {}) },
				};
			}
			if (!isTrellisRole(args.agent)) throw new Error("Unknown Trellis role");
			const role = args.agent;
			requireDispatchStatus(role, readTaskRecord(source.root, task).status);
			const definition = readFileSync(join(source.root, ".pi/agents", `${role}.md`), "utf8");
			const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(definition)?.[1];
			const name = header && /^name:\s*(.+)$/m.exec(header)?.[1].trim();
			const isolation = header && /^isolation:\s*(.+)$/m.exec(header)?.[1].trim();
			const extensions = header && /^extensions:\s*(.+)$/m.exec(header)?.[1].trim();
			if (!header || name !== role || isolation !== "off" || extensions !== "true" || /^\s*(?:isolated:\s*true|enabled:\s*false)\s*$/m.test(header)) throw new Error("Agent definition disables required context or conflicts with current-checkout execution; require isolation: off and extensions: true (custom file preserved)");
			const tools = header && /^tools:\s*(.+)$/m.exec(header)?.[1].split(",").map((name) => name.trim());
			const required = role === "trellis-research" ? ["read", "write", "bash", "find", "grep"] : ["read", "write", "edit", "bash", "find", "grep"];
			if (!tools || required.some((name) => !tools.includes(name))) throw new Error("Custom agent tool list omits required role capabilities; file is preserved");
			const ping = await rpc(pi, "ping", {}, 3000); if (!ping.success) throw new Error(ping.error || "Subagent provider unavailable");
			const release = acquireRuntimeLock(source.root);
			try {
				pruneSourceExecutions(identity);
				const selectedRole = role.slice("trellis-".length) as MaterialRole;
				const assertSource = async () => {
					const latest = await queryWorktree(ctx.cwd, task, false, signal, false, selectedRole);
					requireDispatchStatus(role, readTaskRecord(source.root, task).status);
					return requireMaterials(latest);
				};
				const facts = await assertSource();
				const prompt = assembleDispatchPrompt({ prompt: `Shared directory: Other agents may be working here. Stay within your assigned scope, preserve unrelated changes, and report overlapping edits to the main agent.\n\n${args.prompt}`, contextId: `pi-${randomUUID()}`, role, materials: facts, executionRoot: source.root });
				const final = await assertSource();
				if (final.sourceFingerprint !== facts.sourceFingerprint) throw new Error("Source materials changed during prompt rendering; inspect and retry dispatch");
				signal?.throwIfAborted();
				if (shuttingDown) throw new Error("Host session shut down before spawn");
				const notice = concurrencyNotice(activeSourceExecutions(identity));
				const record: SourceExecution = { ...identity, version: 1, mode: "source", requestId: randomUUID(), role, state: "starting", ownerPid: process.pid, ownerToken: host.token, createdAt: new Date().toISOString() };
				writeSourceExecution(record);
				ownedRecords.set(record.requestId, record);
				const agentId = await spawnOwned(record, prompt, source.root, args.model);
				return {
					content: [{ type: "text", text: `Agent ID: ${agentId}\nDirectory: ${source.root}\nCurrent checkout — no filesystem isolation. Coordinate overlapping edits.${notice}\nUse agent_manage status/output/wait with agent_id=${agentId}; subagent_message uses agent_id/message for running agents.` }],
					details: { action: "dispatch" as const, agentId, mode: "source" as const, cwd: source.root, role, task, ...(args.model === undefined ? {} : { model: args.model }) },
				};
			} finally { release(); }
		},
	});

	async function spawnOwned(record: SourceExecution, prompt: string, cwd: string, model: string | undefined): Promise<string> {
		try {
			// Waiting cancellation cannot prove the detached child stopped.
			const reply = await rpc(pi, "spawn", { requestId: record.requestId, type: record.role, prompt, options: { cwd, isolation: "off", ...(model === undefined ? {} : { model }) } });
			if (!reply.success || typeof reply.data?.agent_id !== "string" || !reply.data.agent_id) throw new Error(reply.error || "Spawn returned no valid agent id");
			const agentId = reply.data.agent_id;
			record.agentId = agentId;
			if (shuttingDown) throw new Error("Host session shut down during spawn; the provider stops its children with the session");
			const finished = early.get(agentId); early.delete(agentId);
			if (finished) removeOwned(record);
			else { record.state = "running"; writeSourceExecution(record); }
			return agentId;
		} catch (error) {
			if (!shuttingDown) { record.state = "unknown"; record.error = String(error).slice(0, 4096); writeSourceExecution(record); }
			throw error;
		}
	}
}
