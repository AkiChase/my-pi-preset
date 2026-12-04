import { copyAgentExecutionConfig, agentExecutionSummary } from "../../runtime-tasks/execution-config.ts";
import type { RuntimeTaskCapability } from "../../runtime-tasks/facade.ts";
import { taskResult as runtimeResult, type RuntimeTaskMetadata } from "../../runtime-tasks/contracts.ts";
import type { AgentManager } from "./agent-manager.ts";
import type { AgentRecord } from "./types.ts";
import type { TaskCoordinator } from "../../task-ui/coordinator.ts";
import type { TaskSource } from "../../task-ui/types.ts";
import { releasedWaitText } from "../../task-ui/types.ts";
import { registerAgentWait } from "./waits.ts";

function taskResult(text: string, metadata: Omit<RuntimeTaskMetadata, "version">) {
  return runtimeResult(agentExecutionSummary(metadata.executionConfig) + text, metadata);
}

export function createAgentManagement(options: {
  manager: AgentManager; coordinator: TaskCoordinator; source: TaskSource; active: () => boolean;
  owns: (record: AgentRecord) => boolean;
  format: (record: AgentRecord, verbose?: boolean) => string;
  cancelNotice: (id: string) => void; reconsider: (record: AgentRecord) => void;
  /**
   * Nested owners only: end a wait when the waited execution sends an attention
   * notice. The top-level delivery layer does this itself and returns the held
   * messages; nested messages are delivered to the waiting session separately.
   */
  wakeOnAttention?: boolean;
}): RuntimeTaskCapability {
  const { manager, coordinator, source } = options;
  return {
    list: () => source.list().filter(view => view.kind === "agent").map(view => {
      const record = manager.getRecord(view.taskId);
      return { view, manageable: record !== undefined && options.owns(record), rawStatus: record?.status ?? view.status };
    }),
    async execute(identity, params, signal, onUpdate) {
      const record = manager.getRecord(identity.taskId);
      const run = manager.getRun(identity.taskId);
      const initial = record ? { ...record } : undefined;
      const meta = (snapshot = initial): Omit<RuntimeTaskMetadata, "version"> => ({ action: params.action, task_type: "subagent", task_id: identity.taskId, run_id: identity.runId,
        executionConfig: copyAgentExecutionConfig(snapshot?.executionConfig),
        stats: snapshot ? { toolUses: snapshot.toolUses, duration_ms: Math.max(0, (snapshot.completedAt ?? Date.now()) - snapshot.startedAt), turnCount: snapshot.turnCount ?? 0, ...(snapshot.lifetimeUsage ? { inputTokens: snapshot.lifetimeUsage.input, outputTokens: snapshot.lifetimeUsage.output, cost: snapshot.lifetimeUsage.cost } : {}) } : undefined,
        title: snapshot?.description, raw_status: snapshot?.status,
        status: snapshot?.status === "error" ? "failed" : snapshot?.status === "aborted" || snapshot?.status === "stopped" || snapshot?.status === "interrupted" ? "stopped" : snapshot?.status === "steered" ? "completed" : snapshot?.status,
      });
      if (identity.sourceId !== "agent" || !record || !options.active()) return taskResult("Subagent run is no longer available.", { ...meta(), error_code: "stale" });
      if (!options.owns(record)) return taskResult("Subagent belongs to another owner.", { ...meta(), error_code: "forbidden" });
      // Restart projections intentionally have no live run/execution identity.
      // Their persisted status is still safe to inspect; waiting on an
      // interrupted record must not hang or accidentally bind a later resume.
      if (!run) {
        if (params.action === "output") return taskResult(`kind=subagent agent_id=${record.id}\nPersisted status=${record.status}${record.status === "interrupted" ? "; interrupted by Pi exit — resume this agent to continue its transcript." : "."}`, meta(record));
        if (params.action === "wait") return taskResult(record.status === "interrupted"
          ? `Subagent ${record.id} was interrupted by Pi exit; resume it to start a new execution.`
          : `Subagent ${record.id} is already ${record.status}; there is no live execution to wait for.`, { ...meta(record), wait_outcome: "completed" });
        if (params.action === "stop") return taskResult(`Subagent ${record.id} is already ${record.status}; no live execution needs stopping.`, meta(record));
        return taskResult("Unsupported subagent action.", { ...meta(record), error_code: "unsupported" });
      }
      if (run.identity.runId !== identity.runId) return taskResult("Subagent run is no longer available.", { ...meta(), error_code: "stale" });
      const currentTarget = () => options.active() && manager.getRecord(record.id) === record && manager.getRun(record.id)?.identity.runId === identity.runId && options.owns(record);
      if (params.action === "stop") {
        if (!currentTarget()) return taskResult("Subagent run is no longer available.", { ...meta(), error_code: "stale" });
        const requested = manager.stopRun(identity);
        return taskResult(`kind=subagent agent_id=${identity.taskId}\nStop ${requested ? "requested" : "not needed"}; observed status=${record.status}. Cancellation is cooperative; actual execution may still be draining.`, { ...meta({ ...record }) });
      }
      if (params.action === "output") {
        const snapshot = record.status === "running" || record.status === "queued" ? record : await run.terminal;
        if (!options.active()) return taskResult("Subagent activation is closed.", { ...meta(snapshot), error_code: "closed" });
        const text = options.format(snapshot, params.verbose);
        if (currentTarget() && manager.consumeRun(identity) && currentTarget()) options.cancelNotice(record.id);
        return taskResult(`kind=subagent agent_id=${record.id}\n${text}`, meta(snapshot));
      }
      if (params.action !== "wait") return taskResult("Unsupported subagent action.", { ...meta(), error_code: "unsupported" });
      const lease = registerAgentWait(manager, coordinator, run, "retrieval", signal, () => { if (currentTarget()) options.reconsider(record); }, currentTarget);
      const offAttention = options.wakeOnAttention ? manager.subscribeParentMessages((sender, accepted) => {
        if (sender !== record || accepted.deliveredToWaiter || accepted.message.urgency !== "attention" || accepted.message.runId !== identity.runId) return;
        return lease.detach("message");
      }) : undefined;
      try {
        if (!lease.settled) try { onUpdate?.(taskResult("Waiting for subagent final answer.", { ...meta(), wait_outcome: "waiting" })); } catch { /* optional presentation sink */ }
        const outcome = await lease.result;
        if (!options.active()) return taskResult("Subagent activation is closed.", { ...meta(), error_code: "closed", wait_outcome: "cancelled" });
        if (outcome.kind === "detached" && outcome.reason === "message") {
          return taskResult(`kind=subagent agent_id=${record.id}\nWait ended early by an attention message from the agent; it is still running. Decide whether to steer it with subagent_message, stop it, or wait again.${options.wakeOnAttention ? " The message is delivered to you separately." : ""}`, { ...meta({ ...record }), wait_outcome: "message" });
        }
        if (outcome.kind !== "completed") return taskResult(`Wait ${outcome.kind === "detached" ? releasedWaitText(outcome.reason) : "cancelled"}; target unchanged.`, { ...meta(), wait_outcome: outcome.kind === "detached" ? "released" : "cancelled" });
        if (currentTarget()) options.cancelNotice(record.id);
        return taskResult(`kind=subagent agent_id=${record.id}\n${options.format(outcome.value, params.verbose)}`, { ...meta(outcome.value), wait_outcome: "completed" });
      } finally { offAttention?.(); if (!lease.settled) lease.dispose(); }
    },
  };
}
