# Pi Trellis 工作树、会话原地切换与分支模型改造实施计划

## 实施策略

本任务横跨 Python runtime、多个 TypeScript 扩展、模板/skills 与文档，拆分为 **5 个独立可验证阶段**。每个阶段完成后执行对应测试与审查（Phase 2.2），验证通过后做一次 scoped local commit（除非用户明确要求不提交）。

> 耦合规则：修改 `extensions/trellis/runtime/`、`skills/`、`agents/`、`resources/` 时，同阶段同步更新本仓库 `.trellis/` 部署与 `template-baseline` / manifest hash，保证单阶段内一致性测试通过。

---

## 阶段规划

### Stage 1：R5 彻底删除会话日志（journal）
- **目标**：清除所有 journal 代码、配置、模板与测试依赖，为后续重构减负。
- **主要改动**：
  - 删除 `extensions/trellis/runtime/add_session.py` 及 `.trellis/scripts/add_session.py`；
  - 清理 `common/session_context.py`、`common/config.py`、`common/trellis_config.py`、`common/developer.py`、`init_developer.py`、`extensions/trellis/index.ts` 中的 journal 逻辑、`Journal:` 启动行、`session_commit_message`、`max_journal_lines`；
  - 清理 `journal.gitattributes`、`workspace-index.md`、`initialization/` manifest 与 baseline；
  - 更新 `trellis-finish-work` skill 与 `Check`/`Update resources` 对遗留 `.trellis/workspace/` 的只读提示；
  - 同步更新对应 Python / Node 测试。
- **验证命令**：
  ```sh
  python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
  node --test extensions/trellis/__tests__/*.test.mjs
  ```
- **Commit checkpoint**：`refactor(trellis): remove session journal subsystem`

### Stage 2：R2 原地 `cd`、方案 A 保缓存与跨扩展 `cwd` 适配
- **目标**：实现可独立测试的会话原地 `cd` 能力、方案 A 前缀缓存保护、跨扩展活跃任务拦截，以及 `agent-tasks`/`process-tasks`/`memory` 的 `cwd` 适配。
- **主要改动**：
  - 新增 `extensions/session-cd.ts` 与 `extensions/session-cd/`（头部校验与原子改写、回滚、`/cd` 命令、内部切换触发、`before_agent_start` 方案 A 首条 system prompt 钉住与尾部 `<cwd-changed>` 消息、`withSession` 非阻塞续跑）；
  - `extensions/task-composition.ts` 增加 `runtime-tasks:query-active` 活跃任务查询事件；
  - `extensions/memory.ts` 去重 key 改按 `projectIdentity.id`；
  - `extensions/agent-tasks/src/output-file.ts` 去掉 `encoded-cwd` 层；梳理 `agent-tasks` 与 `process-tasks` 的 `process.cwd()` 依赖；
  - 补充 `session-cd`、`memory`、`agent-tasks`、`task-composition` 单元测试（含 `onPayload` 前缀缓存字节对比测试与自然退出测试）；
  - 在隔离临时目录执行交互 TUI 实测，验证 `/cd`、工具 `terminate: true` + `agent_settled` 续跑、删除目录后 `/resume` 降级。
- **验证命令**：
  ```sh
  node --test extensions/session-cd/__tests__/*.test.ts extensions/memory/__tests__/*.test.ts extensions/agent-tasks/__tests__/*.test.ts extensions/process-tasks/__tests__/*.test.ts scripts/pi-manifest.test.mjs
  pnpm typecheck
  ```
- **Commit checkpoint**：`feat(session-cd): add in-place session cd with prompt-cache preservation`

### Stage 3：R1 + R4 + R6 检出目录自持与移除中心目录模式
- **目标**：让任意关联工作树原生独立运行 Trellis，彻底拆除中心目录 / binding / marker，保留并发派发追踪与归档分支保护，提供旧 runtime 记录诊断与一次性清理。
- **主要改动**：
  - Python runtime：解除 `source_for` 对未绑定关联工作树的拒绝，以当前检出目录为项目根；保留 `.trellis/.developer` 回退到主工作区；保留保护分支与 `task.branch` 逻辑；新增旧版 runtime 记录探测与 `cleanup-legacy`；
  - TypeScript 扩展：移除 `lib/bindings.ts`、`lib/executions.ts` 及 `worktree-query.ts` / `subagent-rpc.ts` / `index.ts` 中的双根与 binding 逻辑；保留 `source-executions.ts` 单目录并发派发追踪；`index.ts` 增加 `<trellis-workflow>` 内容 hash 去重与 `session_shutdown` 模块级缓存清理；`/trellis-init` Check 与启动概览接入旧记录诊断；
  - 同步更新对应 Python / fake-pi 测试。
- **验证命令**：
  ```sh
  python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
  node --test extensions/trellis/__tests__/*.test.mjs
  ```
- **Commit checkpoint**：`refactor(trellis): switch to checkout-local materials and remove central bindings`

### Stage 4：R3 `worktree.py` 重做与 agent“创建并切入”工作树工具
- **目标**：重做与任务解耦的 `worktree.py`（`create`/`init`/`list`/`remove`），并在 Trellis 扩展提供 agent 自动建工作树并原地 `cd` 的工具。
- **主要改动**：
  - 重写 `extensions/trellis/runtime/pi_trellis_worktree/` 与 `worktree.py`：实现 `create --no-track` + `post_create` 指令列表 + 可选 `--task`、`init`、`list`、`remove`（干净 + 已合并 + 非当前目录 + `--delete-branch` 保护），删除 `prepare`/`adopt`/`recover`；
  - 在 `common/config.py` 支持 `worktree.dir` 与 `worktree.post_create` 配置；
  - 在 `extensions/trellis/` 注册工作树切换/创建并切入工具，对接 `session-cd` 的 `terminate: true` + `agent_settled` 切换链路；
  - 新增真实 Git 仓库 Python 集成测试（`create`/`init`/`list`/`remove` 与双工作树并发建任务归档无冲突合并）。
- **验证命令**：
  ```sh
  python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
  node --test extensions/trellis/__tests__/*.test.mjs
  ```
- **Commit checkpoint**：`feat(trellis): redesign worktree lifecycle CLI and auto-enter tool`

### Stage 5：协议、模板、Skills、文档同步与全量回归
- **目标**：对齐所有面向模型与用户的文档/资源、刷新本仓库 `.trellis/` 部署与 baseline，跑通全量检查。
- **主要改动**：
  - 重写 `extensions/trellis/protocol/worktree-execution.md`；
  - 更新 `workflow.md` 模板、`trellis-start` / `trellis-finish-work` / `trellis-meta` skills、`trellis-*` 角色定义；
  - 更新 `docs/` 与 README（中文用户文档，不写迁移历史、不写 agent-only tool 参数教学）；
  - 同步本仓库 `.trellis/` 与 `.pi/` 资源及 runtime baseline；
  - 全量隔离回归检查。
- **验证命令**：
  ```sh
  python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
  # 隔离临时 agent_dir 下运行全量检查
  pnpm check
  git diff --check
  ```
- **Commit checkpoint**：`docs(trellis): update workflow, skills, protocol and user docs for checkout-local worktree model`

---

## 执行记录

### Stage 1（R5：彻底删除会话日志 journal）
- 执行方式：`trellis-implement`（`agent_trellis_implement_0_16ddc954`，`mp-chat/step-5-working`）实施，主会话复核并修复 `extensions/trellis/index.ts` `tool_result` 正则残留空分支 `|)`（`trellis_dispatch` 派发 `trellis-check` 因当前已加载扩展仍是旧 releaseId 而被安全拒绝，改为按工作流由主会话复核）。
- 验证命令与结果：
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → **PASS**（exit 0，48 tests）
  - `node --test extensions/trellis/__tests__/*.test.mjs` → **PASS**（exit 0，499 tests）
  - 修复正则后复跑 `node --test extensions/trellis/__tests__/model-context.test.mjs extensions/trellis/__tests__/runtime-contracts.test.mjs && pnpm typecheck && git diff --check` → **PASS**（exit 0）
- 遗留 `.trellis/workspace/` 未自动删除，已增加只读提示。
- Commit：`3320dfe`（`refactor(trellis): remove session journal subsystem`）

### Stage 2（R2：原地 `cd`、方案 A 保缓存与跨扩展 `cwd` 适配）
- 执行方式：子 agent（`agent_general_purpose_1_9e861258`，`mp-chat/step-5-working`）实施，主会话复核并修复 `extensions/session-cd/prompt-cache.ts` 中“切回基线目录或重复切目录时遗漏 `<cwd-changed>` 通知”的边界问题，补充了 A → B → A → B 回归测试。
- 验证命令与结果：
  - 隔离 `PI_SDK_DIR`/`PI_CODING_AGENT_DIR` 下 `node --test extensions/session-cd/__tests__/*.test.ts extensions/memory/__tests__/*.test.ts extensions/agent-tasks/__tests__/*.test.ts extensions/process-tasks/__tests__/*.test.ts scripts/pi-manifest.test.mjs` → **PASS**（exit 0，887 tests，含真实 `AgentSession` `onPayload` 首条 system prompt 字节不变验证）
  - 修复后复跑 `node --test extensions/session-cd/__tests__/*.test.ts && pnpm typecheck && git diff --check` → **PASS**（exit 0，37 tests）
  - 交互 TUI 实测延后至 Stage 4/5 串起完整 worktree 自动切换后统一执行（NOT_RUN）。
- Commit：`ad05f60`（`feat(session-cd): add in-place session cd with prompt-cache preservation`）

### Stage 3（R1 + R4 + R6：检出目录自持与移除中心目录模式）
- 执行方式：子 agent（`agent_general_purpose_2_d67d354a`，`mp-chat/step-5-working`）实施，主会话复核。
- 主要成果：关联工作树无需 binding 直接以当前检出目录为项目根运行 `task.py`/`get_context.py`/`trellis_dispatch`；保留 `.trellis/.developer` 回退到主工作区与保护分支归档策略；移除 `bindings.ts`/`executions.ts`；新增 `<trellis-workflow>` 内容 hash 去重与 `session_shutdown` 模块缓存清理；新增旧版 v2 binding/marker 只读诊断与 `worktree.py cleanup-legacy [--confirm]`。
- 验证命令与结果：
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → **PASS**（exit 0，51 tests）
  - `node --test extensions/trellis/__tests__/*.test.mjs` → **PASS**（exit 0，479 tests）
  - `pnpm typecheck && git diff --check` → **PASS**（exit 0）
- Commit：`d0bb97a`（`refactor(trellis): switch to checkout-local materials and remove central bindings`）

### Stage 4（R3：`worktree.py` 重做与 agent“创建并切入”工作树工具）
- 执行方式：子 agent（`agent_general_purpose_3_8709bbe3`，`mp-chat/step-5-working`）实施，主会话复核。
- 主要成果：支持 `worktree.dir` 与有序 `worktree.post_create` 指令列表配置；重做 `worktree.py`（`create --no-track` + `post_create` + 可选 `--task`、`init`、`list --json`、`remove` + `--delete-branch`），移除旧 `prepare`/`adopt`/`recover`；新增 `trellis_worktree_enter` 工具（closed schema、活跃任务拦截、`terminate: true` + `agent_settled` → `requestSessionCd`）；补充真实 Git 仓库集成测试（含双工作树无冲突合并）与 fake-pi 测试。
- 验证命令与结果：
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → **PASS**（exit 0，60 tests）
  - `node --test extensions/trellis/__tests__/*.test.mjs` → **PASS**（exit 0，484 tests）
  - `pnpm typecheck && git diff --check` → **PASS**（exit 0）
- Commit：`498500e`（`feat(trellis): redesign worktree lifecycle CLI and auto-enter tool`）

### Stage 5（协议、模板、Skills、文档同步与全量回归）
- 执行方式：子 agent（`agent_general_purpose_4_ec4bb6a0`，`mp-chat/step-5-working`）实施，主会话复核。
- 主要成果：重写 `extensions/trellis/protocol/worktree-execution.md`；更新 workflow 模板、全部 Trellis skills/meta references 与角色定义并镜像同步 `.trellis/` 与 `.pi/` 及各 baseline/manifest；更新中文用户文档（含新增 `docs/extensions/session-cd.md`）与 `README.md`，清除已移除的 journal 与中心绑定文档。
- 验证命令与结果：
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → **PASS**（exit 0，60 tests）
  - 隔离 `PI_SDK_DIR`/`PI_CODING_AGENT_DIR` 下全量 `pnpm check` → **PASS**（exit 0，2232 tests，0 failed）
  - `git diff --check` → **PASS**（exit 0）
  - 交互 TUI 端到端实测待同步到本机或隔离 TUI 环境后验收（NOT_RUN）。
- Commit：`5e0e99c`（`docs(trellis): update workflow, skills, protocol and user docs for checkout-local worktree model`）

### 隔离 TUI 端到端实测（`tmux 3.6a` + `pi 1.9.0`，regular / dark / 120×35，独立 `-L` server + 临时 HOME/`PI_CODING_AGENT_DIR`/Git 仓库 + 离线 scripted provider）
- **首轮发现并修复缺陷**：首轮 Case 2 捕获到 `worktree.py create` 默认路径把 `feat/auto` 替换成了 `feat->auto`（误把 PRD 中的 `<分支名中 / 替换为 ->` 解析为 `->`）。已修复 `extensions/trellis/runtime/pi_trellis_worktree/manager.py`、`cli.py`、`.trellis/scripts/` 镜像、`extensions/trellis/lib/worktree-enter.ts`、`test_worktree_lifecycle.py` 及 `runtime-baseline.json` / `.trellis/.pi-trellis.json` 哈希，并重跑：
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → **PASS**（exit 0，60 tests）
  - `node --test extensions/trellis/__tests__/runtime-contracts.test.mjs extensions/trellis/__tests__/worktree-enter.test.mjs && pnpm typecheck && git diff --check` → **PASS**（exit 0，34 tests）
  - Commit：`6ed233c`（`fix(trellis): replace branch slash with '-' instead of '->' in default worktree path`）
- **修复后复跑隔离 TUI 三项用例（全部 PASS，`stderr=0 bytes`，独立 tmux server 与临时目录已清理）**：
  - **Case 1（手动 `/cd`）**：`/cd ./does-not-exist` 拒绝且会话头不变 → `/cd .worktree/feat-manual` 原地切换（底栏更新为 `(feat/manual)`，`sessionId` 不变，无新会话文件）→ `/cd ../..` 切回 `(main)` → `/quit` 正常退出（**PASS**）。
  - **Case 2（Agent `trellis_worktree_enter` 自动建树+切入+续跑）**：离线 scripted provider 触发 `trellis_worktree_enter(create, feat/auto)` → 自动建 `.worktree/feat-auto`（验证无 upstream）→ `terminate: true` + `agent_settled` 原地 `cd` → `withSession` 自动续跑 → `bash pwd` 实际运行在 `.worktree/feat-auto` → 会话记录验证 `sys_msgs=1`（方案 A 首条 system prompt 零变更）、`cwd_changed=1`、`memory <= 1`、单会话文件不变 → `/quit` 正常退出（**PASS**）。
  - **Case 3（删除工作树后 `/resume` 降级）**：`git worktree remove` 删除 `.worktree/feat-auto` 后用 `--session` 打开 → 正常触发 Pi 原生 `MissingSessionCwdError` 提示，回车选默认继续后进入 `repo (main)` → `/quit` 正常退出（**PASS**）。
- **未测范围（NOT_RUN）**：线上真实模型质量、物理鼠标/IME、fullscreen 模式动态 resize。

### 真实老项目升级修复（选项 A）
- 问题：既有已部署项目（如 `antirelay`）的 `.trellis/.pi-trellis.json` 包含已退役的 `.trellis/scripts/add_session.py`、`.trellis/workspace/index.md` 及旧版 runtime `sha256`，导致 `Check project` 报 `Incomplete or unknown managed resource entries` 且 `/trellis-init` 菜单阻塞 `Update resources`。
- 修复：
  - 在 `extensions/trellis/lib/initialization/resources.ts` 与 `diagnostics.ts` 中对旧版 manifest（`runtimeReleaseId !== available`）引入窄范围退役白名单（`.trellis/scripts/add_session.py`、`.trellis/workspace/index.md`），并在 `older` 分支放宽旧版 runtime `sha256` 静态校验；未知条目依然严格拒绝。
  - `Update resources` 安全删除未修改的 `add_session.py`（已修改则按冲突保留）、保留磁盘上的 `.trellis/workspace/index.md` 并仅清理 manifest 条目，同时一并清理当前目录 `.trellis/.runtime/` 下的旧版 v2 binding/marker/execution 记录（`removeLegacyRuntime`，不碰 Git 工作树和分支）；`worktree.py cleanup-legacy` 保留给 `git pull` 后的队友兜底。
  - 在 `resource-update.test.mjs` 与 `init-diagnostics.test.mjs` 补充回归测试。
- 验证：`node --test extensions/trellis/__tests__/*.test.mjs && pnpm typecheck && git diff --check` → **PASS**（exit 0，486 tests）。
- Commit：`d69475b`（`fix(trellis): support retiring old managed resources and cleaning legacy runtime in Update resources`）

### 反馈修复：`/cd` 三档上下文刷新与 `worktree.py remove` 活跃派发校验
- `/cd` 三档刷新（`extensions/session-cd/prompt-cache.ts`）：
  - 基于 Git `common-dir` 判断同源性，并在同仓库内归一化比对 `contextFiles` 与 `skills`：
    1. 同仓库且规则/技能无变化：pin `baseline` 保留缓存前缀 + 追加精简 `<cwd-changed>`；
    2. 同仓库且仅少量新增/修改（无删除、变更项 ≤ 4 且总字节 ≤ 16 KiB）：pin `baseline` + 追加变更的规则文件和 skill 差异；
    3. 跨项目、有规则/技能删除、变更超阈值或无法准确比较：不 pin `baseline`，放行 Pi 重建系统提示并刷新 `SESSION_CD_BASELINE`，同时追加精简 `<cwd-changed>`。
- `worktree.py remove` 校验 `source-executions/`（`extensions/trellis/runtime/pi_trellis_worktree/manager.py`）：
  - `_remove_target` 新增 `_check_active_source_executions`，扫描目标工作树 `.trellis/.runtime/pi-trellis/source-executions/`，存在存活 `ownerPid`、符号链接或损坏记录时阻止预览与 `--confirm` 删除；已退出进程的 stale 记录不误拦。
  - 已更新包内 `extensions/trellis/resources/runtime-baseline.json`；按用户要求未同步修改本仓库 `.trellis/`，留待用户通过 `/trellis-init → Update resources` 自行验证。
- 验证：`node --test extensions/session-cd/__tests__/*.test.ts`（39 tests）、`python3 -m unittest discover -s extensions/trellis/__tests__/python`（61 tests）、`pnpm typecheck`、`git diff --check` 全部通过。
- Commit：`91c84c3`（`fix(session-cd,trellis): add 3-tier /cd context refresh and block worktree remove on active source executions`）
