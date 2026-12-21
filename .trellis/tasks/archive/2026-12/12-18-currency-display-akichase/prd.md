# 统一费用展示币种（status-bar / task-ui / agent-tasks）

## 目标

在不改变 Pi 底层 `models.json` 与 `usage.cost`（USD）语义的前提下，为 `my-pi-preset` 提供统一的展示层币种与汇率配置，使 `status-bar`、`task-ui` 与 `agent-tasks` 的所有用户可见费用展示一致支持切换为 CNY（`¥`）或其他自定义币种。

## 范围

### 包含
1. **共享配置与格式化模块**（`extensions/shared/cost-display.ts`）：
   - 读取 `<agentDir>/cost-display.json`（遵循 `PI_CODING_AGENT_DIR`，默认 `~/.pi/agent/cost-display.json`）。
   - 代码默认配置为 `USD`（`symbol: "$"`，`rate: 1`），确保无配置文件或隔离测试环境下向后兼容。
   - 内置预设币种：`USD`（`$` / `1`）、`CNY`（`¥` / `7`）；支持显式覆盖 `symbol` 和 `rate`，以及任意自定义币种代码。
   - 提供纯函数换算与格式化接口，分别满足 `status-bar`、`task-ui` 和 `agent-tasks` 的展示精度与样式习惯。
2. **三处展示层统一接入**：
   - `extensions/status-bar.ts`：第三行累计费用与空态占位符使用统一币种符号与换算金额。
   - `extensions/task-ui/`（`detail-view.ts` / `panel.ts` / `owner.ts`）：任务详情头部的 `Usage Σ` 与 workflow `Tokens` 费用展示使用统一币种。
   - `extensions/agent-tasks/`（`activity.ts` / `index.ts`）：工具结果卡片、通知、workflow 汇总及状态视图中的 `formatCost` 使用统一币种。
3. **预设默认配置**：
   - 在 `pi-preset.json` 的 `files` 中新增 `cost-display.json`：`{ "currency": "CNY", "rate": 7 }`。
4. **文档与测试**：
   - 单元测试覆盖配置加载/校验/降级、三套格式化函数以及 `status-bar`、`task-ui`、`agent-tasks` 的端到端渲染。
   - 更新 `docs/extensions/status-bar.md`、`docs/extensions/task-composition.md` 与 `docs/preset.md`。

### 不包含（明确排除）
- 不修改 Pi 底层 `models.json`、`usage.cost`、`/session` 的 USD 语义。
- 不修改 `agent-tasks` 面向模型的 `<estimated_cost_usd>` XML 字段（该字段显式带 `_usd` 后缀，保持 USD）。
- 不新增交互式 `/currency` 命令。
- 不引入联网汇率查询。
- 不自动执行个人机器 `pi update` / `sync.mjs` 安装操作。

## 验收标准

1. 未配置 `cost-display.json` 时，所有三处 UI 默认展示 `$` 且数值与原逻辑完全一致。
2. 配置 `{"currency": "CNY", "rate": 7}`（或仅 `{"currency": "CNY"}`）时：
   - `status-bar` 显示 `¥`（含空态 `↑– ↓– ¥–`）及按 `× 7` 换算后的金额；
   - `task-ui` 详情面板的 `Usage Σ` / `Tokens` 显示 `· ¥...`；
   - `agent-tasks` 的 `formatCost` 展示 `~¥...` / `<¥0.0001`。
3. 非法 JSON、非法 `rate`（`<= 0` / `NaN` / `Infinity` / 非数字）、非法 `symbol`（空串或含控制字符）时安全降级，不抛异常，不破坏渲染。
4. 渲染循环中不发生文件 I/O（配置在会话激活时读取并缓存于实例作用域）。
5. `pi-preset.json` 通过 `scripts/pi-manifest.test.mjs` 与 `scripts/sync.test.mjs`。
6. `pnpm check`（含 `typecheck` 与完整测试套件）以及聚焦自然退出测试全部通过。

## 授权边界

- 当前处于规划阶段；本 PRD 仅记录需求与范围，尚未获得实现授权。
- 获得实现授权后，按 `implement.md` 分阶段执行并本地提交每个已验证阶段；不执行 push、历史改写或个人环境安装。
