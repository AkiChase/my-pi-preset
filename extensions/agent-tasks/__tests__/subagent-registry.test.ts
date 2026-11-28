import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
  allocatePersistentAgent,
  loadSubagentRegistry,
  markRunningAgentsInterrupted,
  MAX_PERSISTENT_DESCRIPTION,
  registryLocatorForRootSession,
  subagentSessionDir,
  updatePersistentAgent,
} from "../src/subagent-registry.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "agent-registry-"));
  const rootSessionFile = join(dir, "root.jsonl");
  writeFileSync(rootSessionFile, "{}\n");
  const locator = registryLocatorForRootSession(rootSessionFile);
  return { dir, locator, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

void it("derives the child directory alongside the root registry", () => {
  const locator = registryLocatorForRootSession("/sessions/project/root.jsonl");
  assert.equal(subagentSessionDir(locator), "/sessions/project/root.subagents");
  assert.equal(locator.registryFile, "/sessions/project/root.subagents.json");
});

void it("persists readable IDs with parent-local indexes", () => {
  const test = fixture();
  try {
    const values = ["aaaaaaaa-0000-0000-0000-000000000000", "aaaaaaaa-0000-0000-0000-000000000000", "bbbbbbbb-0000-0000-0000-000000000000"];
    const uuid = () => values.shift() ?? "cccccccc-0000-0000-0000-000000000000";
    const top = allocatePersistentAgent(test.locator, "Explore Agent", undefined, { uuid, now: () => 1 });
    const sibling = allocatePersistentAgent(test.locator, "Plan", undefined, { uuid, now: () => 2 });
    const child = allocatePersistentAgent(test.locator, "Explore", top.agentId, { uuid, now: () => 3 });

    assert.equal(top.agentId, "agent_explore_agent_0_aaaaaaaa");
    assert.equal(sibling.agentId, "agent_plan_1_aaaaaaaa");
    assert.match(child.agentId, /^agent_explore_0_bbbbbbbb$/);
    assert.equal(child.parentAgentId, top.agentId);

    const registry = loadSubagentRegistry(test.locator)!;
    assert.equal(registry.nextIndexByParent.root, 2);
    assert.equal(registry.nextIndexByParent[top.agentId], 1);
    assert.deepEqual(Object.keys(registry.agents).sort(), [top.agentId, sibling.agentId, child.agentId].sort());
    assert.doesNotThrow(() => JSON.parse(readFileSync(test.locator.registryFile, "utf8")));
  } finally { test.dispose(); }
});

void it("retries UUID suffix collisions", () => {
  const test = fixture();
  try {
    writeFileSync(test.locator.registryFile, JSON.stringify({
      version: 1,
      rootSessionFile: test.locator.rootSessionFile,
      agents: {
        agent_explore_1_aaaaaaaa: {
          agentId: "agent_explore_1_aaaaaaaa", type: "Explore", index: 1, parentAgentId: null,
          status: "completed", createdAt: 1, updatedAt: 1,
        },
      },
      nextIndexByParent: { root: 1 },
    }));
    const ids = ["aaaaaaaa-0000-0000-0000-000000000000", "bbbbbbbb-0000-0000-0000-000000000000"];
    const entry = allocatePersistentAgent(test.locator, "Explore", undefined, { uuid: () => ids.shift()! });
    assert.equal(entry.agentId, "agent_explore_1_bbbbbbbb");
  } finally { test.dispose(); }
});

void it("records session files and marks only active entries interrupted on shutdown", () => {
  const test = fixture();
  try {
    const active = allocatePersistentAgent(test.locator, "Explore", undefined, { uuid: () => "11111111-0000-0000-0000-000000000000" });
    const done = allocatePersistentAgent(test.locator, "Plan", undefined, { uuid: () => "22222222-0000-0000-0000-000000000000" });
    updatePersistentAgent(test.locator, active.agentId, { status: "running", sessionFile: join(test.dir, "child.jsonl") });
    updatePersistentAgent(test.locator, done.agentId, { status: "completed" });

    assert.equal(markRunningAgentsInterrupted(test.locator), 1);
    const registry = loadSubagentRegistry(test.locator)!;
    assert.deepEqual(registry.agents[active.agentId], {
      ...registry.agents[active.agentId],
      status: "interrupted",
      interruptionReason: "pi_exit",
      sessionFile: join(test.dir, "child.jsonl"),
    });
    assert.equal(registry.agents[done.agentId]?.status, "completed");
  } finally { test.dispose(); }
});

void it("rejects invalid persisted status, interruption, path, and counter values", () => {
  const test = fixture();
  try {
    const writeRegistry = (entry: Record<string, unknown>, next = 1) => writeFileSync(test.locator.registryFile, JSON.stringify({
      version: 1,
      rootSessionFile: test.locator.rootSessionFile,
      agents: { agent_explore_0_aaaaaaaa: entry },
      nextIndexByParent: { root: next },
    }));
    const valid = {
      agentId: "agent_explore_0_aaaaaaaa", type: "Explore", index: 0, parentAgentId: null,
      status: "completed", createdAt: 1, updatedAt: 1,
    };

    writeRegistry({ ...valid, status: "unknown" });
    assert.throws(() => loadSubagentRegistry(test.locator), /Invalid subagent registry entry/);
    writeRegistry({ ...valid, interruptionReason: "pi_exit" });
    assert.throws(() => loadSubagentRegistry(test.locator), /Invalid subagent registry entry/);
    writeRegistry({ ...valid, sessionFile: "relative-child.jsonl" });
    assert.throws(() => loadSubagentRegistry(test.locator), /Invalid subagent registry entry/);
    writeFileSync(test.locator.registryFile, JSON.stringify({
      version: 1,
      rootSessionFile: test.locator.rootSessionFile,
      agents: { agent_explore_0_aaaaaaaa: valid },
      nextIndexByParent: { unknown_parent: 0 },
    }));
    assert.throws(() => loadSubagentRegistry(test.locator), /Invalid subagent registry index state/);
  } finally { test.dispose(); }
});
void it("records direct ownership scopes without flattening a descendant tree", () => {
  const test = fixture();
  try {
    const root = allocatePersistentAgent(test.locator, "Explore", undefined, { uuid: () => "33333333-0000-0000-0000-000000000000" });
    const child = allocatePersistentAgent(test.locator, "Plan", root.agentId, { uuid: () => "44444444-0000-0000-0000-000000000000" });
    const grandchild = allocatePersistentAgent(test.locator, "Explore", child.agentId, { uuid: () => "55555555-0000-0000-0000-000000000000" });
    updatePersistentAgent(test.locator, root.agentId, { status: "interrupted", interruptionReason: "pi_exit", sessionFile: join(test.dir, "root-child.jsonl") });
    updatePersistentAgent(test.locator, child.agentId, { status: "interrupted", interruptionReason: "pi_exit", sessionFile: join(test.dir, "child.jsonl") });
    updatePersistentAgent(test.locator, grandchild.agentId, { status: "completed", sessionFile: join(test.dir, "grandchild.jsonl") });

    const registry = loadSubagentRegistry(test.locator)!;
    assert.deepEqual(Object.values(registry.agents).filter(entry => entry.parentAgentId === null).map(entry => entry.agentId), [root.agentId]);
    assert.deepEqual(Object.values(registry.agents).filter(entry => entry.parentAgentId === root.agentId).map(entry => entry.agentId), [child.agentId]);
    assert.deepEqual(Object.values(registry.agents).filter(entry => entry.parentAgentId === child.agentId).map(entry => entry.agentId), [grandchild.agentId]);
    assert.equal(registry.agents[root.agentId]?.interruptionReason, "pi_exit");
  } finally { test.dispose(); }
});

void it("accepts optional bounded descriptions and keeps legacy entries valid", () => {
  const test = fixture();
  try {
    const old = allocatePersistentAgent(test.locator, "Explore", undefined);
    const fresh = allocatePersistentAgent(test.locator, "Plan", undefined, { description: "检查历史会话" });
    const registry = loadSubagentRegistry(test.locator)!;
    assert.equal(registry.agents[old.agentId]!.description, undefined);
    assert.equal(registry.agents[fresh.agentId]!.description, "检查历史会话");
    const before = readFileSync(test.locator.registryFile, "utf8");
    assert.throws(() => allocatePersistentAgent(test.locator, "Plan", undefined, { description: "x".repeat(MAX_PERSISTENT_DESCRIPTION + 1) }), /description/);
    assert.equal(readFileSync(test.locator.registryFile, "utf8"), before);
    for (const description of [42, "x".repeat(MAX_PERSISTENT_DESCRIPTION + 1)]) {
      writeFileSync(test.locator.registryFile, JSON.stringify({ ...registry, agents: { ...registry.agents, [fresh.agentId]: { ...fresh, description } } }));
      assert.throws(() => loadSubagentRegistry(test.locator), /Invalid subagent registry entry/);
    }
  } finally { test.dispose(); }
});

void it("refuses a missing persistent root session", () => {
  const test = fixture();
  try {
    rmSync(test.locator.rootSessionFile);
    assert.throws(() => allocatePersistentAgent(test.locator, "Explore", undefined), /parent session JSONL/i);
  } finally { test.dispose(); }
});
