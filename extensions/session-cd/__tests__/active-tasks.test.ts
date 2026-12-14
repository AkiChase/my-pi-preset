import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { registerRuntimeTaskQuery, runtimeActiveTaskCounts } from "../../task-ui/active-tasks.ts";
import { TaskCoordinator } from "../../task-ui/coordinator.ts";
import { taskKey, type TaskKind, type TaskSource, type TaskStatus, type TaskView } from "../../task-ui/types.ts";
import { performSessionCd } from "../controller.ts";
import { queryActiveTasks, RUNTIME_TASKS_QUERY_ACTIVE, RUNTIME_TASKS_QUERY_ACTIVE_REPLY } from "../active-tasks.ts";
import { harness } from "./helpers.ts";

function task(kind: TaskKind, status: TaskStatus, id: string): TaskView {
  const identity = { sourceId: "fixture", taskId: id, runId: id };
  return { ...identity, key: taskKey(identity), kind, title: id, status, executionMode: "background", waitCount: 0,
    stats: {}, artifacts: [], capabilities: { stop: true, details: true } };
}

it("counts active executions by runtime kind and ignores terminal/history rows", () => {
  const coordinator = new TaskCoordinator();
  const rows = [
    task("agent", "running", "a"), task("workflow", "queued", "w"), task("shell", "starting", "b"),
    task("monitor", "paused", "m"), task("agent", "completed", "done"), task("shell", "failed", "failed"),
  ];
  const source: TaskSource = { sourceId: "fixture", revision: 1, list: () => rows, detail: () => undefined,
    stop: () => false, subscribe: () => () => {}, dispose() {} };
  coordinator.registerSource(source);
  assert.deepEqual(runtimeActiveTaskCounts(coordinator), { subagent: 1, workflow: 1, bash: 1, monitor: 1 });
  coordinator.dispose();
});

it("registers and cleans up the cross-extension active-task query handler", t => {
  const h = harness(t);
  const coordinator = new TaskCoordinator();
  const rows = [task("agent", "running", "a"), task("monitor", "running", "m")];
  coordinator.registerSource({ sourceId: "fixture", revision: 1, list: () => rows, detail: () => undefined,
    stop: () => false, subscribe: () => () => {}, dispose() {} });
  const replies: unknown[] = [];
  const replyHandlers = h.bus.get(RUNTIME_TASKS_QUERY_ACTIVE_REPLY) ?? new Set<(data: unknown) => void>();
  h.bus.set(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, replyHandlers);
  replyHandlers.add(value => replies.push(value));
  const off = registerRuntimeTaskQuery(h.pi, coordinator);
  h.pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE, { requestId: "request" });
  assert.deepEqual(replies.at(-1), { requestId: "request", counts: { subagent: 1, workflow: 0, bash: 0, monitor: 1 } });
  off();
  replies.length = 0;
  h.pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE, { requestId: "request-2" });
  assert.deepEqual(replies, [{ requestId: "request-2", counts: { subagent: 0, workflow: 0, bash: 0, monitor: 0 } }]);
  coordinator.dispose();
});

for (const [key, label] of [
  ["subagent", "subagent"],
  ["workflow", "workflow"],
  ["bash", "bash"],
  ["monitor", "monitor"],
] as const) {
  it(`refuses cd while a ${label} task is active`, async t => {
    const h = harness(t);
    h.counts[key] = 1;
    const before = readFileSync(h.file!);
    await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), new RegExp(`${label}=1`));
    assert.deepEqual(readFileSync(h.file!), before);
    assert.equal(process.cwd(), h.oldCwd);
  });
}

it("fails closed when the coordinator does not answer", async t => {
  const h = harness(t);
  h.bus.delete(RUNTIME_TASKS_QUERY_ACTIVE);
  await assert.rejects(queryActiveTasks(h.pi, 5), /did not answer/);
});

it("rejects malformed coordinator counts", async t => {
  const h = harness(t);
  h.bus.delete(RUNTIME_TASKS_QUERY_ACTIVE);
  h.pi.events.on(RUNTIME_TASKS_QUERY_ACTIVE, raw => {
    const requestId = (raw as { requestId: string }).requestId;
    h.pi.events.emit(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, { requestId, counts: { subagent: -1, workflow: 0, bash: 0, monitor: 0 } });
  });
  await assert.rejects(queryActiveTasks(h.pi, 20), /invalid active-task counts/);
});
