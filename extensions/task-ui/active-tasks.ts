import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { RUNTIME_TASKS_QUERY_ACTIVE, RUNTIME_TASKS_QUERY_ACTIVE_REPLY, emptyActiveTaskCounts, type ActiveTaskCounts } from "../runtime-tasks/active-task-query.ts";
import type { TaskCoordinator } from "./coordinator.ts";
import type { TaskStatus } from "./types.ts";

const ACTIVE_STATUSES = new Set<TaskStatus>(["starting", "queued", "running", "paused"]);

/** One aggregate view over every registered execution source; history is deliberately excluded. */
export function runtimeActiveTaskCounts(coordinator: TaskCoordinator): ActiveTaskCounts {
  const counts = emptyActiveTaskCounts();
  for (const task of coordinator.list()) {
    if (!ACTIVE_STATUSES.has(task.status)) continue;
    if (task.kind === "agent") counts.subagent++;
    else if (task.kind === "workflow") counts.workflow++;
    else if (task.kind === "shell") counts.bash++;
    else if (task.kind === "monitor") counts.monitor++;
  }
  return counts;
}

export function registerRuntimeTaskQuery(pi: ExtensionAPI, coordinator: TaskCoordinator): () => void {
  return pi.events.on(RUNTIME_TASKS_QUERY_ACTIVE, raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const requestId = (raw as { requestId?: unknown }).requestId;
    if (typeof requestId !== "string" || !requestId) return;
    try { pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, { requestId, counts: runtimeActiveTaskCounts(coordinator) }); }
    catch (error) {
      try { pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, { requestId, error: error instanceof Error ? error.message : String(error) }); }
      catch { /* The query caller owns its timeout when the reply sink is unavailable. */ }
    }
  });
}
