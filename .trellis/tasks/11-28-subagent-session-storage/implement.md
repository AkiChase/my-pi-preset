# 实施计划

执行者：阶段 1–2 由主会话直接实现和自检，阶段 3 委托 `trellis-implement`（历史页涉及较多 UI 细节，减少主会话上下文负担），主会话检查实际 diff；阶段 3 涉及跨模块契约（`TaskSource` 扩展），完成后安排 `trellis-check` 独立复核。每个阶段检查通过后立即提交。

原始输出放在仓库外的 `mktemp -d` 目录；本文件只记录最终命令、退出码和结论。

## 执行授权与环境

用户本轮明确要求开始此任务，按现有 PRD/design 的三阶段范围执行，含逐阶段本地提交；不含 push、迁移、归档或安装。任务无托管 worktree 绑定，执行目录为源仓库。

阶段 1 自检完成：根目录推导、manager → runner 传递、配置优先级与旧路径恢复均符合方案。
- `PI_CODING_AGENT_DIR=<本次临时目录>/agent node --test extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/agent-tasks/__tests__/foundation.test.ts extensions/agent-tasks/__tests__/runner-cancellation.test.ts extensions/agent-tasks/__tests__/worktree-lifecycle.test.ts`：退出 0，53/53 通过，自然退出。真实 SDK 验证了嵌套/workflow/worktree 路径及 list/listAll 排除、显式目录、原位 resume。
- 首次隔离配置下 `pnpm run typecheck` 退出 1：link-sdk 在临时 agent-dir 找不到 SDK，未执行 tsc；没有安装或依赖改动。指定已有 `PI_SDK_DIR=/Users/jyxc-dz-0101322/.pi/agent/install/releases/1.6.1/node_modules` 后重跑退出 0。
- `git diff --check`：退出 0。
- 阶段 1 提交：`83526b1`。

## 阶段 1：子会话存储位置（R1–R5）

- [x] `subagent-registry.ts`：新增 `subagentSessionDir(locator)`。
- [x] `agent-runner.ts` / `agent-manager.ts`：`RunOptions.registryLocator`，`spawn()` 传入（RunOptions 实际位于 runner，不在 types）。
- [x] `agent-runner.ts`：新建会话用 `.subagents/` 目录、去掉 `parentSession`；`sessionDir` 显式配置优先；resume 分支不变。
- [x] 测试（`subagent-registry.test.ts`、`runner-cancellation.test.ts` 的 runner/session 夹具）：
  - 新会话文件位于 `<root>.subagents/`，文件头无 `parentSession`，`cwd` 为实际工作目录；
  - 嵌套、worktree（假 Git 夹具）同样落在根会话目录；
  - 显式 `sessionDir` 优先；
  - resume 打开原文件（含旧位置文件）；
  - 真实 `SessionManager.list(cwd, dir)` / `listAll()` 不列出 `.subagents/` 中的文件。
- 检查：`node --test extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/agent-tasks/__tests__/foundation.test.ts extensions/agent-tasks/__tests__/runner-cancellation.test.ts extensions/agent-tasks/__tests__/worktree-lifecycle.test.ts`，`pnpm run typecheck`。
- 提交：`feat(agent-tasks): store subagent sessions under the root session`。

## 阶段 2：会话文件作为对话来源（R8）与注册表描述

已完成，自检：source 优先级与可选 description 保持旧注册表兼容；只读分页不改变内容或 mtime。
- 同阶段 1 的临时 agent 配置/已有 SDK 环境，`node --test extensions/agent-tasks/__tests__/conversation-paging.test.ts extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/agent-tasks/__tests__/conversation-entries.test.ts extensions/agent-tasks/__tests__/backend-waits.test.ts extensions/agent-tasks/__tests__/runner-cancellation.test.ts` 最终退出 0，104/104 通过，自然退出。
- 首次 backend 测试失败：原断言把可读空 sessionFile 当作 unavailable，现行为应优先读它。修正该用例为明确删除文件来检验 fallback；第一次修正又遇到另一个同步用例尚未设置 sessionFile 的 fixture 错误（rmSync(undefined)），增加存在性判断后重跑通过。没有弱化 terminal/outcome 或分页断言。
- `PI_SDK_DIR=<已有 SDK> PI_CODING_AGENT_DIR=<临时 agent> pnpm run typecheck`：退出 0（两次均通过）。
- 阶段 2 提交：`cd4edbd`。

- [x] `source.ts`：已释放会话的对话优先读 `sessionFile`。
- [x] `subagent-registry.ts`：可选 `description`（4096 字符上限、校验），`allocatePersistentAgent` 写入；`agent-manager.ts` 传入有界副本。
- [x] 测试：`conversation-paging.test.ts` 用真实 `SessionManager` 写出的会话文件断言条目（跳过会话头、模型切换、系统消息）；`subagent-registry.test.ts` 覆盖新旧注册表；source 详情在无 `.output` 时从会话文件分页。
- 检查：上述测试 + `conversation-entries.test.ts` + `backend-waits.test.ts`，`pnpm run typecheck`。
- 提交：`feat(agent-tasks): read released subagent conversations from session files`。

## 阶段 3：历史页（R6、R7）与文档

实现与独立复核完成，主会话最终全量检查通过（1995/1995），已提交。
- 实施 agent 首轮 focused 遇到 TypeScript strip-only 不支持参数属性的 fixture 问题，改为显式字段；随后发现非当前活动页自动选择造成终态 root 永久 pin，修正清除非当前页 pin（仍保留活动 folded descendants 去重）。focused 最终 190/190 自然退出、typecheck 退出 0。
- 真实 TUI 首轮发现历史行投影的 description 不显示，实施 agent 改为历史行 display title 单行附加描述，不改源 identity/title、活动行或详情布局。新增控制净化断言首次把 SDK 自有 hyperlink-close BEL 当作外部控制字符，使用 SDK stripTerminalSequences 后保持外部控制断言重跑通过。
- 独立 `trellis-check` 修复 direct historyDetail 的过期缓存身份问题（重新验证根定位器/注册表 membership/终态）、有界 title/error/hint、panel 外部 hint 净化并按终端宽度换行；补充直调用 stale/child-scope 与定时刷新分页/滚动回归。主会话已核实实际修改。
- 独立复核环境：`PI_SDK_DIR=<已有 SDK> PI_CODING_AGENT_DIR=<本次临时目录>/stage3-check/agent`；`node --test extensions/task-ui/__tests__/*.test.ts extensions/agent-tasks/__tests__/history.test.ts extensions/agent-tasks/__tests__/conversation-paging.test.ts extensions/agent-tasks/__tests__/subagent-registry.test.ts extensions/agent-tasks/__tests__/backend-waits.test.ts` 退出 0、194/194 自然退出；另 `node --test extensions/agent-tasks/__tests__/runner-cancellation.test.ts` 退出 0、39/39 自然退出；`pnpm run typecheck`、`git diff --check` 退出 0。没有独立 lint 脚本。
- 主会话 `PI_SDK_DIR=<已有 SDK> PI_CODING_AGENT_DIR=<本次临时目录>/main-check-agent pnpm run check` 在 reviewer 最终修复前退出 0、1991/1991；修复后完整重跑退出 0、1995/1995（81 suites，无 skip/fail），包含类型检查。
- `task.py validate` 退出 0，两份角色 JSONL 各 6 个真实引用；development/index.md 大于注入 32768 字节预算存在截断警告。main 和两个角色实际使用 read 完整读取材料，不依赖截断注入。
- 补充 development/index.md 的 7 项持久化/历史只读契约；没有重复的用户内部实现手册。
- 阶段 3 提交：`e9b71e9`。

- [x] `task-ui/types.ts`：`TaskSource.history?` / `historyDetail?`（另有只读 cached `historyError?`）。
- [x] `task-ui/coordinator.ts`：汇总与路由。
- [x] `task-ui/model.ts`：`retainTerminal` 选项。
- [x] `task-ui/panel.ts`：`Tab` 切换、历史模型、去重、标题与提示、只读详情。
- [x] `agent-tasks/src/source.ts`、`agent-manager.ts`、`index.ts`：根定位器、`history()`、`historyDetail()`、描述预览缓存。
- [x] `docs/extensions/task-composition.md`。
- [x] 测试：`coordinator.test.ts`（路由仅限已列出 identity、关闭后为空）、`panel.test.ts`（Tab 只在列表页切换、详情页 Tab 不变、历史页无操作提示、去重、空态）、`model.test` 所在文件（`retainTerminal`）、agent source 历史投影（嵌套树、排除活动 agent、注册表缺失或损坏、只读无写入）。
- 检查：`node --test "extensions/task-ui/__tests__/*.test.ts"` 与相关 agent-tasks 测试；随后 `pnpm run check`；`git diff --check`。
- 独立复核：`trellis-check`。
- 提交：`feat(task-ui): add read-only subagent history page`。

## 最终验证

用户通过终端验收选项明确允许：独立 tmux server、临时 HOME/agent/cwd/session 目录、离线脚本 provider；不调用线上模型、不访问个人会话，完成后仅清理本次资源。

- `pnpm run check`（类型检查 + 全部测试）。
- 真实 Pi 手动验证（tmux，隔离 agent 目录，按 `testing/tmux.md`）：新建 subagent 后 `/resume` 不显示；`/tasks` Tab 切到历史，重启 Pi 后仍能查看对话。无法执行时如实记为 NOT_RUN。

## 真实终端验证记录

Pi 1.6.1、已有 tmux，独立 server `tmux -L storage-ebqlju`；`env -i` 显式临时 HOME、PI_CODING_AGENT_DIR、cwd，PI_OFFLINE=1、PI_TELEMETRY=0；启动参数 `--offline -ne -ns -np -nc --no-mcp --no-themes --use-theme dark --tui-mode fullscreen -e <本次临时 provider.ts> -e <源码>/extensions/task-composition.ts --model storage-fixture/fixture --thinking off`。只用脚本 provider，不调用在线模型；fd 不存在，offline 模式未下载。

- 140×42：真实顶层工具启动 offline-parent，其嵌套工具启动 offline-child，均完成。JSONL header 无 parentSession，均在 root.subagents/，注册表保存真实路径。
- `/resume` Current Folder / All 均只显示 StorageRoot。一次连续发送 Tab/Esc/下一命令太快使下一命令进入 selector 搜索（driver 失败退出 1），改用逐屏条件等待后重跑通过；不是产品错误。
- `/tasks` Tasks(0) → Tab History(2)：显示父子树；最终版本同一行显示中文描述，只有浏览与复制提示。
- History detail 的 x/Enter/Tab 不打开 composer、不执行停止或切页；实际显示 LEAF_HISTORY_VISIBLE。80×30 动态 resize 后固定信息与正文可读（终端文本证据，不称为图片截图或物理 IME 验证）。
- 第一次 Pi PID 75296 通过 Ctrl-D 正常退出；重新 `--session <root file>` 启动 PID 82762：Tasks(0) → History(2)，嵌套 leaf 对话仍可读。临时 rename 本次拥有的 leaf 文件后 End 显示明确 unavailable，finally 还原后 End 恢复；没有改注册表。
- 第二次 Pi 同样 Ctrl-D 正常退出，确认 OS PID 不再存在；只操作/停止独立 test tmux server。注册表与两个子会话文件 SHA256、mtime_ns 在浏览/重启/缺失提示重试/关闭前后完全相同。
- reviewer 最后修改的是身份再验证和 hint 预算/净化/换行，主会话实际 TUI 覆盖此前存储/重启/详情路径，最终净化/换行有组件回归，未把先前 TUI 当作最后全部视觉改动验收。
- 在线模型、真实 worktree/provider 端到端、其他主题/regular 模式、物理鼠标/IME：NOT_RUN；worktree 根位置由 SDK runner 和假 worktree 夹具断言。

## 原有恢复入口问题（已获批并修复）

独立审查确认 `extensions/agent-tasks/src/index.ts` 顶层 subagent_run admission 的 `if (!resumeTarget.session) return errorResult(...)` 在任务前已存在，挡住同文件后续 `!existing.session → manager.resumePersistent` 分支；`@agent:resume` 与嵌套 `subagent_run` 已按 session 有无分流。用户在解释后批准统一。

- 修改：删除该提前检查，没有 live session 的注册表记录进入已有 `resumePersistent`；保留不存在/仍运行检查，文件缺失、类型禁用、注册表不一致仍由 `resumePersistent` 报错。不迁移、不自动恢复、不增加会话切换。
- 回归：`tool-waits.test.ts` 新增前台/后台两例，`session_start` 前写入真实注册表记录，经真实注册的顶层 `subagent_run` 恢复，断言 runner 收到原 agentId 与原 `resumeSessionFile`，结果无 “no active session”。
- `PI_CODING_AGENT_DIR=<本次临时目录>/resume-fix/agent node --test --test-name-pattern 'resume after restart' extensions/agent-tasks/__tests__/tool-waits.test.ts`：修复前 stash index.ts 后退出 1、2/2 失败；修复后退出 0、2/2 通过。
- `PI_SDK_DIR=<已有 SDK> PI_CODING_AGENT_DIR=<本次临时目录>/main-check-agent pnpm run check` 退出 0、1997/1997；`git diff --check` 退出 0。
- 提交：`42f10d4` fix(agent-tasks): allow top-level resume of restored subagents。
- 真实终端中未额外驱动该工具恢复（离线 provider 需脚本化恢复回合）；证据为工具层回归，非 TUI。

临时目录 `/tmp/subagent-session-storage.EBqLJu/`（隔离会话、fixture 和检查日志）暂保留供复查；两个 Pi 进程已正常退出，test tmux server 已结束，未宣称临时目录清理完成。

## 约束

- 不迁移旧子会话；不修改 Pi 安装目录；不 push。
