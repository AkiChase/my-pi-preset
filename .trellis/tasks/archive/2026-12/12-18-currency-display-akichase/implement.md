# 实施计划（implement.md）

## 执行方式

范围清晰、涉及文件少且耦合紧密，由主会话直接实现并自检，完成后按阶段本地提交。

## 分阶段计划

### Stage 1：共享币种配置模块与三端接入 + 预设配置 + 测试
- 新增 `extensions/shared/cost-display.ts` 与 `extensions/shared/__tests__/cost-display.test.ts`。
- 接入 `extensions/status-bar.ts` 并补充 `extensions/__tests__/status-bar.test.ts` 用例。
- 接入 `extensions/task-ui/detail-view.ts`、`extensions/task-ui/panel.ts`、`extensions/task-ui/owner.ts` 并补充 `extensions/task-ui/__tests__/panel.test.ts` 用例。
- 接入 `extensions/agent-tasks/src/activity.ts`、`extensions/agent-tasks/src/index.ts` 并补充测试覆盖。
- 更新 `pi-preset.json` 增加 `files["cost-display.json"]`。
- **验证命令**（在隔离临时 `PI_CODING_AGENT_DIR` + 既有 linked SDK 下运行）：
  - `node --test extensions/shared/__tests__/cost-display.test.ts extensions/__tests__/status-bar.test.ts extensions/task-ui/__tests__/panel.test.ts scripts/pi-manifest.test.mjs scripts/sync.test.mjs`
  - `pnpm check`
- **提交检查点**：`feat(cost-display): support configurable currency display across status-bar, task-ui and agent-tasks`

### Stage 2：用户文档更新与最终核验
- 更新 `docs/extensions/status-bar.md`、`docs/extensions/task-composition.md`、`docs/preset.md` 说明 `cost-display.json` 配置项与默认行为。
- 核验 Markdown 链接、`git diff --check` 及最终 `pnpm check`。
- **提交检查点**：`docs(cost-display): document cost-display.json currency configuration`

## 验证记录

### Stage 1（commit `2739493`）
- **隔离环境**：使用既有 linked SDK（`PI_SDK_DIR`）+ 临时目录 `PI_CODING_AGENT_DIR=$(mktemp -d)`（测试结束后已清理）。
- **聚焦自然退出测试**：
  - 命令：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" node --test extensions/shared/__tests__/cost-display.test.ts extensions/__tests__/status-bar.test.ts extensions/task-ui/__tests__/panel.test.ts scripts/pi-manifest.test.mjs scripts/sync.test.mjs`
  - 退出码：`0`（PASS）
- **全量检查**：
  - 命令：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm check`
  - 退出码：`0`（`typecheck` 通过，2190 tests / 89 suites 全部 PASS，0 fail）
- **Diff 检查**：`git diff --check` 退出码 `0`。

### Stage 2（commit `f8f47d2`）
- 更新 `docs/extensions/status-bar.md`、`docs/extensions/task-composition.md`、`docs/preset.md` 并核验相对链接与锚点（`status-bar.md#配置与限制`）。
- **Diff 检查**：`git diff --check` 退出码 `0`。

### 限制与未运行项
- 未执行真实终端 tmux TUI 外观实测，也未修改或同步个人本机 `~/.pi/agent/cost-display.json` 或执行 `pi update`（属于未授权的个人环境安装操作）。
