# 修复 subagent 后台完成通知重复延迟送达

## Goal

将 `agent-tasks` 中后台 subagent / group / workflow 完成通知的投递模式从 `followUp` 统一改为 `steer`，对齐全仓其他后台通知（`process-tasks`、`parent-delivery`、`nested-tools`），消除后台完成通知跨多轮积压、在整轮任务结束后才延迟弹出的问题。

## Confirmed Facts

- 全仓 `deliverAs` 盘点：
  - `extensions/process-tasks/types.ts`：`DELIVER_STEER = { deliverAs: "steer", triggerTurn: true }`，后台 bash 与 monitor 终态通知均使用 `steer`。
  - `extensions/agent-tasks/src/parent-delivery.ts:122`、`extensions/agent-tasks/src/nested-tools.ts:201`：子 agent 消息均使用 `steer`。
  - `extensions/agent-tasks/src/index.ts:2464`：CLI `--subagents-workflow-file` 启动的后台 workflow 结果有意使用 `deliverAs: "nextTurn"`（不主动唤醒）。
  - 仅 `extensions/agent-tasks/src/index.ts` 中 3 处后台完成通知使用 `deliverAs: "followUp", triggerTurn: true`：
    1. L690：`emitIndividualNudge`（单个后台 subagent 完成通知）
    2. L746：`groupJoin`（分组后台 subagent 完成通知）
    3. L2160：`notifyWorkflowFinished`（`subagent_workflow` 完成通知）
- Pi 底层 `agent-loop.js` 在当前 turn 所有工具调用完成后、下一次 LLM 请求前拉取 `steeringQueue`，不会中断或跳过同批次工具调用；`followUpQueue` 则会积压到整轮工具循环完全结束才逐条弹出。

## Scope

### In Scope

1. 将 [extensions/agent-tasks/src/index.ts](file:///Users/jyxc-dz-0101322/tools/my-pi-preset/extensions/agent-tasks/src/index.ts) 中上述 3 处后台完成通知的 `deliverAs` 从 `"followUp"` 改为 `"steer"`（保留 `triggerTurn: true`），并同步相关注释。
2. 在 `extensions/agent-tasks/__tests__/` 中补充/更新单元测试，覆盖单个后台 subagent、分组 group join 以及 workflow 完成通知均以 `{ deliverAs: "steer", triggerTurn: true }` 投递。

### Out of Scope

- 不改动 `deliverAs: "nextTurn"`（CLI workflow flag 场景）。
- 不引入 `turn_end` 暂存队列或其他额外生命周期状态（保留现有 `NUDGE_HOLD_MS = 200ms` 窗口与 `canDeliverAgentResult` 逻辑；接受极小概率的同 turn 200ms 竞态）。
- 不改动 `process-tasks`（已统一使用 `steer`）。

## Acceptance Criteria

- [x] 单个后台 subagent 完成通知（`emitIndividualNudge`）使用 `{ deliverAs: "steer", triggerTurn: true }`。
- [x] 分组后台 subagent 完成通知（`groupJoin`）使用 `{ deliverAs: "steer", triggerTurn: true }`。
- [x] `subagent_workflow` 完成通知（`notifyWorkflowFinished`）使用 `{ deliverAs: "steer", triggerTurn: true }`。
- [x] 单元测试覆盖上述 3 条路径的 `deliverAs: "steer"` 与 `triggerTurn: true` 行为。
- [x] `pnpm run typecheck` 与 `extensions/agent-tasks/__tests__/` 测试全部通过。

## Execution & Verification Record

- 修改文件：
  - `extensions/agent-tasks/src/index.ts`：将 `emitIndividualNudge`、`groupJoin`、`notifyWorkflowFinished` 三处完成通知的 `deliverAs` 由 `"followUp"` 改为 `"steer"`（保留 `triggerTurn: true`），同步注释。
  - `extensions/agent-tasks/__tests__/tool-waits.test.ts`：`factory` 捕获 `sendMessage` 的 `options`，新增用例覆盖上述 3 条路径。
- 验证结果（隔离临时 `PI_CODING_AGENT_DIR` + 已链接 `PI_SDK_DIR`，自然退出，无 `--test-force-exit`）：
  - `pnpm run typecheck`：PASS（exit 0）
  - `node --test extensions/agent-tasks/__tests__/tool-waits.test.ts extensions/agent-tasks/__tests__/parent-delivery.test.ts`：PASS（exit 0）
  - `node --test --test-concurrency=4 --test-timeout=30000 "extensions/agent-tasks/__tests__/*.test.ts"`：PASS（366/366，fail 0，exit 0）
  - `git diff --check`：PASS（exit 0）
