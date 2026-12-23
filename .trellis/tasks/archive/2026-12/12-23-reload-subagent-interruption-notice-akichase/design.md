# Design: 隐式上下文消息可见化与 Reload 中断 subagent 提示

## 1. 统一设计原则：透明但不刷屏

四类消息全部复用 [`extensions/beautify/notification-card.ts`](../../../extensions/beautify/notification-card.ts) 的 `createNotificationCard`，保持全预设一致的卡片框架、配色、宽度裁剪与点击/`Ctrl+O` 折叠交互：

- **默认极简**：
  - 常规上下文注入（`memory`、`trellis`、`session-cd`）默认收起时**严格只有 1 行标题栏**（0 行正文），点开或按 `Ctrl+O` 才展开完整注入文本。
  - 异常中断提醒（`subagent_recovery`）默认收起时为 **1 行标题栏 + 1 行精简摘要**，确保用户一眼看到哪些 subagent 被中断以及怎么恢复，点开看逐条明细。
- **无副作用**：所有 renderer 均为纯函数，无文件 I/O，对所有外部字符串先剥离 ANSI / 控制字符，面对历史旧格式或畸形 `details` 安全降级，不抛异常。
- **不破坏模型契约**：四类消息的 `content` 仍按原格式送入模型上下文，且均使用 `triggerTurn: false`（或 `before_agent_start` 返回消息），不额外触发模型轮次。

---

## 2. 逐项渲染效果预览

### 2.1 `subagent_recovery`（`extensions/agent-tasks/`）

**默认收起**（1 行标题 + 1 行摘要）：
```text
  subagent  2 interrupted  interrupted  reload
  Explore_0, Plan_1 · resume to continue (click or ctrl+o for details)
```
（多于 3 个时：`Explore_0, Plan_1, general-purpose_2 +1 more · resume to continue`；非 reload 恢复时省略 `reload` 副标签。）

**展开后**：
```text
  subagent  2 interrupted  interrupted  reload
  Explore_0 (agent_explore_0_a1b2c3d4) · Inspect reload lifecycle
  Plan_1 (agent_plan_1_e5f60708) · Design recovery notice
  Resume with subagent_run(resume) or @agent:resume:<key>.
```

### 2.2 `project-memory-startup`（`extensions/memory.ts`）

**默认收起**（严格 1 行）：
```text
  memory  startup snapshot  loaded  6 facts · 3 topics
```
（若不可用：`memory  startup snapshot  unavailable`，tone 为 `warning`。）

**展开后**：
```text
  memory  startup snapshot  loaded  6 facts · 3 topics
  # Project memory startup snapshot
  Captured once for this branch; not a live directory...
  Topics (3): docs/conventions (3); work-journal (2); agents/models (1)
  - [mem_7e3ea545] ...
```

### 2.3 `trellis-task-state`（`extensions/trellis/index.ts`）

**默认收起**（严格 1 行）：
- 首次启动（无活跃任务）：
  ```text
    trellis  startup context  no active task
  ```
- 首次启动（有活跃任务）：
  ```text
    trellis  startup context  12-23-reload-subagent-interruption-notice · planning
  ```
- 后续任务/阶段变化：
  ```text
    trellis  task state  12-23-reload-subagent-interruption-notice · in_progress
  ```
- 诊断错误：
  ```text
    trellis  task state  error
  ```

**展开后**：展示实际注入给模型的 `<session-overview>` / `<trellis-workflow>` / `<trellis-task-state>` 文本。

### 2.4 `session-cd:changed`（`extensions/session-cd/prompt-cache.ts`）

**默认收起**（严格 1 行）：
```text
  session-cd  my-pi-preset → feat-worktree  cache preserved
```
（跨项目/大变动触发 system prompt 刷新时，marker 为 `system refreshed`。）

**展开后**：展示实际发给模型的完整路径切换说明（含完整 `fromCwd` / `toCwd` 与刷新原因）。

---

## 3. 各模块技术细节

### 3.1 `subagent_recovery` 分支去重（`extensions/agent-tasks/src/recovery-notice.ts`）

- **结构**：
  ```ts
  export interface SubagentRecoveryItem {
    readonly agent_id: string;
    readonly type: string;
    readonly resumeKey?: string;
    readonly description?: string;
    readonly interruptedAt?: number; // 来自 AgentRecord.completedAt (entry.updatedAt)
  }

  export interface SubagentRecoveryDetails {
    readonly kind: "interrupted_children";
    readonly children: readonly string[]; // 向后兼容旧格式
    readonly reason?: "reload" | "restart";
    readonly items?: readonly SubagentRecoveryItem[];
  }
  ```
- **去重逻辑**：
  - `collectReportedInterruptions(branch)` 扫描当前分支所有 `entry.type === "custom_message" && entry.customType === "subagent_recovery"`，按 `agent_id` 记录已报告的最大 `interruptedAt`（旧格式无 `items` 时回退到 `entry.timestamp`）。
  - `selectUnreportedInterrupted(records, branch)` 仅保留 `status === "interrupted"` 且 `!reported.has(id) || reported.get(id)! < (record.completedAt ?? 0)` 的顶层 subagent。
  - 若过滤后为空，不发送新消息；否则发送 `display: true` 的 `subagent_recovery`（`content` 保留原 JSON 契约，`event.reason === "reload"` 时附带 `reason: "reload"`）。
- **边界情况**：
  - 连续 `/reload`（未 resume）→ 过滤后为空 → **不刷屏**。
  - `resume` 后再次运行并再次 `/reload` → 新的 `updatedAt` 严格更大 → **重新报告**。
  - 历史旧会话已有的 `display: false` `subagent_recovery` → 仍能被识别去重，且旧格式渲染安全降级。

### 3.2 `project-memory-startup`（`extensions/memory.ts`）

- 发送侧：`return { message: { customType: MEMORY_STARTUP, content, display: true, details: startupDetails(...) } }`。
- 渲染侧：在 `memory.ts` 注册 `pi.registerMessageRenderer(MEMORY_STARTUP, ...)`：
  - 从 `details.outcome` 判断 `"provided"`（`loaded` / `muted`）或 `"unavailable"`（`unavailable` / `warning`）。
  - 从 `content` 轻量解析统计（例如 `Topics (N):` 和 `- [mem_` 条数，无文件 I/O），拼接为 `statistics`；无统计时省略。
  - `!expanded` 返回空组件（0 行正文）；`expanded` 用 `wrap` 渲染清洗后的 `content`。

### 3.3 `trellis-task-state`（`extensions/trellis/index.ts`）

- 发送侧：`stateMessage(...)` 将 `display: false` 改为 `display: true`。
- 渲染侧：在 `extensions/trellis/index.ts`（或拆分到 `extensions/trellis/lib/state-renderer.ts`）注册 `pi.registerMessageRenderer(STATE_MESSAGE_TYPE, ...)`：
  - 从 `details`（`trellisContextDetails` 已有 `parts` 与 `state`）提取：
    - `summary`：若 `parts` 包含 `"overview"` / `"workflow"` 则为 `"startup context"`，否则 `"task state"`。
    - `marker`：从 `details.state` 首行解析（例如 `Active task: ...` + `Status: <status>`，或 `No active task`，或 `Status: task_error` -> `warning`/`error` 色调）。
  - `!expanded` 返回空组件（0 行正文）；`expanded` 渲染清洗后的 `content`。
  - 注意：`extensions/trellis/` 的测试属于纯逻辑 `.mjs` 测试（遵循 `.trellis/spec/testing/index.md`），需保持 `index.ts` 的无副作用导入与现有 fake-pi 测试兼容。

### 3.4 `session-cd:changed`（`extensions/session-cd/prompt-cache.ts`）

- 发送侧：两处 `SESSION_CD_CHANGED` 返回的 `display: false` 改为 `display: true`。
- 渲染侧：在 `registerPromptCachePreservation(pi)` 中注册 `pi.registerMessageRenderer(SESSION_CD_CHANGED, ...)`：
  - 从 `details`（已有 `fromCwd`、`toCwd`、`mode`）取末级目录名（相同时回退到最后两级或短路径）作为 `summary`：`basename(fromCwd) → basename(toCwd)`。
  - `marker`：`details.mode === "reload"` 显示 `system refreshed`（`warning`），否则 `cache preserved`（`muted`）。
  - `!expanded` 返回空组件（0 行正文）；`expanded` 渲染清洗后的 `content`。
- 测试更新：`extensions/session-cd/__tests__/prompt-cache.test.ts` 第 50 行 `display` 断言更新为 `true`，并补充 renderer 测试。

---

## 4. 实现阶段拆分

- **阶段 1（Agent Tasks）**：
  - 新增 `extensions/agent-tasks/src/recovery-notice.ts` 与 `extensions/agent-tasks/__tests__/recovery-notice.test.ts`
  - 更新 `extensions/agent-tasks/src/index.ts`
  - 跑 `agent-tasks` 与 `task-ui` 相关测试验证，提交 commit
- **阶段 2（Memory / Trellis / Session-CD）**：
  - 更新 `extensions/memory.ts` + 补测试
  - 新增 `extensions/trellis/lib/state-renderer.ts`、更新 `extensions/trellis/index.ts` + 补 `.mjs` 测试
  - 更新 `extensions/session-cd/prompt-cache.ts` + 更新/补测试
  - 跑全量受影响测试 + `pnpm check`，提交 commit
