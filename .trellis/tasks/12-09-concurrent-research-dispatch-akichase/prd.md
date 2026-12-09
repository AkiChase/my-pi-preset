# 允许同一任务并发派发多个 research agent

## Goal

`trellis_dispatch` 目前对同一任务只允许一个执行（source 模式按 taskDir 只有一条 `source-executions/<hash>.json`，managed 模式按 binding 只有一条 `execution-<bindingId>.json`）。目标是允许同一任务同时运行多个执行（最初只放开 research，后经用户批准扩展到所有角色，并在派发结果中提示同任务的其他运行中执行）。

## 现状（已核实）

- `extensions/trellis/lib/source-executions.ts`：每任务单一记录文件；`sourceActive()` 判断 starting/running/unknown。
- `extensions/trellis/lib/subagent-rpc.ts`：dispatch 在加锁前、锁内两次检查 `sourceActive(readSourceExecution(identity))`，任何活动执行都会拒绝；`stop` 读取该单一记录取 agentId；终态回写 `publishPending` / `sourceOwned` 依赖单记录 + requestId 比对。
- `extensions/trellis/lib/executions.ts`：managed 模式同样单记录，`activeExecution()` 拒绝并发。
- 相关测试：`extensions/trellis/__tests__/source-executions.test.mjs`、`dispatch.test.mjs`。

## Requirements（草案）

- 准入规则（2026-12-09 用户追加批准，取代原“implement/check 独占”）：
  - 同一任务允许任意角色并发派发，source 与 managed 模式一致；
  - 派发时若该任务已有运行中执行，在返回结果中列出（角色 + agentId），由主 agent 协调文件范围；
  - worktree `prepare` / `recover` / `remove` 及 source 任务 `create` / `adopt` 仍要求无运行中执行。
- 每次执行独立记录（按 requestId），终态回写与 host 重启后的 agentId 发现按单条记录处理。
- 不兼容旧格式单记录文件；升级时由用户人工确保无运行中派发。
- 损坏/无法解析的记录保持 fail-closed（阻止派发而非忽略）。
- 中断（会话关闭、reload、进程崩溃）不得导致任务永久无法派发：会话关闭删除自身记录，owner 进程已退出的记录视为过期并自动清理。

## 已决

- `stop`：停止该任务全部活动执行，不改 tool 参数；单独停止用 `agent_manage stop`。租约仍保留到终态证据。
- 范围：source 与 managed worktree 两种模式都放开，含 Python worktree runtime（`records.py` / `manager.py`）与 runtime baseline hash。
- 设计与阶段见 `design.md`、`implement.md`。

## Acceptance Criteria（草案）

- [ ] 同一任务可连续 dispatch 两个 research，均成功启动并各自写入独立记录。
- [ ] 任意角色可并发派发；已有运行中执行时，结果提示其角色与 agentId；生命周期操作仍被运行中执行阻止。
- [ ] 各 research 终态独立回写，互不覆盖；全部终态后 implement 可派发。
- [ ] 执行结束后其记录文件被删除；串行多阶段派发后目录无残留。
- [ ] 会话关闭/reload 后可立即重新派发；owner 进程已退出的残留记录不阻止派发且被清理；其他存活进程的记录仍阻止冲突派发。
- [ ] `stop` 行为符合已决语义。
- [ ] 相关测试通过：`node --test extensions/trellis/__tests__/source-executions.test.mjs extensions/trellis/__tests__/dispatch.test.mjs`（以实际测试命令为准）。

## Out of Scope

- 不改变 research 的写权限边界（产品代码只读，`research/` 写入仍需显式授权）。
- 不新增自动调度或阶段推进。
