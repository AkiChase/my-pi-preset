# PRD: 子 Agent 用量通过 `pi.appendUsage()` 实时上报与常驻费用显示

## 背景与问题

1. 当前 `agent-tasks` 扩展中 `reportUsage` 与 `showCost` 两个设置默认均为 `false`，导致默认情况下：
   - 子 Agent 的 token 与费用不会进入主会话统计，主状态栏、`/cost` 与 `/session` 看不到子 Agent 的扣费。
   - 子 Agent 结果卡片、前台结果、检索结果、状态行与通知卡片默认隐藏预估费用。
2. 即使开启 `reportUsage`，现有实现依赖 `PendingUsagePool` 将子 Agent 用量暂存在内存池中，等待主 Agent 下一次调用 `subagent_*` 或 `agent_manage` 时顺带挂到 `toolResult.usage`：
   - 后台子 Agent 完成后若仅通过 `subagent-notification` 返回且主 Agent 不再调用相关工具，池内费用会被丢弃漏记。
   - 运行期间主状态栏无法实时反映子 Agent 扣费。
   - `toolResult.usage` 无法携带子 Agent 真实的 `provider` / `model`，`/session` 分模型统计无法归属到子 Agent 模型。
3. Pi 1.11.0 已提供原生 `pi.appendUsage(record)` API（写入 `type: "usage"` 的 session entry，不进入 LLM 上下文、不影响上下文窗口占比，且发射 `entry_appended` 事件），`extensions/status-bar.ts` 与 Pi 内置 `/cost`、`/session` 均已原生支持累加该类 entry。

## 目标

1. **移除 `reportUsage` 与 `showCost` 开关**：
   - 从 `SubagentsSettings`、设置读取/应用/持久化、`/agents-config` 设置面板中彻底移除这两个选项（旧配置文件中残留的未知键继续由 `sanitize()` 静默忽略，不报错）。
   - 所有子 Agent 费用展示表面（工具结果卡片、通知卡片、分组汇总、前台结果、`agent_manage` 检索结果、`subagent_message` 状态行、`<estimated_cost_usd>` XML）始终在存在正费用（`cost > 0`）时展示；无计价数据的模型仍自动省略费用。
2. **改用 `pi.appendUsage()` 实时上报主会话用量**：
   - 每次子 Agent（包括顶层、嵌套子 Agent、workflow 子 Agent、`trellis_dispatch` 子 Agent、fresh 与 resume 运行）收到助手 `message_end` 且包含非零用量时，立即通过 `pi.appendUsage()` 写入主会话 `UsageEntry`（`kind: "subagent"`，携带真实 `provider`、`model`、完整 `usage` 与 `note: record.type`）。
   - 移除 `PendingUsagePool` 与向 `toolResult.usage` 挂载用量的逻辑，避免重复计费与后台漏记。
3. **保持现有不变量与契约**：
   - 子 Agent 上下文窗口占比、主会话上下文窗口占比（`getContextUsage`）不受 `appendUsage` 影响。
   - `AgentRecord.latestRequestUsage`、`AgentRecord.lifetimeUsage`、`TaskView.stats`（含 Task Panel 显示）和 `subagents:completed` / `subagents:failed` 事件的 `usage` 契约保持不变。
   - `options.onManagementResult` 中 `agent_manage wait` 附加 `held messages` 的逻辑保持不变。
   - 嵌套子 Agent 的每条助手消息恰好向主会话上报一次，不会重复累加。

## 非目标 / 排除项

- 不修改 `cost-display.json` 币种与汇率逻辑。
- 不修改 `extensions/status-bar.ts` 的展示布局（其 `collectUsage()` 已支持 `entry.type === "usage"`）。
- 不修改 Pi SDK 或新增外部依赖。
- 不做发版、推送或个人环境安装同步。

## 验收标准

1. **设置与开关移除**：
   - `settings.ts`、`index.ts` 及 `/agents-config` 中不再存在 `reportUsage` 与 `showCost` 开关。
   - 配置文件中若含旧字段 `reportUsage: false` / `showCost: false`，加载时静默忽略且不影响费用显示与上报。
2. **常驻费用展示**：
   - 当模型有计价（`cost > 0`）时，通知卡片（单条与分组汇总）、`subagent_run` 结果卡片、前台结果文本、`agent_manage` 输出、`subagent_message` 状态行与 `<task-notification>` XML 均默认显示费用；`cost === 0` 或无计价时不显示。
3. **实时 `pi.appendUsage()` 上报**：
   - 子 Agent 每次收到有效 `message_end` 用量（fresh 与 resume、前台与后台、嵌套与 workflow）后，主扩展立即调用一次 `pi.appendUsage({ kind: "subagent", provider, model, usage, note })`。
   - 完整保留 `usage` 的 `input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens` 与 `cost` 明细（`input`、`output`、`cacheRead`、`cacheWrite`、`total`）。
   - 全零用量或缺失 `usage` 的 `message_end` 不调用 `pi.appendUsage()`。
   - `subagent_run` / `subagent_workflow` / `subagent_message` / `agent_manage` 返回的 `toolResult` 不再附带 `usage` 字段，防止重复计费。
   - 扩展关闭（`!active()`）后不再调用 `pi.appendUsage()`；`pi.appendUsage` 抛错时被安全隔离，不影响子 Agent 执行与清理。
   - 真实 Pi SDK `AgentSession` + `status-bar` 集成验证：`pi.appendUsage()` 写入的 `type: "usage"` entry 能被主会话 `getSessionStats()` 与状态栏 `collectUsage()` 正确计入。
4. **文档与测试**：
   - 更新受影响单元测试并新增 `pi.appendUsage()` 实时上报与边界测试（含自然退出）。
   - 同步更新 `docs/extensions/task-composition.md`（不写迁移历史）。
   - `pnpm check`（含 `typecheck` 与全量测试）在隔离环境下全部通过。

## 授权边界

- 当前处于 Phase 1 规划阶段；须待用户明确批准本方案后，方可执行 `task.py start` 与代码修改。
- 批准实现后，主会话可直接实现并在各阶段验证通过后进行局部提交（除非用户另行指定不提交）；不执行 push、发版或依赖安装。
