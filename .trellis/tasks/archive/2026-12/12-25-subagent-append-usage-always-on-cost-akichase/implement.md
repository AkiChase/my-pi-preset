# Implement: 子 Agent 用量通过 `pi.appendUsage()` 实时上报与常驻费用显示

## 执行方式

主会话直接实现并自审（未使用子 Agent 分派，启动使用 `task.py start 12-25-subagent-append-usage-always-on-cost-akichase --allow-empty-context`）。

## 实施阶段与提交检查点

### Stage 1 & Stage 2（合并单一可验证提交：`cf6bc8f`）

已完成：
1. [`extensions/agent-tasks/src/usage.ts`](../../../extensions/agent-tasks/src/usage.ts)：移除 `PendingUsagePool`；新增 `AssistantUsageMeta`、`SubagentUsageRecord` 与 `buildUsageRecord()`，保留完整 `provider`、`model`、`usage`（含各分项 `cost`）及 `note`，全零用量返回 `undefined`。
2. [`extensions/agent-tasks/src/agent-runner.ts`](../../../extensions/agent-tasks/src/agent-runner.ts) 与 [`extensions/agent-tasks/src/agent-manager.ts`](../../../extensions/agent-tasks/src/agent-manager.ts)：fresh 与 resume 的 `message_end` 均透传 `AssistantUsageMeta` 到 `OnAgentUsage`，同时保持 `AgentRecord.latestRequestUsage` 与 `AgentRecord.lifetimeUsage` 契约不变。
3. [`extensions/agent-tasks/src/settings.ts`](../../../extensions/agent-tasks/src/settings.ts)、[`extensions/agent-tasks/src/types.ts`](../../../extensions/agent-tasks/src/types.ts)、[`extensions/agent-tasks/src/index.ts`](../../../extensions/agent-tasks/src/index.ts)：
   - 删除 `reportUsage`、`showCost` 开关及其 `/agents-config` 项（旧配置中残留键由 `sanitize()` 静默忽略）。
   - 根 `AgentManager` 的 `onUsage` 回调在 `active()` 守卫下直接通过 `safely(() => pi.appendUsage?.(entry))` 实时上报主会话。
   - 移除 `toolResult.usage` 附加（避免重复计费），保留 `withActiveOwnership`（原 `own()` 生命周期追踪）与 `options.onManagementResult` 中的 `held messages` 逻辑。
   - 所有子 Agent 费用表面（结果卡片、通知卡片、分组汇总、前台结果、`agent_manage` 检索结果、`subagent_message` 状态行、`<estimated_cost_usd>` XML）在 `cost > 0` 时常驻显示。
4. [`docs/extensions/task-composition.md`](../../../docs/extensions/task-composition.md)：补充子 Agent 费用默认展示与 `pi.appendUsage()` 实时入账说明。
5. 测试更新与回归覆盖：
   - [`extensions/agent-tasks/__tests__/notification-card.test.ts`](../../../extensions/agent-tasks/__tests__/notification-card.test.ts)
   - [`extensions/agent-tasks/__tests__/tool-waits.test.ts`](../../../extensions/agent-tasks/__tests__/tool-waits.test.ts)
   - [`extensions/agent-tasks/__tests__/runner-cancellation.test.ts`](../../../extensions/agent-tasks/__tests__/runner-cancellation.test.ts)
   - [`extensions/__tests__/status-bar.test.ts`](../../../extensions/__tests__/status-bar.test.ts)

## 验证记录

所有验证均在隔离 `PI_CODING_AGENT_DIR=$(mktemp -d)` + 已链接 `PI_SDK_DIR` 环境下执行，未修改个人配置或锁文件。

1. **首次类型检查（失败，已修复）**：
   - 命令：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm typecheck`
   - 退出码：2
   - 原因：`AgentRecord` 上模型字段位于 `session?.model?.id` / `executionConfig?.model` / `invocation?.modelId`，而非 `record.model` / `invocation?.model`。
   - 修复：调整 `buildUsageRecord` 回退入参，改用 `record.session?.model`、`record.executionConfig?.model` 与 `record.invocation?.modelId`。
2. **聚焦自然退出测试 + 类型检查（通过）**：
   - 命令：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm typecheck && PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" node --test extensions/agent-tasks/__tests__/notification-card.test.ts extensions/agent-tasks/__tests__/tool-waits.test.ts extensions/agent-tasks/__tests__/runner-cancellation.test.ts extensions/__tests__/status-bar.test.ts`
   - 退出码：0
   - 结果：113/113 PASS（自然退出，无 `--test-force-exit`）。
3. **全量验证与空白检查（通过）**：
   - 命令：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm check && git diff --check`
   - 退出码：0
   - 结果：typecheck 通过，1979/1979 PASS，0 FAIL，`git diff --check` 无告警。
4. **未运行项说明**：
   - 未执行真实在线 provider / tmux 终端交互实测（当前为离线单元测试与真实 SDK `SessionManager` 集成测试）。
