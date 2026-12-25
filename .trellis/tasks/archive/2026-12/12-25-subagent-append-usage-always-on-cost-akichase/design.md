# Design: 子 Agent 用量通过 `pi.appendUsage()` 实时上报与常驻费用显示

## 架构与数据流

### 现有链路（待替换）

```
child session message_end (AssistantMessage)
  └─ agent-runner.ts: 提取 LifetimeUsage (丢弃 provider/model 与 cost 分项)
       └─ agent-manager.ts: 累加 record.lifetimeUsage + 调用 onUsage(record, lifetimeUsage)
            └─ index.ts: if (active() && reportUsage) pendingUsage.add(usage)
                 └─ 下一次 subagent_*/agent_manage toolResult: usage = pendingUsage.drain()
```

问题：依赖下一次工具调用才能入账；后台子 Agent 易漏记；缺少 `provider`/`model` 与 `cost` 分项；且默认关闭。

### 目标链路

```
child session message_end (AssistantMessage)
  └─ agent-runner.ts: 提取 LifetimeUsage + 可选归属元数据 (provider, model, rawUsage)
       └─ agent-manager.ts:
            ├─ 更新 record.latestRequestUsage (仅 LifetimeUsage，保持冻结快照契约不变)
            ├─ 累加 record.lifetimeUsage (仅 LifetimeUsage)
            └─ 调用 onUsage(record, lifetimeUsage, attribution)
                 └─ index.ts: if (active()) safely(() => appendSubagentUsage(pi, record, lifetimeUsage, attribution))
                      └─ pi.appendUsage({ kind: "subagent", provider, model, usage, note: record.type })
```

## 关键接口设计

### 1. 用量归属元数据（`extensions/agent-tasks/src/usage.ts`）

保留 `LifetimeUsage`、`getLifetimeTotal`、`getLifetimeCost`、`addUsage`、`ReportedUsage`、`toReportedUsage`（`subagents:completed` / `subagents:failed` 事件仍使用 `toReportedUsage`），移除 `PendingUsagePool`。

新增轻量类型与构造辅助函数：

```ts
export interface AssistantUsageMeta {
  readonly provider?: string;
  readonly model?: string;
  /** Complete pi Usage from AssistantMessage, preserving per-kind cost breakdown. */
  readonly usage?: ReportedUsage;
}

export function buildUsageRecord(
  u: LifetimeUsage,
  meta?: AssistantUsageMeta,
  fallback?: { model?: string; note?: string },
): { kind: "subagent"; provider: string; model: string; usage: ReportedUsage; note?: string } | undefined
```

规则：
- 若 `meta?.usage` 存在且字段齐全（`input`/`output`/`cacheRead`/`cacheWrite` 与 `cost.total` 不全为 0），保留其完整数值与 `cost` 分项（`input`/`output`/`cacheRead`/`cacheWrite`/`total`），避免丢失 provider 上报的分项费用；若全为 0 则返回 `undefined`。
- 若测试桩仅传入 `LifetimeUsage` 而无 `meta.usage`，回退调用 `toReportedUsage(u)`；若返回 `undefined`（全零），跳过上报。
- `provider` / `model` 解析优先级：
  1. `meta?.provider` 与 `meta?.model`（来自真实 `AssistantMessage`）。
  2. 回退拆解 `fallback?.model`（如 `"provider/model-id"` 格式拆为 `provider` 与 `model`；无 `/` 时 `provider = "unknown"`、`model = fallback.model`）。
  3. 仍缺失时回退 `"unknown"`。
- `note`：使用 `record.type`（如 `"Explore"`、`"general-purpose"`、`"trellis-research"`），与 Pi 官方 `docs/extensions.md` 中 `pi.appendUsage` 示例保持一致。

### 2. Runner 与 Manager 透传（`agent-runner.ts`、`agent-manager.ts`）

- `agent-runner.ts`：在 `runAgent` 和 `resumeAgent` 的 `message_end` 监听中（两处）：
  - `onAssistantUsage?: (usage: LifetimeUsage, meta?: AssistantUsageMeta) => void;`
  - 读取 `event.message` 的 `provider`、`model`、`usage`，规范化构造 `meta` 并作为第二个可选参数传出。
  - 兼容仅接受单参数的调用方与测试替身。
- `agent-manager.ts`：
  - `OnAgentUsage = (record: AgentRecord, usage: LifetimeUsage, meta?: AssistantUsageMeta) => void;`
  - 在 `spawn` 与 `resumeRun` 两处 `onAssistantUsage` 回调中：
    - `record.latestRequestUsage` 与 `record.lifetimeUsage` 仍只接收纯 `LifetimeUsage`（保持 `Agent Usage Display Contract` 冻结对象形状完全一致）。
    - `this.onUsage?.(record, usage, meta)` 透传 `meta`。
  - **去重保证**：
    - `index.ts` 在子会话内由 `if (inChildSessionContext()) return;` 直接跳过初始化，子会话不会调用 `pi.appendUsage`。
    - 顶层、嵌套、workflow、`trellis_dispatch` 子 Agent 共享同一个根 `AgentManager`。
    - `nested-tools.ts` 里的 `options.onAssistantUsage` 仅向祖先 `record.lifetimeUsage` 累加用于展示，不会触发 `this.onUsage`。因此每条子 Agent 助手消息在根 `AgentManager` 恰好触发一次 `this.onUsage` -> 一次 `pi.appendUsage`。

### 3. `index.ts` 与 `settings.ts` 清理

- **`settings.ts`**：
  - 从 `SubagentsSettings`、`SettingsAppliers`、`sanitize()`、`applySettings()` 中移除 `reportUsage` 与 `showCost`。
  - 旧配置文件中已有的 `reportUsage`/`showCost` 键由 `sanitize()` 自然忽略。
- **`index.ts`**：
  - 删除 `reportUsage`、`isReportUsageEnabled`、`setReportUsage`、`showCost`、`isShowCostEnabled`、`setShowCost`、`pendingUsage`。
  - 在 `AgentManager` 的 `onUsage` 回调中：
    ```ts
    if (!active()) return;
    const entry = buildUsageRecord(usage, meta, { model: record.model, note: record.type });
    if (entry) safely(() => pi.appendUsage?.(entry));
    ```
    注：使用 `pi.appendUsage?.(entry)` + `safely(...)` 既符合“隔离可选宿主 sink 异常”的规范，也能在未提供 `appendUsage` 的极简测试替身下安全退化，同时真实宿主和专门测试会断言 `pi.appendUsage` 被准确调用。
  - 移除 `withUsageReporting` 与 `registerToolReportingUsage` 中的 usage 附加逻辑；保留 `own(...)` 与 `assertActive()` 生命周期包装（例如改名为 `withActiveOwnership` 或直接内联），确保不破坏 `drainAuxiliary()` 语义。
  - 保留 `options.onManagementResult` 中 `agent_manage wait` 附加 `held messages` 的逻辑，仅移除 `pendingUsage.drain()`。
  - 所有原 `if (showCost)` 门控（`formatTaskNotification`、`renderSubagentResultBody`、`renderSubagentNotification`、分组汇总卡片、前台完成文本、`formatRetrievedAgent`、`stateLine`）全部改为无条件展示（当 `cost > 0` 时格式化显示，`cost === 0` 时 `formatCost` 返回空串自动省略）。
  - 从 `currentSettingsSnapshot()` 与 `/agents-config` 的 `buildItems()` / `applyValue()` 中移除 `reportUsage` 与 `showCost`。
- **`types.ts`**：更新 `AgentDetails.cost` 注释，移除对 `showCost` 设置的引用。

### 4. 风险与边界处理

- **重复计费风险**：移除 `withUsageReporting` 和 `onManagementResult` 中的 `usage` 附加后，所有子 Agent 费用只走 `pi.appendUsage()` 单一通道，杜绝 `toolResult.usage` + `UsageEntry` 双计。
- **扩展关闭后迟到回调**：`onUsage` 入口检查 `if (!active()) return;`；`AgentManager.dispose()` 清空 `this.onUsage`，防止已关闭会话收到迟到 `appendUsage`。
- **无计价模型 / 全零用量**：`buildUsageRecord` 对全零用量返回 `undefined`；有 token 但 `cost.total === 0` 的模型仍记录 token 到 `UsageEntry`（`cost.total = 0`），而 UI 展示 `formatCost(0)` 返回 `""` 自动隐藏费用文字。
- **Spec 一致性**：`.trellis/spec/development/index.md` 中 `Agent Usage Display Contract` 保持不变（`latestRequestUsage` / `cumulativeUsage` 契约完全不受影响）。

## 受影响文件清单

| 文件 | 改动说明 |
| --- | --- |
| `extensions/agent-tasks/src/usage.ts` | 移除 `PendingUsagePool`；新增 `AssistantUsageMeta` 与 `buildUsageRecord()` |
| `extensions/agent-tasks/src/agent-runner.ts` | `message_end` 透传 `provider`/`model`/`usage` 到 `onAssistantUsage` |
| `extensions/agent-tasks/src/agent-manager.ts` | `OnAgentUsage` 透传 `meta`（fresh 与 resume 两处） |
| `extensions/agent-tasks/src/settings.ts` | 移除 `reportUsage` 与 `showCost` 字段、校验与应用逻辑 |
| `extensions/agent-tasks/src/index.ts` | 改用 `pi.appendUsage()` 实时上报；移除两个开关与 `toolResult.usage` 附加；常驻费用展示 |
| `extensions/agent-tasks/src/types.ts` | 清理 `showCost` 注释 |
| `extensions/agent-tasks/__tests__/tool-waits.test.ts` | 更新原 `reportUsage` 用例，改为验证 `pi.appendUsage` 实时上报、无 `toolResult.usage`、关闭后不再上报 |
| `extensions/agent-tasks/__tests__/notification-card.test.ts` | 更新原 `showCost` 用例，验证默认即展示费用、零费用隐藏、旧配置键被忽略 |
| `extensions/agent-tasks/__tests__/runner-cancellation.test.ts` | 更新 `PendingUsagePool` 引用，验证 `buildUsageRecord` 与完整 `provider`/`model`/`cost` 透传 |
| `extensions/__tests__/status-bar.test.ts`（或 `agent-tasks` 专项测试） | 验证 `pi.appendUsage()` 写入的 `subagent` `UsageEntry` 被 `status-bar` / Pi `AgentSession` 正确统计 |
| `docs/extensions/task-composition.md` | 说明子 Agent 费用默认显示并实时计入主会话（不含迁移历史） |
