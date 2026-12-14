# Pi Trellis 工作树、会话原地切换与分支模型改造 PRD

## 背景与目标

团队采用“功能分支 + 工作树 + MR 合并”的开发方式：每个任务一个分支、一个工作树，任务文档与代码一起通过 MR 进入主干，主干只接受 MR。

此前已完成的 `12-08-branch-safe-task-metadata` 解决了任务文档随分支提交后的父子关系冲突、目录名冲突和保护分支自动提交问题。但当前 Trellis 工作树模型仍以“主工作区为中心目录”：
- 任务、规范、workflow 只认主工作区，工作树仅作执行目录并通过 binding 挂在主工作区上；
- 在未绑定的关联工作树里启动 Pi 会被 `records.py` `source_for` 直接拦截；
- 任务文档只能留在主工作区检出的分支上，无法随功能分支 MR 合并；
- 会话日志（`.trellis/workspace/<developer>/journal-N.md`）只写不读且在分支模型下持续制造合并冲突。

**目标模型**：**Git 是唯一事实来源。每个检出目录（主工作区或任意关联工作树）都是一个独立完整的 Trellis 项目，任务在哪个检出目录创建就属于那个分支。** 用户在主干根目录启动 Pi 自由讨论，决定实施后由 agent 自动建工作树并将当前会话原地 `cd` 进工作树继续工作（保持 `sessionId`、`TRELLIS_CONTEXT_ID` 与 Prompt Cache 前缀不中断），完成后在工作树内归档、推送分支、发起 MR，合并后切回主干目录并回收工作树。

## 需求范围

### R1：检出目录自持材料
1. 任意关联工作树（无需 binding）启动 Pi 或原地切入后，Trellis 正常工作：`task.py`、`get_context.py`、启动概览、`trellis_dispatch` 均以当前检出目录为项目根。
2. task、spec、workflow、角色 JSONL 全部从当前检出目录读取，不再回查主工作区。
3. `trellis_dispatch` 的 `sourceRoot` 与 `executionRoot` 统一为当前检出目录；保留派发 header、`requirementsFingerprint` 校验以及单目录内多角色并发执行追踪（`source-executions.ts`），移除 `sourceRoot ≠ executionRoot` 分支。
4. `.trellis/.runtime/` 继续按检出目录本地保存，不跨工作树共享、不复制到新工作树。
5. 开发者身份沿用回退顺序：`TRELLIS_DEVELOPER` → 当前目录 `.trellis/.developer` → 主工作区身份。

### R2：会话原地切换目录（`cd`）、保缓存与 agent 自动触发
1. **核心机制**：原地改写当前会话文件头部 `cwd` 字段（校验 `type === "session"`、`version === 3` 且内存条目与磁盘一致，同目录临时文件原子 `rename`）→ `process.chdir(target)` → `ctx.switchSession(sameFile, { withSession })`；失败或被取消时回滚会话头与 `process.chdir`。
2. **保 Prompt Cache 前缀（方案 A）**：
   - 在 `before_agent_start` 中将 `event.systemPromptOptions` 的 `cwd`、`contextFiles`、`skills` 钉回首条 `role: "system"` 消息的原始值，防止 Pi 在 `supportsMidConvoSystemMessages === false` 的模型上将系统提示更新折叠回头部而打穿缓存；
   - 实际工具执行继续走 `ctx.cwd`（新目录）；
   - 通过对话尾部普通消息通知模型目录已切换，并附上新目录的 `<session-overview>` 与任务状态（同仓库不重复追加 `<trellis-workflow>`；若分支改了 `AGENTS.md` 正文，仅在尾部附上变更说明）；
   - `extensions/memory.ts` 去重 key 改按 `projectIdentity.id`（基于 `git-common-dir`），同仓库切工作树不重复注入 memory index。
3. **触发方式**：
   - 交互命令：`/cd <dir>`（及按工作树/分支切换的便捷交互）；
   - agent 自动触发：工作树“创建并切入”工具校验前置条件、登记待切目标并返回 `terminate: true`；在 `agent_settled` 触发内部切换命令；在 `withSession(fresh)` 中以非阻塞方式派发续跑消息（绝不 `await` 整轮运行、绝不向外抛异常）。
4. **前置门禁与配套适配**：
   - 切换前通过统一协调器拦截运行中的子 agent、workflow、后台 bash/monitor 任务；
   - 目标路径必须存在且为目录；
   - 清理 `trellis`、`agent-tasks`、`process-tasks` 中对 `process.cwd()` 的残留依赖；`agent-tasks/src/output-file.ts` 去掉 `encoded-cwd` 层仅按 `sessionId` 分目录；`extensions/trellis/index.ts` 在 `session_shutdown` 清理模块级缓存。

### R3：工作树命令重做（`worktree.py`）
1. `create --branch <name> [--base <ref>] [--path <dir>] [--task '<title>' [--slug ...]]`：
   - 不要求已有任务，可在仓库内任何检出目录执行；
   - `--base` 默认远端主干（`refs/remotes/origin/HEAD` 指向的分支），创建前确认/展示基点提交；
   - 新分支强制 `--no-track`，不设置指向主干的 upstream；
   - 默认目录 `.worktree/<分支名中 / 替换为 ->`，可通过项目配置覆盖；
   - 保留预览/确认机制；可选 `--task` 在新目录创建任务（`base_branch` 取主干）。
2. **指令列表式初始化与 `init` 子命令**：
   - 项目配置提供有序的初始化命令列表（如 `post_create`），执行时注入 `WORKTREE_PATH`、`MAIN_WORKTREE_PATH`、`BRANCH` 等环境变量（依赖安装、复制 `.env` 等统一通过命令列表完成，插件不硬编码依赖命令，也不复制 `.trellis/.runtime/`）；
   - 新增 `worktree.py init`：对手动 `git worktree add` 建出或初始化失败的工作树补做 `--no-track` 修正与 `post_create` 命令列表执行。
3. `list`：列出所有工作树路径、分支、是否干净、相对远端主干领先/落后提交数、是否已合并、目录内活跃任务。
4. `remove --path <dir>`（或按分支名指定，可选 `--delete-branch`、`--integrated-into <ref>`）：
   - 要求工作树干净且 HEAD 已合入远端主干；`--delete-branch` 拒绝删除未合并分支；拒绝删除当前所在目录；不 force。
5. 删除 `prepare`、`adopt`、`recover` 及 binding 相关子命令。

### R4：移除中心目录模式
1. 删除 binding、target marker 及执行记录中 `sourceRoot ≠ executionRoot` 相关逻辑，重写 `protocol/worktree-execution.md`。
2. 已有 version 2 binding / marker / 执行记录不再生效；启动或 `/trellis-init` Check 发现残留记录时给出明确诊断，并提供预览后确认的一次性清理命令（仅删 `.trellis/.runtime/` 下 Trellis 记录，不碰 Git 工作树和分支）。
3. 同步更新 workflow 模板、`trellis-start` / `trellis-finish-work` / `trellis-meta` skill、角色定义与用户文档。

### R5：彻底删除会话日志（journal）
1. 删除 `add_session.py` 及所有 journal 相关代码：`session_context` 的 journal 字段与 `JOURNAL FILE` 段、启动概览 `Journal:` 行、行数统计与滚动逻辑。
2. 删除配置项 `session_commit_message`、`max_journal_lines`，删除 `journal.gitattributes`、`workspace-index.md` 模板及 baseline 对应条目。
3. `init_developer` 不再创建 `.trellis/workspace/<name>/` 目录；`trellis-finish-work` 不写日志；`session_auto_commit` 仅控制归档提交（可提供更准确键名并兼容旧键名）。
4. 已部署项目的 `.trellis/workspace/` 不自动删除，在 Update resources / Check 时提示已不再使用。

### R6：归档提交与分支保护
1. `task.py archive` 在功能分支上按配置自动提交；命中 `protect_default_branch` / `protected_branches` 时沿用“只写文件、不提交并提示”。
2. 保留归档分支校验与 `--skip-branch-validation`；保留 `task.py start` 在功能分支记录 `task.branch`、保护分支不记录的现有行为。

## 明确不做（Exclusions）

- **R7 task viewer 跨工作树汇总**：本次砍掉。每个检出目录独立自持，task viewer 只读当前目录；跨工作树总览由 `worktree.py list` 承担。
- **跨目录派发**（主会话留在 A 目录、派子 agent 到 B 工作树读写分离）。
- **多泳道测试环境**与 **GitLab/GitHub 平台 MR 操作**。
- **自动删除历史 `.trellis/workspace/` 或历史 Git 工作树**。

## 验收标准

- [x] **AC1（原地 `cd` 与全流程）**：在主干根目录启动 Pi，由 agent 调用工具创建工作树（`feat/x`）并自动原地 `cd` 进入，不产生第二个会话文件，`sessionId` 与 `TRELLIS_CONTEXT_ID` 不变；自动续跑后在工作树内建任务、start、派发实施与检查角色、archive，主工作区 `git status` 保持干净。
- [x] **AC2（工具、代理与缓存前缀）**：切换后内置文件工具（`read`/`write`/`edit`）相对路径、`bash` 工作目录、`.pi/agents` 全部指向工作树；切换后派发的子 agent 正常运行且切换前持久化子 agent 记录未丢失；通过 `onPayload` 测试验证 `supportsMidConvoSystemMessages: false` 下首条 system prompt 保持不变、前缀缓存不失效；同仓库切工作树不重复注入 `<trellis-workflow>` 与 memory index。
- [x] **AC3（门禁与安全回滚）**：存在运行中的子 agent、workflow、后台 bash 或 monitor 任务时，`cd` 拒绝执行并说明原因；会话头版本/格式不符或内存与磁盘不一致时拒绝写入；`switchSession` 取消或失败时会话头与 `process.chdir` 完整回滚。
- [x] **AC4（`/resume` 与清理）**：在项目根目录 `/resume` 可看到已迁入工作树的会话，恢复后直接进入工作树目录；MR 合并后会话可切回项目根目录并用 `worktree.py remove` 删除工作树；工作树已被删除时走 Pi 原生 `MissingSessionCwdError` 降级流程。
- [x] **AC5（`worktree.py` 生命周期）**：`create` 默认基点为 `origin/<主干>`，强制 `--no-track`，按序执行 `post_create` 指令列表并传入环境变量，不复制 `.trellis/.runtime/`；`init` 对手动建的工作树补做同样初始化；`list` 正确展示各工作树状态与活跃任务；`remove` 对已合并干净工作树成功，对未合并、有改动或当前所在目录拒绝，`--delete-branch` 拒绝删除未合并分支（真实 Git 仓库测试）。
- [x] **AC6（多工作树无冲突合并）**：两个工作树各自建任务、归档并依次合并到主干，`.trellis/` 下无合并冲突（真实 Git 仓库测试，含父任务在主干、子任务在分支场景）。
- [x] **AC7（彻底删除 journal）**：仓库中不再存在 `add_session.py` 及 journal 代码、配置项、模板；`trellis-finish-work` 不写日志；启动概览无 `Journal:`；对已有 `.trellis/workspace/` 仅提示不自动删除。
- [x] **AC8（移除中心目录与诊断清理）**：关联工作树无需 binding 即可独立运行 Trellis；残留 version 2 binding / marker 给出明确诊断，清理命令预览后确认且只删除 `.trellis/.runtime/` 记录；protocol、workflow 模板、skill、用户文档、runtime baseline 同步更新。
- [x] **AC9（回归门禁）**：`pnpm check`、Python 单元测试、自然退出生命周期测试与 `scripts/pi-manifest.test.mjs` 全部通过，并完成交互 TUI 模式下的 `cd` + 续跑实测。

## 授权边界

- 当前仅处于规划阶段（Phase 1），尚未获得实施授权；实施前须由用户确认 `prd.md`、`design.md`、`implement.md` 并批准开始实施。
- 实施授权后，按 `implement.md` 分阶段执行并在每个验证通过的阶段做 scoped local commit（除非用户明确要求不提交）；不包含 push、改写历史、安装外部依赖或归档任务。
