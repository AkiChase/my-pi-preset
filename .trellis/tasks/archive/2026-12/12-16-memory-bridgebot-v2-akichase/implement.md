# Implementation Plan：Memory 插件 V2

> 本任务由主会话直接实现（范围清晰且上下文完整），无需派发子 Agent；未使用的 `implement.jsonl` / `check.jsonl` 保持为空，批准启动时使用 `task.py start <task> --allow-empty-context`。

## 实施阶段与提交检查点

### Stage 1：核心布局、检索与存储引擎（`layout.ts` / `search.ts` / `paths.ts` / `policy.ts` / `store.ts`）
- **改动范围**：
  - 扩展 `extensions/memory/paths.ts`：支持 `assertInsideRoot`（拒绝路径遍历与任意层级 symlink）与 `"archive"` 替换类型。
  - 精简 `extensions/memory/policy.ts`（保留 `MemoryError`、`fail`、`checkSecrets`）。
  - 新增 `extensions/memory/layout.ts`（移植自 `local/bridgebot/src/core/memory-layout.ts`，剥离飞书群聊/Orca 逻辑）：多级 topic 规范化、Markdown frontmatter/entry 解析与确定性渲染、L0/L2 预算裁剪 `fitTopicDocToBudget` / `fitMemoryIndexToBudget`。
  - 新增 `extensions/memory/search.ts`（移植自 `local/bridgebot/src/core/memory-search.ts`）：CJK bigram + ASCII 子段混合分词与 BM25 条目级打分。
  - 重写 `extensions/memory/store.ts`：`MemoryStore` 提供 `initialize`、`add`、`update`、`forget`、`tree`、`get`、`search`、`compact`、`reconcile`、`readIndex`。
  - 更新核心单元测试：`extensions/memory/__tests__/store.test.ts`、`safety.test.ts`、`helpers.ts`，新增 `search.test.ts`、`layout.test.ts`。
- **验证命令**：
  - `node --test extensions/memory/__tests__/layout.test.ts extensions/memory/__tests__/search.test.ts extensions/memory/__tests__/store.test.ts extensions/memory/__tests__/safety.test.ts extensions/memory/__tests__/identity.test.ts`（隔离 `PI_CODING_AGENT_DIR`，自然退出）
  - `pnpm typecheck`（允许 Stage 2 未更新文件暂不阻塞前，仅在 Stage 1 内保持自身类型干净；若与 Stage 2 耦合导致整仓 typecheck 需同步，则把 Stage 1+2 保持在可编译边界或一并验证）
- **检查点**：本地提交 Stage 1（仅在整仓 `pnpm typecheck` 通过时提交；如 `tools.ts`/`prompt.ts`/`command.ts` 强依赖 `MemoryStore` 新签名，则将 Stage 1 与 Stage 2 合并为同一可编译提交，保证每次提交都通过 typecheck）。

> **耦合说明**：由于 `extensions/memory.ts`、`tools.ts`、`prompt.ts`、`command.ts`、`panel.ts` 均直接导入 `MemoryStore` 类型，为保证每次提交都满足 `pnpm typecheck` 与单测全绿，将实现拆分为 **2 个可独立编译与验证的提交阶段**：

### 实际提交阶段规划

#### Stage 1：存储内核 + 6 工具 + Prompt 注入 + 跨模块适配
- **改动文件**：
  - `extensions/memory/paths.ts`、`policy.ts`、`layout.ts`、`search.ts`、`store.ts`
  - `extensions/memory/tools.ts`（注册 6 个工具：`memory_tree` / `memory_get` / `memory_search` / `memory_add` / `memory_update` / `memory_forget`）
  - `extensions/memory/prompt.ts`、`extensions/memory.ts`
  - `extensions/memory/preview.ts`、`panel.ts`、`command.ts`（同步适配新 `MemoryStore` 与新命令/TUI 树浏览，确保整个插件编译一致且功能完整）
  - 跨模块测试适配：`extensions/__tests__/tool-schema-sentinels.test.ts`、`extensions/shared/model-context/__tests__/prefix-sdk.test.ts`
- **验证命令**（均在隔离 `PI_CODING_AGENT_DIR` 下运行）：
  1. `pnpm typecheck`
  2. `node --test extensions/memory/__tests__/*.test.ts`（自然退出，无 `--test-force-exit`）
  3. `node --test extensions/__tests__/tool-schema-sentinels.test.ts extensions/shared/model-context/__tests__/prefix-sdk.test.ts`
  4. `node --test extensions/agent-tasks/__tests__/system-inheritance-sdk.test.ts`（如存在，实际按文件名核对）
- **提交检查点**：Stage 1 验证全绿后提交到本地 Git。

#### Stage 2：用户文档更新与全量回归验证
- **改动文件**：
  - `docs/extensions/memory.md`（按新架构重写用户文档：仅写当前功能、6 工具职责简述、`/memory` 命令与面板按键、存储布局与限制；严守 `agent-only-tool-usage` 与 `no-migration-user-docs`，不写参数教学和迁移历史）
  - 检查 `README.md` 与 `docs/index.md` 对 Memory 的一句话描述是否仍准确
- **验证命令**（隔离 `PI_CODING_AGENT_DIR`）：
  1. `pnpm check`（全量 typecheck + 全套测试）
  2. `git diff --check`
  3. 核对 Markdown 链接、语言规范与工作树状态
- **提交检查点**：Stage 2 验证全绿后提交到本地 Git。

## 进度与验证记录

- [x] Phase 1.0–1.2：任务创建与 `prd.md` / `design.md` / `implement.md` 编写完成
- [x] Phase 1.4：用户批准后执行 `task.py start 12-16-memory-bridgebot-v2-akichase --allow-empty-context`
- [x] Stage 1：核心实现 + 测试通过 + 本地提交（`391bc63`）
  - 首次运行 `pnpm typecheck` 发现 2 处测试文件类型小错误（`panel.test.ts`、`tools.test.ts`）与 `paths.ts:safeFile` 对未创建父目录抛出 `ENOENT`；修复后重跑：
  - `PI_SDK_DIR=<sdk> PI_CODING_AGENT_DIR=<tmp> pnpm typecheck`：PASS (exit 0)
  - `PI_SDK_DIR=<sdk> PI_CODING_AGENT_DIR=<tmp> node --test extensions/memory/__tests__/*.test.ts`（自然退出）：PASS 30/30 (exit 0)
  - `PI_SDK_DIR=<sdk> PI_CODING_AGENT_DIR=<tmp> node --test extensions/__tests__/tool-schema-sentinels.test.ts extensions/shared/model-context/__tests__/prefix-sdk.test.ts`：PASS 6/6 (exit 0)
- [x] Stage 2：用户文档更新（`docs/extensions/memory.md`）+ 全量回归验证
  - `PI_SDK_DIR=<sdk> PI_CODING_AGENT_DIR=<tmp> pnpm check`：2182/2184 PASS；2 处失败均为无关的 `extensions/trellis/runtime/**/__pycache__` 并发测试生成物干扰（`runtime-contracts.test.mjs`、`skill-resources.test.mjs`）。清理生成的 `__pycache__` 后以 `PYTHONDONTWRITEBYTECODE=1 node --test extensions/trellis/__tests__/runtime-contracts.test.mjs extensions/trellis/__tests__/skill-resources.test.mjs` 重跑：PASS 32/32 (exit 0)。
  - `git diff --check`：PASS (exit 0)
- [ ] Phase 3：等待用户验收与归档确认
