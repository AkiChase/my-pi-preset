import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
  buildSubagentRecoveryMessage,
  collectReportedInterruptions,
  renderSubagentRecoveryCard,
  selectUnreportedInterrupted,
  SUBAGENT_RECOVERY_TYPE,
  type SubagentRecoveryMessage,
} from "../src/recovery-notice.ts";
import type { AgentRecord } from "../src/types.ts";

const theme = {
  fg: (_tone: string, text: string) => text,
  bg: (_tone: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;

function record(overrides: Partial<AgentRecord> & Pick<AgentRecord, "id" | "type">): AgentRecord {
  return {
    description: "Inspect reload lifecycle",
    status: "interrupted",
    toolUses: 0,
    turnCount: 0,
    maxTurns: 20,
    startedAt: 1000,
    completedAt: 2000,
    lifetimeUsage: { input: 0, output: 0, cacheWrite: 0, cost: 0 },
    compactionCount: 0,
    registryIndex: 0,
    ...overrides,
  };
}

describe("subagent recovery notice deduplication", () => {
  it("reports interrupted agents once and skips unchanged repeat reloads", () => {
    const first = record({ id: "agent_explore_0_a1b2c3d4", type: "Explore", registryIndex: 0, completedAt: 2000 });
    const initial = selectUnreportedInterrupted([first], []);
    assert.deepEqual(initial.map(r => r.id), [first.id]);

    const msg = buildSubagentRecoveryMessage(initial, "reload");
    assert.equal(msg.display, true);
    assert.equal(msg.customType, SUBAGENT_RECOVERY_TYPE);
    assert.equal(msg.details.reason, "reload");
    assert.equal(JSON.parse(msg.content).reason, "reload");

    const branch = [{
      type: "custom_message",
      customType: SUBAGENT_RECOVERY_TYPE,
      timestamp: new Date(2500).toISOString(),
      content: msg.content,
      display: msg.display,
      details: msg.details,
    }];
    assert.deepEqual(selectUnreportedInterrupted([first], branch), []);
  });

  it("re-reports an agent that was resumed and interrupted again with a newer timestamp", () => {
    const original = record({ id: "agent_explore_0_a1b2c3d4", type: "Explore", completedAt: 2000 });
    const msg = buildSubagentRecoveryMessage([original], "reload");
    const branch = [{
      type: "custom_message",
      customType: SUBAGENT_RECOVERY_TYPE,
      timestamp: new Date(2500).toISOString(),
      content: msg.content,
      display: true,
      details: msg.details,
    }];

    const interruptedAgain = record({ id: "agent_explore_0_a1b2c3d4", type: "Explore", completedAt: 5000 });
    const second = selectUnreportedInterrupted([interruptedAgain], branch);
    assert.deepEqual(second.map(r => r.id), [original.id]);
  });

  it("reports only newly interrupted agents when older ones were already reported", () => {
    const oldRec = record({ id: "agent_explore_0_a1b2c3d4", type: "Explore", registryIndex: 0, completedAt: 2000 });
    const newRec = record({ id: "agent_plan_1_e5f60708", type: "Plan", registryIndex: 1, completedAt: 4000 });
    const msg = buildSubagentRecoveryMessage([oldRec], "reload");
    const branch = [{
      type: "custom_message",
      customType: SUBAGENT_RECOVERY_TYPE,
      timestamp: new Date(2100).toISOString(),
      content: msg.content,
      display: true,
      details: msg.details,
    }];

    const selected = selectUnreportedInterrupted([oldRec, newRec], branch);
    assert.deepEqual(selected.map(r => r.id), [newRec.id]);
  });

  it("recognizes legacy branch entries with only children string arrays or JSON content", () => {
    const legacyBranch = [
      {
        type: "custom_message",
        customType: SUBAGENT_RECOVERY_TYPE,
        timestamp: new Date(3000).toISOString(),
        content: JSON.stringify({ kind: "interrupted_children", children: [{ agent_id: "agent_explore_0_legacy", type: "Explore", status: "interrupted" }] }),
        display: false,
        details: { kind: "interrupted_children", children: ["agent_explore_0_legacy"] },
      },
      {
        type: "custom_message",
        customType: SUBAGENT_RECOVERY_TYPE,
        timestamp: 4000,
        content: JSON.stringify({ kind: "interrupted_children", children: [{ agent_id: "agent_plan_1_content", type: "Plan", status: "interrupted" }] }),
        display: false,
      },
    ];
    const reported = collectReportedInterruptions(legacyBranch);
    assert.equal(reported.get("agent_explore_0_legacy"), 3000);
    assert.equal(reported.get("agent_plan_1_content"), 4000);
  });
});

describe("subagent recovery card renderer", () => {
  it("renders compact collapsed summary and full expanded details with reload tag", () => {
    const records = [
      record({ id: "agent_explore_0_a1b2c3d4", type: "Explore", registryIndex: 0, description: "Inspect \x1b[31mreload\x1b[0m flow" }),
      record({ id: "agent_plan_1_e5f60708", type: "Plan", registryIndex: 1, description: "Design notice" }),
      record({ id: "agent_general_purpose_2_99aabbcc", type: "general-purpose", registryIndex: 2, description: "Audit messages" }),
      record({ id: "agent_explore_3_11223344", type: "Explore", registryIndex: 3, description: "Check tests" }),
    ];
    const built = buildSubagentRecoveryMessage(records, "reload");
    const msg: SubagentRecoveryMessage = {
      role: "custom",
      customType: built.customType,
      content: built.content,
      display: true,
      details: built.details,
      timestamp: Date.now(),
    };

    const collapsed = renderSubagentRecoveryCard(msg, { expanded: false, outputPad: 1 }, theme);
    assert.ok(collapsed);
    const collapsedText = collapsed.render(100).map(stripTerminalSequences).join("\n");
    assert.match(collapsedText, /subagent/);
    assert.match(collapsedText, /4 subagents/);
    assert.match(collapsedText, /interrupted · reload/);
    assert.match(collapsedText, /explore-0, plan-1, general-purpose-2 \+1 more/);
    assert.doesNotMatch(collapsedText, /agent_explore_3_11223344/);

    const expanded = renderSubagentRecoveryCard(msg, { expanded: true, outputPad: 1 }, theme);
    assert.ok(expanded);
    const expandedLines = expanded.render(100);
    for (const line of expandedLines) assert.ok(visibleWidth(line) <= 100);
    const expandedText = expandedLines.map(stripTerminalSequences).join("\n");
    assert.match(expandedText, /explore-0 \(agent_explore_0_a1b2c3d4\) · Inspect reload flow/);
    assert.match(expandedText, /explore-3 \(agent_explore_3_11223344\) · Check tests/);
    assert.match(expandedText, /Resume with subagent_run\(resume\)/);
    assert.doesNotMatch(expandedLines.join("\n"), /\x1b\[31m/);
  });

  it("renders legacy subagent_recovery entries safely and returns undefined for empty data", () => {
    const legacy: SubagentRecoveryMessage = {
      role: "custom",
      customType: SUBAGENT_RECOVERY_TYPE,
      content: JSON.stringify({ kind: "interrupted_children", children: [{ agent_id: "agent_explore_0_old", type: "Explore", status: "interrupted" }] }),
      display: true,
      details: { kind: "interrupted_children", children: ["agent_explore_0_old"] },
      timestamp: Date.now(),
    };
    const card = renderSubagentRecoveryCard(legacy, { expanded: true, outputPad: 1 }, theme);
    assert.ok(card);
    const text = card.render(80).map(stripTerminalSequences).join("\n");
    assert.match(text, /1 subagent\s+interrupted/);
    assert.match(text, /Explore \(agent_explore_0_old\)/);
    assert.doesNotMatch(text, /reload/);

    const empty: SubagentRecoveryMessage = {
      role: "custom",
      customType: SUBAGENT_RECOVERY_TYPE,
      content: "not-json",
      display: true,
      details: undefined,
      timestamp: Date.now(),
    };
    assert.equal(renderSubagentRecoveryCard(empty, { expanded: false, outputPad: 1 }, theme), undefined);
  });
});
