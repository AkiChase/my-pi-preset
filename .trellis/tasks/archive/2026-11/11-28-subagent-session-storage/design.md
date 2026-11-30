# 设计：Subagent 会话独立存储与历史页

## 1. 子会话存储位置（agent-tasks）

### 现状

`runAgent()`（`extensions/agent-tasks/src/agent-runner.ts:1062-1077`）自行决定目录：`agentConfig.sessionDir` → `PI_CODING_AGENT_SESSION_DIR` → `settings.sessionDir` → Pi 默认目录，并写入 `parentSession`。根会话注册表定位器 `RootRegistryLocator` 在 `AgentManager.spawn()`（`agent-manager.ts:720-726`）中确定，但没有传给 `runAgent()`。

### 变更

- `subagent-registry.ts` 增加纯函数 `subagentSessionDir(locator)`，返回 `join(dirname(rootSessionFile), basename(rootSessionFile, ".jsonl") + ".subagents")`。与 `registryFile` 同源推导，保证注册表和子会话同在一处。
- `AgentManager.spawn()` 把已确定的 `registryLocator` 放进 `RunOptions`（新增可选字段 `registryLocator`）。嵌套、workflow 子 agent 都经过 `spawn()`，因此共用根会话的定位器。
- `runAgent()` 新建会话时：
  - 目录 = `configuredSessionDir ?? (options.registryLocator ? subagentSessionDir(locator) : defaultSessionDir)`。显式 `sessionDir` 仍优先（R3）。没有定位器只出现在直接调用 `runAgent()` 的程序化场景，保持原回退。
  - 不再传 `parentSession`（R1）。
  - `SessionManager.create(effectiveCwd, dir)` 的 `cwd` 仍为实际工作目录，worktree 隔离不受影响。
  - `SessionManager` 构造时会对目录 `mkdirSync({ recursive: true })`（Pi 1.6.1 `session-manager.js:662-664`），无需额外建目录。
- 恢复路径 `SessionManager.open(resumeSessionFile, ...)` 不变（R4）：旧文件保持原位，`sessionDir` 参数只影响之后的 `/new`、分支，子会话不会走这些入口。
- 无持久化主会话：`spawn()` 已在创建前抛错（R5），不变。

### 兼容

- 旧子会话保持原位置和 `parentSession`，注册表路径不变，恢复正常。
- `/resume` 只读取项目目录第一层 `*.jsonl`（Pi 1.6.1 `session-manager.js:608-617`），`.subagents/` 目录不会被扫描。这是 Pi 行为假设，按 `sdk-compatibility.md` 在测试中用真实 `SessionManager.list/listAll` 断言。

## 2. 已释放会话的对话来源（R8）

`source.ts:217-219` 的读取顺序改为：

```text
record.session            → pager.livePage(...)
record.sessionFile 可读    → pager.transcriptPage(key, sessionFile, ...)
record.outputFile          → pager.transcriptPage(key, outputFile, ...)
否则                       → pager.unavailable()
```

`transcriptPage()` 每行取 `message` 字段，会话文件中只有 `type: "message"` 行带该字段；`entryFromMessage()` 跳过 `system` 角色。`.output` 首行写入的是 prompt，会话文件中 prompt 本身就是第一条 user 消息，因此不会丢失。用 `conversation-paging.test.ts` 加入真实 `SessionManager` 写出的会话文件来断言条目序列，而不是手写 JSONL。

## 3. 历史数据源（agent-tasks → task-ui 契约）

### TaskSource 扩展（`task-ui/types.ts`）

新增两个可选方法，没有实现的 source 不出现在历史页：

```ts
/** Read-only persisted history; never opens, resumes or mutates executions. */
history?(): readonly TaskView[];
historyDetail?(identity: TaskIdentity, request?: TaskDetailRequest): TaskDetail | undefined;
```

`TaskCoordinator`（`coordinator.ts`）增加 `history()`、`historyDetail()`：汇总各 source 的 `history()`，只把 `historyDetail()` 路由给仍在 `history()` 中出现的 identity（与 `detail()` 的路由规则一致）。关闭后返回空。

### agent source 实现（`agent-tasks/src/source.ts`）

- 根定位器：source 已能拿到 manager；新增 `manager.rootRegistryLocator()`（由 `index.ts` 的 `session_start` 处理设置，即 `index.ts:995-1000` 已计算的 locator）。没有定位器 → 空历史。
- `history()`：
  1. `loadSubagentRegistry(locator)` 读取注册表（只读，文件约数 KB）。读取失败 → 空历史，并在历史页显示一行错误提示，而不是抛出。
  2. 排除状态非终态或仍在实际执行/清理中的记录（`manager.isRunSettling()`）。已终态但保留 live session 用于 resume 的记录允许进入历史；不能以 `record.session` 存在为排除条件，否则会离开活动页后消失近 10 分钟，违反 R7。task-ui 再按活动模型当前保留的全部 key 对应 `taskId` 去重，包含折叠后不可见的后代（见第 4 节）。
  3. 每条注册表记录投影为 `TaskView`：`kind: "agent"`，`runId: "history"`，`parentKey` 由 `parentAgentId` 推导，`title` 复用 `resumeKey(type, index)`，`status` 用与活动页相同的映射，`endedAt = updatedAt`，`artifacts` 为 `sessionFile`，`capabilities = { stop: false, details: true }`。
  4. 描述：注册表记录新增可选 `description`（新 agent 在 `allocatePersistentAgent` 时写入 `spawn()` 收到的 description；校验为有界字符串，旧注册表无此字段仍合法）。缺失时读取会话文件头部最多 64 KiB，取第一条 user 消息的首行作为预览；按 `path + size + mtime` 缓存，最多 256 项。缓存属于 source 实例，随 `dispose()` 释放。
- `historyDetail()`：按 `taskId` 在注册表中找到记录，用 `pager.transcriptPage(historyKey, sessionFile, request.conversationPage)` 分页；文件缺失 → `pager.unavailable()`，并在 `text` 中说明路径不可读。
- 只读保证：不调用 `SessionManager`、`hydrate*`、`update*`，不写任何文件。

### 刷新

注册表与会话文件在 Pi 外部也可能变化。历史页不订阅文件变化：进入历史页时和面板每次刷新（已有的 source revision / 定时刷新）时调用 `history()`；读取在 refresh 中完成，渲染不做 I/O（遵循 development index 的 rendering 规则）。

## 4. 面板（task-ui）

- `panel.ts` 新增 `view: "active" | "history"`，只在 `page === "list"` 时由 `Tab` 切换；详情页 `Tab` 维持 Pending 焦点切换（`panel.ts:256`）。切换时重置选择、滚动并重新计算行。
- 历史页使用独立的 `TaskPanelModel` 实例，构造参数关闭停留期过滤（新增 `retainTerminal: true` 选项，`model.ts:71` 的终态判断在该模式下保留全部记录），复用 `taskTreeRows()` 的树形与折叠。
- 去重：历史页刷新时，过滤掉 `taskId` 与活动页当前行相同的历史项，确保两页不同时显示同一 agent。
- 历史详情复用现有 detail 渲染与会话分页（`ConversationWindow`），数据来自 `coordinator.historyDetail()`；`capabilities` 全为 false，所以 Enter 发消息、`x` 停止等按键和底部提示自动不出现，`c` 复制路径保留。
- 标题：`Task Panel · Tasks (n)` / `Task Panel · History (n)`；底部提示加入 `Tab Active/History`。空历史显示 `No subagent history for this session.`。

## 5. 文档

`docs/extensions/task-composition.md`：说明历史页、`Tab` 切换、只读限制、子会话存放在 `<主会话>.subagents/`。必要限制只描述当前行为，不写迁移历史（遵循项目文档规范）；旧文件事实保留在 PRD。

## 6. 风险与回退

- 依赖 Pi 不递归扫描会话子目录：如果未来 Pi 改为递归，子会话会重新出现在 `/resume`，但不影响恢复。测试锁定当前行为，升级时可发现。
- 注册表新增可选字段：旧版本插件读取新注册表时，`assertEntry` 不检查未知字段（`subagent-registry.ts:57-71`），不会拒绝。
- 回退：每个阶段独立提交，可按阶段 revert；不迁移数据，回退无需数据修复。
