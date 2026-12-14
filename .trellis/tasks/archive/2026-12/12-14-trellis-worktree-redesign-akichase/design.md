# Pi Trellis 工作树、会话原地切换与分支模型改造 Design

## 1. 架构总览与模块归属

本次改造涉及四个协同层，保持单一职责、清晰边界：

| 模块 | 路径 | 职责 |
| --- | --- | --- |
| 会话原地 `cd` 基础能力 | `extensions/session-cd.ts` + `extensions/session-cd/` | 通用 `/cd <dir>` 命令、安全会话头改写与原子回滚、`switchSession` 切换、方案 A 首条 system prompt 钉住与尾部目录切换消息、供其他扩展复用的 `cd` 调度事件/工具能力 |
| 运行时任务门禁 | `extensions/task-composition.ts` | 在 `TaskCoordinator` 聚合层暴露同步/事件查询接口，统一报告当前运行中的子 agent、workflow、bash、monitor 数量，供 `session-cd` 切换前拦截 |
| 跨扩展 `cwd` 适配 | `extensions/agent-tasks/`、`extensions/process-tasks/`、`extensions/memory.ts` | 消除残留 `process.cwd()` 依赖、`output-file.ts` 去掉 `encoded-cwd` 层、`memory.ts` 去重 key 改按 `projectIdentity.id` |
| Trellis 单目录自持与新工作树模型 | `extensions/trellis/`（TS 扩展 + Python runtime + 模板 + skills + protocol） | 移除中心目录/binding/marker、彻底删除 journal、重做 `worktree.py`（`create`/`init`/`list`/`remove`）、提供 agent“创建并切入工作树”工具、清理模块级缓存与重复 `<trellis-workflow>` 注入 |

> 将 `session-cd` 独立为 `extensions/session-cd.ts`（受 `package.json` `extensions/*.ts` 自动发现并经 `scripts/pi-manifest.test.mjs` 验证），使 `/cd <dir>` 在非 Trellis 项目中同样可用；Trellis 通过明确的事件/共享模块调用其切换能力，不强耦合。

---

## 2. R2：会话原地 `cd` 与方案 A 保缓存设计

### 2.1 原地改写会话头 + `switchSession` 状态机

参考 `extensions/clear-thinking/session.ts` 的校验与原子替换模式，定义事务步骤：

1. **前置校验（无副作用）**：
   - 仅在会话空闲时允许执行（命令路径检查 `ctx.isIdle()`，工具路径经 `agent_settled` 天然保证空闲）。
   - 查询跨扩展活跃任务门禁：若存在任何运行中的 subagent、workflow、bash 或 monitor，直接拒绝并列出阻塞原因/数量。
   - 目标路径规范化（`realpathSync`），必须存在且为目录；若与当前规范 `ctx.cwd` 相同则直接提示无需切换。
   - 读取当前会话文件（`ctx.sessionManager.getSessionFile()`）：
     - 必须是持久化会话（非内存会话）；
     - 解析首行 JSON，严格校验 `type === "session"` 且 `version === 3`；
     - 校验内存条目 `ctx.sessionManager.getEntries()` 与磁盘条目一致（复用 `entriesMatchDisk` 语义），不一致直接拒绝，绝不写坏文件。
2. **原子改写 + 切换 + 回滚**：
   - 记录 `previousCwd = process.cwd()` 与 `originalBytes`（会话文件原始快照）。
   - 仅修改首行 JSON 的 `cwd` 字段为目标规范路径，写入同目录临时文件后 `renameSync` 原子替换原文件。
   - 执行 `process.chdir(targetDir)`。
   - 调用 `ctx.switchSession(sessionFile, { withSession })`：
     - 若返回 `{ cancelled: true }` 或抛错：**立即回滚**——恢复会话文件原始字节（原子替换）并 `process.chdir(previousCwd)`，向上返回明确错误。
     - `withSession(fresh)` **绝不向外抛异常**（TUI 将 `switchSession` rejection 视为致命错误）；内部若需续跑（agent 触发场景），使用非阻塞方式调度 `void fresh.sendUserMessage(resumePrompt).catch(err => fresh.ui.notify(...))`，绝不 `await` 整轮 LLM 运行。

### 2.2 方案 A：保 Prompt Cache 前缀机制

**根因**：在 Pi 1.9.0 中，`@earendil-works/pi-ai` 对 Anthropic、OpenAI Completions、OpenAI Responses 默认 `supportsMidConvoSystemMessages = false`，Google 无条件 `collapseSystemMessages`。`switchSession` 切 `cwd` 后，Pi 重建 `systemPromptOptions` 中的 `cwd`、`contextFiles`、`skills`，若 `diffSystemPromptSections` 产生差异，Pi 在发请求时会把差异折叠回首条 system prompt，打穿整条前缀缓存。

**实现方案（全部使用 Pi 1.9.0 公开扩展 API）**：

1. **基线记录**：
   - 在首次 `before_agent_start`（或切换前）检查当前分支：
     - 若分支中**尚未**存在首条 `role: "system"` 消息（说明还没发过任何 LLM 请求），无需钉住，直接让 Pi 使用当前新目录作为首条 system prompt。
     - 若分支中**已存在**首条 `role: "system"` 消息，读取其 `sections`（或读取首次保存的 `preset.session-cd.baseline.v1` custom entry，记录原始 `{ cwd, contextFiles, skills }`）。
2. **`before_agent_start` 拦截钉住**：
   - 当 `canonicalPath(ctx.cwd) !== canonicalPath(baseline.cwd)` 时：
     - 将 `event.systemPromptOptions.cwd` 设回 `baseline.cwd`；
     - 对比新的 `event.systemPromptOptions.contextFiles` 与 `baseline.contextFiles`：将 `event.systemPromptOptions.contextFiles` 设回 `baseline.contextFiles`；若发现某些 `AGENTS.md` **正文内容**实际发生了变化（不仅是路径前缀不同），收集其正文差异；
     - 将 `event.systemPromptOptions.skills` 设回 `baseline.skills`（同仓库 worktree 下 skill 路径差异不触发 system prompt 重建）。
   - 效果：`buildSystemPromptSections(options)` 与历史首条 `getCurrentSystemMessage(messages).sections` 字节级一致，`diffSystemPromptSections` 返回 `undefined`，首条 system prompt 零变更，**全 provider 100% 命中前缀缓存**。
   - **安全边界**：`systemPromptOptions` 仅控制发给模型的文本，实际 `read`/`write`/`edit`/`bash`/`grep`/`find`/`ls` 均由 `createRuntime({ cwd: sessionManager.getCwd() })` 绑定到新目录，不受影响。
3. **尾部普通消息通知**：
   - 切换后的首轮 `before_agent_start`（按分支去重，每个 `(fromCwd → toCwd)` 切换点只发一次）返回一个 `custom_message`（`display: false` 或简洁展示），告知模型：
     - `<cwd-changed>`：当前工作目录已从 `<old>` 切换到 `<new>`，所有相对路径、文件工具、bash 命令均在新目录执行；
     - 若有 `AGENTS.md` 正文差异，一并附在尾部消息中。
4. **Trellis 与 Memory 协同**：
   - `extensions/trellis/index.ts`：
     - 切入新目录后，`<session-overview>` 需要随新 `root` 刷新并作为尾部消息追加；
     - `<trellis-workflow>` 增加按内容 hash（`workflowHash`）的分支去重：若当前分支已经注入过相同 hash 的 `<trellis-workflow>`，切换工作树后**不再重复追加** 14KB 原文。
   - `extensions/memory.ts`：
     - 将 `origin.key` 从 `sha256(agentDir + "\0" + ctx.cwd)` 改为基于 `identity.id`（`sha256(agentDir + "\0" + identity.id)`）；
     - 同一 Git 仓库的任意 worktree 共享相同的 `git-common-dir`（即相同 `identity.id`），切换工作树后 `hasStartup` 命中已有记录，**完全不重注入** memory index；切换到另一个不同仓库时才追加新仓库的 index。

### 2.3 Agent 自动触发链路

1. 提供工具（如 `trellis_worktree_enter` 或在 `trellis` 扩展中注册的 `worktree_enter` 工具）：
   - 支持两种动作：创建新工作树并切入（调用 `worktree.py create ... --confirm`）、或切入已有工作树/主干目录。
   - 工具校验前置条件（空闲/无活跃后台任务/目标合法）、执行工作树创建（如适用）、在扩展内登记 `pendingCd = { targetDir, resumePrompt }`，并返回 `terminate: true`（同时设置 `executionMode: "sequential"`，工具描述明确要求单独调用）。
2. `agent_settled` 处理器：
   - 检测到 `pendingCd` 后清空标记，调用 `pi.sendUserMessage("/__internal-cd ...", { expandPromptTemplates: true })`（或直接复用 `/cd` 内部入口）触发切换；
   - 切换完成后在 `withSession(fresh)` 中非阻塞触发 `resumePrompt`（例如“已切换到 `<dir>`，请继续当前工作”）。

### 2.4 跨扩展门禁与 `process.cwd()` 清理

- **活跃任务查询事件**：在 `extensions/task-composition.ts` 监听 `pi.events.on("runtime-tasks:query-active", (req) => ...)`，遍历 `coordinator` 注册的各 `TaskSource.list()`，返回正在运行的任务摘要（按 `subagent`/`workflow`/`bash`/`monitor` 分类计数）。`session-cd` 同步/限时查询；若有任意活跃任务则拒绝 `cd`。
- **`process.cwd()` 清理清单**：
  - `extensions/trellis/lib/subagent-rpc.ts:104`：去掉 `process.cwd()` 双重比对，仅以 `ctx.cwd` 解析当前检出目录；
  - `extensions/agent-tasks/src/index.ts:622-626`、`settings.ts`、`agent-file-toggle.ts`、`enabled-models.ts`、`cross-extension-rpc.ts:171`：统一优先使用显式传入的 `ctx.cwd`（在 `session_start` / 工具调用时传入 `ctx.cwd`，仅在无上下文兜底时使用 `process.cwd()`）；
  - `extensions/process-tasks/index.ts:63`：确认 `bash` 执行时始终走 `ctx.cwd`（不缓存旧 `cwd`）；
  - `extensions/agent-tasks/src/output-file.ts:47-66`：`sessionTaskDir` 去掉 `encoded-cwd` 层，路径改为 `/tmp/pi-subagents-<uid>/<sessionId>/tasks/`，保证切目录后旧子 agent 输出文件与新子 agent 在同一目录；
  - `extensions/trellis/index.ts`：`session_shutdown` 时清理模块级 `contextCache`、`taskCache`、`taskErrors`、`keyBySession`、`taskBySession`、`roleBySession`、`authorityBySession` 等对应条目，避免 ESM 模块级残留串目录。

---

## 3. R1 & R4 & R6：检出目录自持模型与移除中心目录

### 3.1 检出目录即项目根
- Python runtime（`common/paths.py`、`common/git_context.py`、`common/task_store.py`、`common/session_context.py`、`task.py`、`get_context.py`）：
  - `find_project_root` / `resolve_repo_root` 以当前 `git rev-parse --show-toplevel`（即当前检出目录）为项目根，不再拒绝未绑定的关联工作树。
  - 删除 `pi_trellis_worktree/records.py` 中 `Unbound linked worktree` 拦截逻辑。
  - 开发者身份 `common/developer.py` 保持回退：`TRELLIS_DEVELOPER` → 当前检出目录 `.trellis/.developer` → 主工作区（`git worktree list` 第一项）`.trellis/.developer`。
- TypeScript 扩展（`extensions/trellis/`）：
  - 删除 `lib/bindings.ts`、`lib/executions.ts` 及 `lib/worktree-query.ts` 中的双根/binding/marker 读写逻辑（保留必要的单目录材料查询与 `requirementsFingerprint` 计算）。
  - `lib/subagent-rpc.ts`：统一为单目录模式，`sourceRoot === executionRoot === currentRoot`；保留 `source-executions.ts` 并发追踪与 `stop` 能力；保留派发 header 与 `requirementsFingerprint` 校验。
  - `index.ts`：移除 `readMarker` / `readBinding` 拦截和 `current.root !== current.executionRoot` 的 shell 重定向包装。

### 3.2 旧版 runtime 记录诊断与一次性清理
- 保留一个轻量的只读探测函数（例如 `detectLegacyWorktreeRuntime(root)`），扫描 `.trellis/.runtime/pi-trellis/` 下是否残留旧版 `bindings/`、`executions/` 或 `.trellis/.runtime/worktree-marker.json`。
- 启动概览与 `/trellis-init` Check 发现残留时输出明确诊断，提示运行一次性清理命令（如 `python3 .trellis/scripts/worktree.py cleanup-legacy` 或 `/trellis-init` 清理动作）：默认预览待删文件列表，加 `--confirm` 后**仅删除 `.trellis/.runtime/` 下的旧 Trellis 记录**，绝不触碰 Git 工作树或分支。

### 3.3 归档与分支保护（R6）
- 沿用 `12-08-branch-safe-task-metadata` 已实现的保护分支检查与 `task.branch` 记录逻辑；
- 确认 `task.py archive` 在功能分支自动提交、在保护分支只写文件不提交并给出“应在功能分支上归档”提示；保留 `--skip-branch-validation`。

---

## 4. R3：`worktree.py` 重做

`worktree.py` 与任务状态完全解耦，只负责 Git 工作树生命周期：

### 4.1 配置项（`.trellis/config.yaml` 或 `.pi/pi-trellis.json`）
在项目 `.trellis/config.yaml`（由 `common/config.py` 读取）增加 `worktree` 段：
```yaml
worktree:
  dir: .worktree              # 默认工作树根目录（相对仓库根或绝对路径）
  post_create: []             # 创建/init 后按序执行的 shell 命令列表
```
执行 `post_create` 每条命令时注入环境变量：
- `WORKTREE_PATH`：新工作树规范路径
- `MAIN_WORKTREE_PATH`：主工作区规范路径
- `BRANCH`：工作树分支名
- `BASE_REF`：基点引用

> 插件不硬编码 `pnpm install` / `uv sync`，也不复制 `.trellis/.runtime/`。

### 4.2 子命令接口

| 子命令 | 行为与约束 |
| --- | --- |
| `create --branch <name> [--base <ref>] [--path <dir>] [--task '<title>' [--slug ...]] [--confirm]` | 默认预览，加 `--confirm` 执行。`--base` 默认解析 `refs/remotes/origin/HEAD`（若无则报错提示指定 `--base`）。使用 `git worktree add --no-track -b <branch> <path> <base>` 创建（确保无 upstream）。默认路径 `<worktree.dir>/<branch 中 / 替换为 ->`。创建后按序执行 `post_create`（任一条失败时保留目录并报错，提示修复后运行 `worktree.py init`）。可选 `--task` 在新目录调用 `task.py create`（`base_branch` 取主干名）。 |
| `init [--path <dir>] [--confirm]` | 对当前目录或指定已存在的关联工作树执行统一初始化：若分支 upstream 指向远端主干则自动 `git branch --unset-upstream`；按序执行 `post_create` 命令列表。 |
| `list [--json]` | 基于 `git worktree list --porcelain` 输出每个工作树的路径、分支、是否主工作区、是否干净、`ahead`/`behind`（相对远端主干）、是否已合并到远端主干、目录内活跃任务列表。 |
| `remove (--path <dir> \| --branch <name>) [--integrated-into <ref>] [--delete-branch] [--confirm]` | 默认预览，加 `--confirm` 执行。前置校验：① 禁止删除当前所在工作树与主工作区；② 工作树必须干净（无未提交/未跟踪改动）；③ HEAD 必须已合入 `--integrated-into`（默认 `origin/<主干>`）。执行 `git worktree remove`（不使用 `--force`）。若带 `--delete-branch`，使用 `git branch -d`（未合并时拒绝）。 |
| `cleanup-legacy [--confirm]` | 扫描并预览 `.trellis/.runtime/` 下的旧版 binding / execution / marker 记录，加 `--confirm` 仅删除这些 runtime 文件。 |

删除旧子命令：`prepare`、`adopt`、`recover`、`bind` 等。

---

## 5. R5：彻底删除会话日志（journal）

- 删除 `extensions/trellis/runtime/add_session.py`（及本仓库 `.trellis/scripts/add_session.py`）。
- 删除 `common/session_context.py` 中 journal 文件查找、行数统计、滚动、`JOURNAL FILE` 输出段；删除启动概览中的 `Journal:` 行。
- 删除 `common/config.py` / `common/trellis_config.py` 中的 `session_commit_message`、`max_journal_lines`；`session_auto_commit` 仅控制归档提交（可新增 `archive_auto_commit` 并兼容读取 `session_auto_commit`）。
- 删除 `common/developer.py` / `init_developer.py` 中创建 `.trellis/workspace/<name>/` 与 `index.md` 的逻辑。
- 删除模板 `journal.gitattributes`、`workspace-index.md` 及 `template-baseline` / `initialization` 中对应清单条目。
- 更新 `trellis-finish-work` skill、workflow 模板与文档：只保留归档、清除会话任务绑定、清理自有临时输出，移除所有写 journal 步骤。
- `/trellis-init` Check / Update resources 检测到已有 `.trellis/workspace/` 时输出只读提示（“会话日志已移除，`.trellis/workspace/` 不再使用，可自行决定清理”），不自动删除。

---

## 6. 验证与失败回滚策略

- **失败回滚**：
  - `session-cd`：写头前校验内存与磁盘一致；写临时文件失败不触碰原文件；`switchSession` 取消/抛错时回滚原会话文件字节与 `process.chdir`。
  - `worktree.py create`：分支已存在或目标目录非空时在预览/执行前直接拒绝；`post_create` 失败时保留已建工作树并给出明确退出码与 `worktree.py init` 修复指引，不静默忽略。
- **测试分层**：
  - **Python 单元测试（真实临时 Git 仓库）**：覆盖 `worktree.py create/init/list/remove/cleanup-legacy`、双工作树并发建任务归档无冲突合并、关联工作树独立运行 `task.py`/`get_context.py`、journal 彻底移除。
  - **Node/TS 单元测试**：
    - `session-cd`：会话头校验/原子改写/失败回滚、活跃任务门禁拦截、`before_agent_start` 方案 A 钉住首条 system prompt（使用公开 `onPayload` hook 在 `supportsMidConvoSystemMessages: false` 下验证首条 system prompt 字节不变 + 0 HTTP 请求）、`withSession` 非阻塞续跑；
    - `memory`：同仓库 worktree `projectIdentity.id` 去重不重注入、跨仓库正常注入；
    - `agent-tasks` / `process-tasks`：`output-file.ts` 去 `encoded-cwd` 路径、`ctx.cwd` 传递、自然退出测试；
    - `trellis` fake-pi 测试：单目录 dispatch、`<trellis-workflow>` hash 去重、旧 binding 诊断、无 journal 启动概览、runtime manifest/baseline 校验。
  - **隔离 TUI 实测**：在临时 Git 仓库中用真实交互 Pi 验证 `/cd`、agent 工具自动建 worktree 并原地 `cd` + 自动续跑、切换后文件工具/`bash` 落点、以及删除 worktree 后 `/resume` 的原生降级。
