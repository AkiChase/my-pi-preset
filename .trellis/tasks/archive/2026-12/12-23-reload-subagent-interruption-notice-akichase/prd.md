# 隐式上下文消息可见化与 Reload 中断 subagent 提示

## Goal

让关键的仅模型可见（`display: false`）上下文注入对用户透明：
1. 将主会话的 `subagent_recovery` 改为 `display: true` + 统一卡片渲染，并基于当前分支去重，解决 `/reload` 和重启 `--resume` 中断 subagent 时用户无感知的问题。
2. 同步将 `project-memory-startup`、`trellis-task-state`、`session-cd:changed` 三类低频、高价值的系统上下文注入改为 `display: true` + **默认 1 行折叠卡片**（点击或 `Ctrl+O` 展开原文），做到信息透明但不刷屏。

## Scope

### 1. `subagent_recovery`（`extensions/agent-tasks/`）
- 主会话 `session_start` 发出的 `subagent_recovery` 改为 `display: true`，并注册 `registerMessageRenderer("subagent_recovery", ...)`。
- 基于当前会话分支（`ctx.sessionManager.getBranch()`）按 `(agent_id, interruptedAt)` 去重：连续 `/reload` 不重复刷屏；`resume` 后再次中断会因更新的 `updatedAt` 正常再次报告。
- 默认收起显示标题行 + 1 行精简摘要（列出被中断 subagent 标识与 `resume` 提示），展开后显示逐条详情（`resumeKey`、`agent_id`、`description`）。
- 区分 `event.reason === "reload"`（显示 `reload` 副标签）与普通重启恢复；兼容历史会话中旧格式的 `subagent_recovery`。

### 2. `project-memory-startup`（`extensions/memory.ts`）
- `before_agent_start` 首次注入的 `project-memory-startup` 改为 `display: true`，并注册 `registerMessageRenderer("project-memory-startup", ...)`。
- **默认收起严格 1 行**：仅展示状态与统计（如 `memory  startup snapshot  6 facts · 3 topics` 或 `unavailable`），不显示正文；点击/`Ctrl+O` 展开查看实际注入给模型的快照内容。
- 保持原有 `hasStartup` 幂等逻辑与跳过（disabled memory 仅 `appendEntry`）行为不变。

### 3. `trellis-task-state`（`extensions/trellis/index.ts`）
- `before_agent_start` 注入的 `trellis-task-state` 改为 `display: true`，并注册 `registerMessageRenderer("trellis-task-state", ...)`。
- **默认收起严格 1 行**：
  - 首次启动包（含 `overview`/`workflow`）：显示 `trellis  startup context  <当前任务或 no active task>`。
  - 增量状态变化（仅 `state`）：显示 `trellis  task state  <task · status>`（或错误诊断状态）。
- 点击/`Ctrl+O` 展开查看完整注入文本；保持原有 `latestTrellisState` 去重逻辑与模型文本不变。

### 4. `session-cd:changed`（`extensions/session-cd/prompt-cache.ts`）
- `before_agent_start` 在目录变更时发出的 `session-cd:changed` 改为 `display: true`，并注册 `registerMessageRenderer("session-cd:changed", ...)`。
- **默认收起严格 1 行**：显示目录变更摘要与缓存策略（如 `session-cd  from → to  cache preserved` 或 `system refreshed`）；点击/`Ctrl+O` 展开查看完整切换说明。

## Out of Scope

- **`background-task-reminder`**：保持 `display: false`（周期性发给模型的提醒，用户在状态栏/任务面板已可见，避免聊天流刷屏；保留 `reminder-sdk.test.ts` 的 `display === false` 契约）。
- **`workflow-result` / `parent-delivery`**：已有独立 `registerEntryRenderer` 卡片给用户看，无需改动。
- **子代理内部消息**（`agent-startup`、子会话 `subagent_recovery`、`nested-tools`）：仅在子会话内部流转，保持 `display: false`。
- **TUI `/reload` 前置拦截**与**跨 reload 保活 subagent**：不在本任务范围。
- **持久化 schema 变更**：不修改 `subagent-registry.json` 格式。

## Acceptance Criteria

- [x] 四类消息均复用 [`createNotificationCard`](../../../extensions/beautify/notification-card.ts)，所有外部文本经 ANSI/控制序列清洗，窄宽安全，支持点击/`Ctrl+O` 展开与收起。
- [x] `project-memory-startup`、`trellis-task-state`、`session-cd:changed` 默认收起状态严格只渲染 1 行标题栏（零正文噪音），展开后完整可见；`subagent_recovery` 默认收起为 1 行标题 + 1 行精简摘要，展开后列出全部明细。
- [x] `subagent_recovery` 具备分支级 `(agent_id, interruptedAt)` 去重：连续 `/reload` 不重复追加；`resume` 后二次中断会再次报告；兼容历史旧格式记录。
- [x] 四类消息发给模型的 `content` 语义与原有触发/去重/缓存行为保持兼容（`session-cd` 测试中 `display` 断言同步更新为 `true`）。
- [x] 不影响其他 `display: false` 消息（如 `background-task-reminder`）的既有测试与行为。
- [x] 新增覆盖四类渲染器与 `subagent_recovery` 分支去重的离线单元测试，受影响套件（含自然退出）与 `pnpm check` 全部通过。

## Verification Record

- **环境**：隔离临时 `PI_CODING_AGENT_DIR` + 现有链接 SDK（`/Users/jyxc-dz-0101322/.pi/agent/install/releases/1.10.0/node_modules`）。
- **阶段 1 首次运行**：`node --test extensions/agent-tasks/__tests__/recovery-notice.test.ts extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/task-ui/__tests__/sdk-runtime.test.ts && pnpm typecheck`
  - 首次 `recovery-notice.test.ts` 失败 1 项（测试正则写了 `Explore_0`，实际 `resumeKey("Explore", 0)` 为 `explore-0`）；二次 `pnpm typecheck` 失败（`CustomMessage` 非 `@earendil-works/pi-coding-agent` 公开导出，改用 `Parameters<MessageRenderer<SubagentRecoveryDetails>>[0]`）。
  - 修复后重跑：16/16 PASS，`pnpm typecheck` exit 0。Commit: `2488346`。
- **阶段 2 首次全量 `pnpm check`**：1967/1972 PASS，5 项 FAIL（均位于 `extensions/agent-tasks/__tests__/notification-card.test.ts`）。
  - 根因：该测试夹具的 fake `registerMessageRenderer` 忽略第一个 `type` 参数直接覆盖单一 `renderer` 变量，新增 `subagent_recovery` renderer 覆盖了 `subagent-notification`。
  - 修复：将该夹具改为按 `type` 存入 `Map` 并取 `"subagent-notification"`。
- **阶段 2 最终验证**：
  - 自然退出聚焦测试：`node --test extensions/agent-tasks/__tests__/notification-card.test.ts extensions/agent-tasks/__tests__/recovery-notice.test.ts extensions/memory/__tests__/render.test.ts extensions/session-cd/__tests__/prompt-cache.test.ts extensions/trellis/__tests__/state-renderer.test.mjs` → PASS（exit 0）
  - 全量检查：`pnpm check`（`tsc -p tsconfig.json` + 全部测试套件）→ 1972/1972 PASS（exit 0）。Commit: `636b60c`。
  - 卡片标题打磨（去重 `interrupted`、长任务名移入 `summary` 避免截断）：`node --test extensions/agent-tasks/__tests__/recovery-notice.test.ts extensions/trellis/__tests__/state-renderer.test.mjs && pnpm typecheck` → 8/8 PASS + typecheck exit 0。Commit: `fd35af2`。
  - `git diff --check` → exit 0
- **未运行限制**：未在真实终端 TUI 中交互式启动 Pi 验证实际视觉渲染（均为离线单元/组件与 SDK 集成测试）。

## Execution Plan & Checkpoint

- **执行方式**：主会话直接实现与自检，分阶段可独立验证（详见 [`design.md`](./design.md)）：
  - 阶段 1：`subagent_recovery` 渲染器 + 分支去重 + 单元测试
  - 阶段 2：`project-memory-startup`、`trellis-task-state`、`session-cd:changed` 1 行折叠卡片渲染器 + 单元测试
- **验证命令**（隔离 `PI_CODING_AGENT_DIR` + 现有链接 SDK）：
  - `node --test extensions/agent-tasks/__tests__/recovery-notice.test.ts extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/memory/__tests__/*.test.ts extensions/session-cd/__tests__/*.test.ts`
  - `node --test extensions/trellis/__tests__/*.test.mjs`
  - `pnpm check`
- **提交检查点**：每个验证通过的阶段按范围提交本地 commit（除非用户明确要求不提交）。
