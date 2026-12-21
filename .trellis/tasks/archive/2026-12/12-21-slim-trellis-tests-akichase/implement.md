# 设计与实施计划：瘦身 Trellis 测试集

## 阶段 1：删除 A 类测试 + 调整测试运行配置与 Spec
- 删除 11 个 A 类测试文件。
- 更新 `package.json`：`test` 使用 `--test-concurrency=4 --test-timeout=30000`，`test:low-cpu` 使用 `--test-concurrency=2 --test-timeout=30000`。
- 更新 `scripts/test-modes.test.mjs` 断言新并发与超时参数。
- 更新 `.trellis/spec/testing/index.md` 与 `.trellis/spec/development/trellis-resource-provenance.md`。
- **验证**：`pnpm run typecheck && node --test scripts/test-modes.test.mjs`
- **提交检查点**：阶段 1 验证通过后提交。

## 阶段 2：裁剪 B 类 4 个重型测试文件并做全量 `pnpm run check` 实测
- 逐个阅读并裁剪 `runtime-contracts.test.mjs`、`dispatch.test.mjs`、`initialization.test.mjs`、`agent-context-integration.test.mjs`，保留核心回归与 spec 明确依赖的用例（如两分支子任务合并、dispatch 并发/模型透传/stale 清理、fresh init & update）。
- **验证**：运行 `pnpm run check`（记录真实耗时与通过数）。
- **提交检查点**：阶段 2 验证通过后提交。

## 进度记录

- **阶段 1（已提交 `e14be50`）**：删除 11 个 A 类一次性/历史迁移/文档正则测试文件（-1321 行），将 `package.json` 测试并发从 8 降到 4（`test:low-cpu` 降到 2）并添加 `--test-timeout=30000`，同步更新 `scripts/test-modes.test.mjs`、`.trellis/spec/testing/index.md` 与 `.trellis/spec/development/trellis-resource-provenance.md`。
  - 验证：`pnpm run typecheck` PASS、`node --test scripts/test-modes.test.mjs` 1/1 PASS。
- **阶段 2（本次提交）**：裁剪 4 个 B 类重型测试文件保留核心回归路径：
  - `extensions/trellis/__tests__/runtime-contracts.test.mjs`：29 条 → 11 条核心生命周期/父子任务/两分支合并/分支保护/基线 provenance 校验。
  - `extensions/trellis/__tests__/dispatch.test.mjs`：10 条 → 6 条核心并发/worktree/模型透传/stop 清理/stale 清理/research 共享任务。
  - `extensions/trellis/__tests__/initialization.test.mjs`：15 条 → 5 条核心 fresh init/clone join/username 校验/read-only 防护/managed blocks。
  - `extensions/trellis/__tests__/agent-context-integration.test.mjs`：12 条 → 5 条核心角色注入/会话隔离/子任务绑定/linked worktree/research 启动。
  - 验证：全量 `pnpm run check`（`typecheck` + 全部测试）**1947 pass / 0 fail / 0 skipped / 0 timeout**，总耗时 **74.7s**（此前 8 并发曾卡死超过 26 分钟）。
