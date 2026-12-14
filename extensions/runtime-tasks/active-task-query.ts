import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const RUNTIME_TASKS_QUERY_ACTIVE = "runtime-tasks:query-active";
export const RUNTIME_TASKS_QUERY_ACTIVE_REPLY = "runtime-tasks:query-active:reply";

export interface ActiveTaskCounts {
  subagent: number;
  workflow: number;
  bash: number;
  monitor: number;
}

export const emptyActiveTaskCounts = (): ActiveTaskCounts => ({ subagent: 0, workflow: 0, bash: 0, monitor: 0 });

export function activeTaskTotal(counts: ActiveTaskCounts): number {
  return counts.subagent + counts.workflow + counts.bash + counts.monitor;
}

export function formatActiveTaskCounts(counts: ActiveTaskCounts): string {
  return `subagent=${counts.subagent}, workflow=${counts.workflow}, bash=${counts.bash}, monitor=${counts.monitor}`;
}

function isCounts(value: unknown): value is ActiveTaskCounts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (["subagent", "workflow", "bash", "monitor"] as const).every(key =>
    Number.isSafeInteger(candidate[key]) && (candidate[key] as number) >= 0);
}

/** Fail closed when the task-composition owner is absent, stale, or malformed. */
export function queryActiveTasks(pi: ExtensionAPI, timeoutMs = 1_000): Promise<ActiveTaskCounts> {
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    let settled = false;
    const finish = (error?: Error, counts?: ActiveTaskCounts) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      if (error) reject(error);
      else resolve(counts!);
    };
    const off = pi.events.on(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const reply = raw as Record<string, unknown>;
      if (reply.requestId !== requestId) return;
      if (typeof reply.error === "string") return finish(new Error(`Runtime task coordinator query failed: ${reply.error}`));
      if (!isCounts(reply.counts)) return finish(new Error("Runtime task coordinator returned invalid active-task counts"));
      finish(undefined, reply.counts);
    });
    const timer = setTimeout(() => finish(new Error("Runtime task coordinator did not answer the active-task query")), timeoutMs);
    timer.unref();
    try { pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE, { requestId }); }
    catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
}
