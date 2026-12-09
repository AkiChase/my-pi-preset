# Implement 记录

执行者：主会话直接实现、主会话自检。

## 阶段

原计划 Stage 1（TS）/ Stage 2（Python + baseline）合并为单一阶段并一次提交：两侧共用记录目录布局，`dispatch.test.mjs` 通过真实 Python CLI 同时驱动两侧（例如 source 执行阻止 `worktree.py create`），拆开会留下互不兼容的中间提交。

## 改动

- `extensions/trellis/lib/execution-records.ts`（新）：准入、目录列举、删除、owner 存活与宿主令牌。
- `extensions/trellis/lib/source-executions.ts`、`executions.ts`：每次派发一个 `<requestId>.json`；列举 / 写入 / 删除 / 清理过期。
- `extensions/trellis/lib/subagent-rpc.ts`：准入改用 `admit`；终态、会话关闭删除记录；stop 停止任务全部运行中执行；移除跨宿主对账与待发布队列；tool 描述同步。
- `extensions/trellis/runtime/pi_trellis_worktree/records.py`、`manager.py`：多记录读取、owner 存活判断、status `executions`、recover 删除死亡 owner 记录、remove 删除记录目录。
- `extensions/trellis/resources/runtime-baseline.json`：两个 Python 文件 sha256 与 `releaseId`（`pi-trellis-runtime-v1-e427dacb…`）。
- `extensions/trellis/protocol/worktree-execution.md`：停止/恢复语义。
- `.trellis/spec/development/index.md`：执行记录契约。
- 测试：`source-executions.test.mjs` 重写；`dispatch.test.mjs`、`worktree-cli.test.mjs`、`preparation.test.mjs` 更新为新语义，新增并发 research、过期记录、非法记录用例并加入 smoke 集合。

## 验证（2026-12-09，隔离 `PI_CODING_AGENT_DIR` 临时目录）

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | PASS |
| `DISPATCH_ALL=1 node --test extensions/trellis/__tests__/source-executions.test.mjs extensions/trellis/__tests__/dispatch.test.mjs extensions/trellis/__tests__/worktree-cli.test.mjs`（临时放开 dispatch 全部用例，含非 smoke；开关已移除） | 首次 FAIL 1：并发用例用了只预录 implement/check 角色的 `stateFixture`，改用真实查询 fixture 后 PASS 50/50 |
| `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` | PASS 47 |
| `node --test extensions/trellis/__tests__/*.test.mjs extensions/shared/scroll-panel/__tests__/*.test.ts`（自然退出） | 首次 FAIL 1：`preparation.test.mjs` 使用非 UUID requestId；修正后该文件 PASS，随后全量通过 |
| `pnpm check` | PASS 2207/2207，exit 0 |

## 运维

- 已删除本仓库 `.trellis/.runtime/pi-trellis/` 下全部旧格式记录（43 个 source 记录 + 1 个 managed 记录；其中 `10-14-subagent-parent-messaging` 为 owner 已死的 `unknown`，即本次修复的卡死场景）。
- 本仓库部署的 `.trellis/scripts/` 尚未更新（需通过 Update resources，单独确认）；更新前，新版本扩展会因 runtime release 不一致拒绝 dispatch。

## 阶段 2：任意角色并发 + 提醒（用户追加批准）

- `execution-records.ts`：`admit()` 替换为 `concurrencyNotice()`；`subagent-rpc.ts` 去掉角色准入，派发结果追加同任务其他运行中执行；tool 描述同步。
- 测试：并发用例改为 `any roles share a task, report each other and stop together`（两种模式；含生命周期操作仍被阻止、锁内终态只删自身、stop 全部）；原先断言拒绝并发的用例改为断言提示文本。
- protocol、spec、PRD、design（2.4 节）同步。

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | PASS |
| `DISPATCH_ALL=1 node --test …/source-executions.test.mjs …/dispatch.test.mjs …/worktree-cli.test.mjs …/preparation.test.mjs`（临时开关，已移除） | PASS 53/53 |
| `node --test extensions/trellis/__tests__/*.test.mjs`（自然退出） | PASS 503 |
| `pnpm check` | PASS 2207/2207 |
