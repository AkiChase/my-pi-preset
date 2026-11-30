# Subagent 会话独立存储

## Goal

subagent 是主会话调起的工作单元，不是主会话的 `/fork` 或 `/clone`。它们的会话不应出现在 Pi 原生 `/resume` 中，也不应被用户直接切换、激活。主会话的 subagent 会话文件应集中存放在该主会话名下，便于查看、清理和迁移。用户通过 `/tasks` 的历史页只读查看当前主会话的历史 subagent 对话，包括 Pi 重启之后。

## Background

已确认的事实：

- `agent-tasks` 创建子会话时写入 `parentSession`：`extensions/agent-tasks/src/agent-runner.ts:1072-1077`（`SessionManager.create(..., { parentSession: ctx.sessionManager?.getSessionFile?.() })`）。插件内没有任何代码读取这个字段。
- `parentSession` 是 Pi 原生的派生会话来源字段，供 `/fork`、`/clone`、`newSession({ parentSession })` 使用（Pi 1.6.1 `dist/core/session-manager.js:1273,1429`，`dist/core/agent-session-runtime.js`）。`/resume` 根据它构建父子树并全部展开（`dist/modes/interactive/components/session-selector.js:156-213`）。
- 子会话目前默认与主会话存放在同一目录（`agent-runner.ts:1062-1072`：`agentConfig.sessionDir` → `PI_CODING_AGENT_SESSION_DIR` → `settings.sessionDir` → Pi 默认的 `~/.pi/agent/sessions/--<cwd>--/`）。worktree 隔离时，子会话落到 worktree cwd 对应的目录。
- 子会话恢复只依赖注册表：`<root>.subagents.json`，与根会话文件同目录（`extensions/agent-tasks/src/subagent-registry.ts:48-55`），其中保存 `sessionFile` 绝对路径。嵌套 subagent 共用根会话的注册表（`agent-manager.ts:721`）。
- Pi 列出会话时只读取每个项目目录第一层的 `*.jsonl`，不递归子目录（`dist/core/session-manager.js:608-617`，`listAll` 同理）。
- 子会话会被自动命名为 `<type>#<agentId前8位>`（`agent-runner.ts:1132-1135`），因此 `/resume` 的 named-only 过滤无法隐藏它们。
- 本机 2026-11-28 统计：子会话 515 个（约 323 MiB），其中 513 个已命名；主会话 357 个。
- `/tasks` 的详情视图可以查看 subagent 对话，但只来自运行中的会话或临时目录中的 `.output` 记录（`extensions/agent-tasks/src/source.ts:218-219`）；`sessionFile` 只作为可复制的路径出现（`source.ts:151-152`），不用于读取对话。
- `/tasks` 只展示活动任务：终态任务在整体完成 4 秒后隐藏（`extensions/task-ui/model.ts:4` `FINISHED_LINGER_MS = 4_000`，`model.ts:71`；`docs/extensions/task-composition.md:65`）。重启后从注册表恢复的记录（`agent-manager.ts:1560-1590`，由 `index.ts:995-1000` 在 `session_start` 加载）的 `endedAt` 已是过去时间，因此根本不会在面板出现。当前没有任何查看历史 subagent 的界面。
- 嵌套 subagent 重启后只在其父 subagent 被恢复并使用嵌套工具时才加载（`index.ts:991-993`，`nested-tools.ts:324`）；但注册表本身包含整棵树（每条记录有 `parentAgentId`）。
- 现有的 `.output` 分页读取器 `ConversationPager.transcriptPage()` 每行只取 `message` 字段（`conversation-paging.ts:159-187,234-237`），而 Pi 会话文件中消息行结构为 `{ "type": "message", "message": {...} }`；系统消息会被 `entryFromMessage()` 跳过。可直接复用于会话文件。

## Requirements

- R1：新建的 subagent 会话不再写入 `parentSession`。
- R2：新建的 subagent 会话保存到根会话名下的同名目录：`<root 会话目录>/<root 文件名去掉 .jsonl>.subagents/`，与已有的 `<root>.subagents.json` 并列。嵌套 subagent 和 worktree 隔离的 subagent 同样放在根会话的目录中；会话文件头中的 `cwd` 仍记录 subagent 的实际工作目录。
- R3：agent 配置中显式设置的 `sessionDir` 仍然优先。
- R4：subagent 恢复（`subagent_run` resume、重启后的恢复）行为不变：通过注册表中的 `sessionFile` 打开。
- R5：没有持久化主会话时，保持现有拒绝行为：`agent-manager.ts:721-724` 在创建前抛出 `Subagents require a persisted parent session`。不得新增静默写入 Pi 普通会话目录的回退。
- R6：subagent 会话不提供直接切换、激活的入口。
- R7：`/tasks` 列表页按 `Tab` 在“活动 / 历史”两页之间切换（用户 2026-11-28 确认）。活动页行为不变。历史页：
  - 数据来自当前主会话的注册表，包含嵌套 subagent，按 `parentAgentId` 显示为可折叠的树；当前仍在活动页中的 agent（运行中或刚结束、仍在停留期）不重复出现。
  - 按最近更新时间倒序；不会因为完成时间而自动隐藏。
  - 进入详情后从 `sessionFile` 分页只读显示对话，布局与活动 agent 详情一致；文件缺失或不可读时明确提示。
  - 只读：不打开、不恢复、不修改任何会话或注册表；不提供发消息、停止、恢复等操作，但保留 `c` 复制路径。
  - 行中显示与活动页一致的名称（`<type>#<index>`）、状态、简要描述和时间。
- R8：已释放会话的 subagent 详情在 `sessionFile` 可读时优先读取它，其次是 `.output`。

## Acceptance Criteria

- [x] 新建的 subagent 会话文件头不包含 `parentSession`。
- [x] 新建的 subagent 会话文件位于 `<root>.subagents/` 中，`/resume`（当前目录和全部目录）不再列出它们。
- [x] 嵌套 subagent、worktree 隔离的 subagent 遵循同样的位置规则。
- [x] 显式 `sessionDir` 的 agent 仍写入其配置目录。
- [x] 新位置的 subagent 可以继续 resume，重启 Pi 后仍能从注册表恢复（SDK 原位恢复 + 顶层工具回归，`42f10d4`）。
- [x] 已释放会话的 agent 详情在 `sessionFile` 可读时从它读取对话。
- [x] `/tasks` 列表页 `Tab` 切换活动 / 历史；标题和底部提示表明当前页；详情页中 `Tab` 仍用于 Pending 焦点切换。
- [x] Pi 重启后，历史页列出当前主会话的全部 subagent（含嵌套），进入详情可从会话文件分页查看对话，无任何操作快捷键；不产生会话或注册表写入。
- [x] 本次运行中完成的 subagent 离开活动页后出现在历史页，且两页不同时显示同一 agent。
- [x] 用户文档 `docs/extensions/task-composition.md` 描述历史页和子会话存放位置。
- [x] 相关单元测试和 `pnpm run check` 通过（最终 1995/1995）。

## 验收备注

独立审查发现原有顶层 `subagent_run` 入口在重启后拒绝没有 live session 的注册表记录，导致已有 `resumePersistent` 分支不可达。用户批准后已与 `@agent:resume`、嵌套 `subagent_run` 统一（`42f10d4`，含工具层回归），重启后的工具恢复验收满足。任务保持 in_progress，未归档。

## Out of Scope

- 修改 Pi 原生 `/resume` 选择器，或为其增加折叠功能。
- 改变 subagent 的命名规则。
- 删除主会话时级联清理 `.subagents.json` 和 `.subagents/`。
- 迁移已有的子会话（用户 2026-11-28 决定不迁移）。旧文件保持原位置和原 `parentSession`，可能继续出现在 `/resume` 中；它们的注册表路径不变，恢复不受影响。

- 跨主会话浏览 subagent 历史（历史页只显示当前主会话）。
- 按压缩后上下文或会话树分支显示；历史对话按文件顺序显示全部消息。

## Open Questions

- 无。
