# 子 Agent 完成通知迁移到统一通知卡片，并统一子 Agent 统计写法

## Goal

子 Agent 完成通知（`subagent-notification`）仍是旧的手工 `Text` 拼接样式，统计行 `↻26 · 27 tool uses · 442.8k token · 404.8s` 也只在 agent-tasks 内部使用，跟项目其他卡片（工具卡片、process/monitor 通知、`subagent_message`、task-ui 详情）不一致。本任务做两件事：把通知迁到共享 `createNotificationCard`；把 agent-tasks 所有展示面的统计写法统一成 task-ui 的词汇。

## Background / Confirmed Facts

- 旧通知渲染器：`extensions/agent-tasks/src/index.ts:525`（`registerMessageRenderer("subagent-notification")` / `renderOne()`），返回 `new Text(...)`，没有卡片背景和统一标题。
- 统一卡片：`extensions/beautify/notification-card.ts` 的 `createNotificationCard()`；已在用的同类调用有 `extensions/process-tasks/notification-renderer.ts`、`extensions/agent-tasks/src/parent-delivery.ts:80`、`extensions/trellis/lib/initialization/diagnostic-report.ts:42`。工具卡片标题只放简短统计（`tool-card.ts:111`，如 `execution 2.4s`）。
- 统计格式化函数：`extensions/agent-tasks/src/activity.ts:24-44`。`formatTokens` 输出 `442.8k token`（单数）；`formatTurns` 输出 `↻26` / `↻26≤50`；`formatMs` 输出 `404.8s`；`formatDuration(start, end)` 基于 `formatMs`。
- 参照写法：task-ui 详情 `extensions/task-ui/detail-view.ts:75-76`（`26/50 turns`、`27 tool uses`），耗时 `1m12s`（`task-ui/presentation.ts:44`）；agent-tasks 内已有 `workflow/progress.ts:373` 的 `formatDuration(ms)`（`340ms` / `9s` / `1m02s`），workflow 卡片也在用。
- 用到这些函数的 agent-tasks 展示面（都在 `src/index.ts`）：
  - `subagent_run` 卡片 body 统计行 `stats()`（`:307-319`），覆盖 running/background/completed/stopped/error，completed 额外拼 `runtime ${formatMs}`（`:333`）
  - 完成通知 `renderOne()`（`:543-550`）和多 Agent 汇总行（`:582`）
  - 面向模型的文本：前台结果 `Agent completed in … (N tool uses, …)`（`:1967-1974`），`agent_manage` 输出 `formatRetrievedAgent` / `stateLine`（`:2455-2525`）。这些改格式化函数时会跟着变，只是措辞变化。
- 原来提到的 widget 已经不在 agent-tasks 里渲染统计，现在由 task-ui 负责，本来就用 task-ui 写法。`index.ts:914`、`agent-runner.ts:336` 里关于 `↻3≤20` 的注释已过时。
- 恢复描述：description 已在 `agent-manager.ts:732` 写进持久化注册表（`PersistentAgentEntry.description`）；但 `hydratePersistentAgents()`（`agent-manager.ts:1576`）忽略它，固定写成 `Recovered ${entry.type} subagent`。
- `NotificationDetails`（`src/types.ts:256`）没有 Agent 类型字段。

## Requirements

- R1 统一统计写法（agent-tasks 共享格式化函数）：
  - 轮次：`26 turns`；有上限时 `26/50 turns`；1 时用单数 `1 turn`
  - token：`442.8k tokens` / `1.2M tokens` / `512 tokens`
  - 工具调用：`27 tool uses` / `1 tool use`（不变）
  - 耗时：`340ms` / `9s` / `6m45s`，复用 `workflow/progress.ts` 的 `formatDuration(ms)` 规则
  - 费用：`~$0.42`（不变，仍受 `showCost` 控制）
- R2 `subagent_run` 卡片 body：统计行改用 R1 写法；completed 行的 `runtime 404.8s` 改成 `runtime 6m45s`。`⎿ Target: …` 行结构不变。
- R3 完成通知改用 `createNotificationCard`：
  - 标题：`subagent  <描述>  <状态> · <耗时>`
  - 状态 marker 色调：`completed` success，`completed (steered)` warning，`error`/`stopped`/`aborted` error
  - body：第一行 muted `<agent 类型> · <轮次> · <工具调用> · <token> [· 费用]`；然后是结果预览，折叠时 3 个物理行加 `… (N more lines, expand)`，展开时显示全部；有 `outputFile` 时追加 `transcript: <path>`
  - 移除 `⎿` 和手工 `✓/✗`
  - `NotificationDetails` 新增可选 `type`，由 `buildNotificationDetails` 填入 `record.type`；旧持久化消息没有 `type` 时，body 第一行省略类型
- R4 多 Agent 合并通知（用户已选方案 A）：每个 Agent 一张独立卡片纵向堆叠；`showCost` 开启且多于 1 个 Agent 时，顶部保留汇总行 `N agents · <token> · <cost>`。
- R5 恢复描述：`hydratePersistentAgents()` 优先用 `entry.description`，缺失时才回退 `Recovered ${entry.type} subagent`。
- R6 外部文本（描述、结果、路径）沿用现有清洗规则，不能带入终端控制序列。
- R7 更新过时注释（`index.ts:914`、`agent-runner.ts:336`、`index.ts:2139`），使其与新写法一致。

## Acceptance Criteria

- AC1：单个 completed 通知渲染出卡片背景；标题为 `subagent  <描述>  completed · <耗时>`，第二行为统计行，后接最多 3 行预览和省略提示。
- AC2：展开时显示完整预览和 transcript 行。
- AC3：error/stopped/aborted 的 marker 用 error 色调，steered 用 warning。
- AC4：`showCost` 关闭时任何展示面都不出现费用；开启时出现。
- AC5：恢复的 Agent 显示原始描述；注册表没有描述时显示 `Recovered <type> subagent`。
- AC6：agent-tasks 源码和渲染输出中不再出现 `↻` 和 `k token`/`M token` 单数写法；`subagent_run` 卡片的 running/background/completed/stopped/error 统计行使用 R1 写法。
- AC7：多 Agent 通知渲染为多张卡片；开启费用时顶部有汇总行。
- AC8：`pnpm run typecheck` 和 `pnpm test` 通过；已更新的测试（`extensions/beautify/__tests__/registered-agent.test.ts:110,195` 等）和新增渲染测试覆盖 AC1–AC7。

## Out of Scope

- `subagent_run` 卡片 body 里 `⎿ Target: …` 行的结构重设计；workflow 卡片的 `⎿` 日志符号。
- task-ui、process-tasks、cache-stats、status-bar 各自的格式化函数（它们本身已是参照写法或跟本任务无关）。
- 通知投递、合并批次策略、注册表格式。
- 共享卡片组件里 `1 more lines` 的单复数问题（`beautify/tool-card.ts`、`notification-card.ts` 共用，另开任务处理）。
