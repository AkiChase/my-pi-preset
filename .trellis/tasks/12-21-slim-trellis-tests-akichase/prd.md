# 需求文档：瘦身 Trellis 测试集与优化测试运行配置

## 背景与目标

`extensions/trellis/__tests__/` 当前包含 36 个测试文件，占全仓库测试总耗时与 CPU/IO 压力的主要部分（大量一次性历史迁移、chmod/provenance 审计、红队边缘矩阵测试反复创建临时 Git 仓库并拉起 `python3` / `git` 子进程），且 `package.json` 默认并发为 8 且无单用例超时保护，容易在高并发下长时间卡顿。

本任务按已确认的 **A + B** 方案瘦身 Trellis 测试集，并优化测试运行配置，在保留核心功能回归保护的前提下显著降低全量 `pnpm run check` 的资源占用与耗时。

## 范围

1. **A 类直接删除（11 个一次性/历史迁移/文档正则测试文件）**
   - `extensions/trellis/__tests__/resource-hash-only.test.mjs`
   - `extensions/trellis/__tests__/init-review.test.mjs`
   - `extensions/trellis/__tests__/manifest-provenance.test.mjs`
   - `extensions/trellis/__tests__/read-content-identity.test.mjs`
   - `extensions/trellis/__tests__/adopt-project.test.mjs`
   - `extensions/trellis/__tests__/adopt-block.test.mjs`
   - `extensions/trellis/__tests__/apply-template.test.mjs`
   - `extensions/trellis/__tests__/unsupported-runtime.test.mjs`
   - `extensions/trellis/__tests__/diagnostic-runtime.test.mjs`
   - `extensions/trellis/__tests__/workflow-policy.test.mjs`
   - `extensions/trellis/__tests__/worktree-protocol.test.mjs`

2. **B 类裁剪冗余用例（保留 4 个核心测试文件的主路径回归）**
   - `extensions/trellis/__tests__/runtime-contracts.test.mjs`：保留核心生命周期（`create`/`start`/`current`/`deactivate`/`archive`）、父子任务与两分支无冲突合并、分支保护、基础校验与 provenance 静态检查；裁剪重复的 symlink 越权矩阵与旧 workspace 迁移演练。
   - `extensions/trellis/__tests__/dispatch.test.mjs`：保留核心 dispatch 并发、worktree 隔离、显式模型/默认任务/多行 prompt、stop 与 shutdown 租约清理、stale 清理与 planning research 共享任务；裁剪重复的漂移与极端异常组合。
   - `extensions/trellis/__tests__/initialization.test.mjs`：保留 fresh init、supported clone/update、managed blocks 与基本冲突校验；裁剪重复的中断恢复与伪造操作矩阵。
   - `extensions/trellis/__tests__/agent-context-integration.test.mjs`：保留角色注入、多会话隔离、子任务绑定与 research 启动、linked worktree 本地材料读取；裁剪重复的伪造 header/symlink 演练。

3. **测试运行配置与规范同步**
   - `package.json`：`test` 改为 `--test-concurrency=4 --test-timeout=30000`，`test:low-cpu` 改为 `--test-concurrency=2 --test-timeout=30000`。
   - 更新 `scripts/test-modes.test.mjs` 以匹配新的并发与超时契约。
   - 更新 `.trellis/spec/testing/index.md` 与 `.trellis/spec/development/trellis-resource-provenance.md` 中对已删测试和并发配置的引用。

## 排除项

- 不修改任何产品源码（`extensions/` 下非 `__tests__` 文件）。
- 不删除轻量的核心单测（如 `source-executions.test.mjs`、`task-browser-*.test.mjs`、`task-count.test.mjs`、`worktree-*.test.mjs`、`dispatch-params.test.mjs`、`skill-resources.test.mjs`、`agent-documents.test.mjs`）。

## 验收标准

- `pnpm run check`（全量 typecheck + 全部测试）稳定通过，无挂起、无超时，且总耗时与资源占用较改造前显著下降。
- `scripts/test-modes.test.mjs` 通过并验证 `--test-concurrency=4`/`2` 与 `--test-timeout=30000`。
- `.trellis/spec/` 中无指向已删除测试文件的失效引用。
