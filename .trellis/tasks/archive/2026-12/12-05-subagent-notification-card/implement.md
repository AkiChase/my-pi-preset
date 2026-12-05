# Implementation Plan

执行方式：用户授权派发 `trellis-implement`，模型为 `mp-chat/step-5-working`，按 Stage 顺序逐个派发；主会话负责审查、验证和提交。implement.jsonl 已整理；check.jsonl 有意留空（主会话自查），start 时使用 `--allow-empty-context`。子 Agent 的原始输出写到仓库外临时目录，不提交。

## Stage 1：统计写法统一（R1、R2、R7）

- `extensions/agent-tasks/src/activity.ts`：`formatTokens` 改为复数 `tokens`；`formatTurns` 改为 `N turns` / `N/M turns`；`formatMs` 改为复用 `workflow/progress.ts` 的 `formatDuration(ms)` 规则（注意命名冲突：activity 里的 `formatDuration(start, end)` 保留签名，内部改用新规则）。
- `extensions/agent-tasks/src/index.ts`：`stats()`/`runtime` 行使用新函数；更新过时注释。
- 测试：更新 `extensions/beautify/__tests__/registered-agent.test.ts` 中 `↻` 断言，必要时更新其他依赖旧格式的断言。
- 验证：`pnpm run typecheck`；`node --test extensions/beautify/__tests__/registered-agent.test.ts extensions/agent-tasks/__tests__/*.test.ts`。
- 提交：`refactor(agent-tasks): align subagent stat wording with task-ui`

## Stage 2：完成通知卡片 + 恢复描述（R3–R6）

- `src/types.ts`：`NotificationDetails.type?: string`。
- `src/index.ts`：`buildNotificationDetails` 填 `type`；用 `createNotificationCard` 重写 `subagent-notification` 渲染器，多 Agent 时用 `Container` 堆叠卡片，费用汇总行放在最上面。
- `src/agent-manager.ts`：`hydratePersistentAgents()` 使用 `entry.description ?? fallback`。
- 测试：新增 `extensions/agent-tasks/__tests__/notification-card.test.ts`，覆盖 AC1–AC5、AC7；恢复描述补充到 `subagent-registry.test.ts` 或 `history.test.ts` 的现有恢复用例。
- 验证：`pnpm run typecheck && pnpm test`。
- 提交：`feat(agent-tasks): render subagent notifications as shared cards`

## 风险 / 回滚

- 面向模型的文本措辞会变（`442.8k tokens`、`6m45s`），不影响协议字段（`<usage>` XML 仍是原始数值）。
- 每个 Stage 单独提交，可单独回滚。

## 进度记录

### Stage 1（已完成）

- 实现：`trellis-implement`（step-5）。首次聚焦测试 exit 1（`formatTurns(1, 50)` 输出 `1/50 turn`），修正后复跑 typecheck exit 0、`registered-agent` + agent-tasks 测试 352/352 通过。
- 审查：`trellis-check`（step-5）PASS，自修两处单复数（`index.ts:1967` `1 tool use`、`index.ts:2460` `Tool use: 1`）；typecheck exit 0，beautify + agent-tasks + task-ui 测试 596/596 通过。
- 主会话复核纠正：实现时删掉了 `registered-agent.test.ts:110` 的"显式后台启动不显示进度"断言，已恢复为匹配新写法（`N turns` / `N/M turns`）；`agent-runner.ts:336` 注释去掉已过时的 widget 说法。复跑 `registered-agent` + `activity-format` 5/5 通过，typecheck exit 0。

### Stage 2（已完成）

- 实现：`trellis-implement`（step-5）未完成即被用户停止（运行 3973s）。原因：测试里 `while (!dialog) await Promise.resolve()` 微任务死循环，使前台 `node --test` 卡住 62 分钟；当前运行的已安装 preset（`~/.pi/agent/git/.../my-pi-preset` @ `e85c353`）不含 `4b6d2bf` 等待上限，所以前台 bash 等待没有在 600s 时释放。
- 主会话接手：移除通过对话框切换 `showCost` 的做法，改为每个 fixture 写入 `agent-tasks.json`；补全状态色调测试循环里缺失的断言；修正 `443k` → `443.0k`；修正 outputPad 断言（应检查框内标题行）并补充汇总行 outputPad 断言；合并重复的 `pi-tui` import；多 Agent 汇总行按 `outputPad` 缩进。
- 验证：typecheck exit 0；`notification-card` + `history` 首次 12/13（outputPad 断言错误），修正后 13/13；全量 `pnpm test` 首次 exit 1（隔离 agent 目录后 `link-pi-sdk` 找不到 SDK，属环境问题），设置 `PI_SDK_DIR` 后重跑 exit 0，2177/2177 通过。
- 审查：`trellis-check`（step-5）PASS，无修改；typecheck exit 0，agent-tasks + beautify + task-ui 测试 602/602 通过，`git diff --check` exit 0。
