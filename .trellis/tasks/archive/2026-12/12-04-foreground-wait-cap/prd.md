# bash 与 wait 的前台等待上限

## Goal

让 agent 不会被单个 bash 命令或一次 wait 无限期卡住：前台等待到达可配置上限后自动转为"后台运行/释放等待"，**不终止执行**，并明确告诉模型"还在跑、稍后取结果"。用户价值：长任务不再冻结 agent 回合，同时保留现有后台通知与结果消费语义。

## Background（已确认事实）

- bash 前台模式：`background_after_seconds=-1` 等到命令结束或手动 `/task-detach`；`>0` 等 N 秒后转后台；`0` 立即后台。见 `extensions/process-tasks/tools/bash.ts`、`tools/bash-params.ts`。
- 旧的全局默认阈值 `timeoutMs` / `PROCESS_TASKS_TIMEOUT_MS` 已在 `10-17-bash-memory-nullable-controls` 中退役，当前 `-1` 没有任何上限；旧名字仍会给出 retired 警告（`extensions/process-tasks/config.ts`）。
- 转后台机制已存在：`lease.detach("timeout")` → `onDetach` 把 job 标记为 backgrounded，进程继续运行，结束后自动通知；文案在 `tools/bash.ts`（`outcome.reason === "manual" | "timeout"`）。
- 其他 wait 同样无上限：`process_manage action=wait`（`extensions/process-tasks/management.ts`）、`agent_manage action=wait`（`extensions/agent-tasks/src/management.ts`）、workflow wait（`extensions/agent-tasks/src/workflow/management.ts`），都通过 `TaskCoordinator.registerWait`（`extensions/task-ui/coordinator.ts`）。
- `DetachReason = "manual" | "timeout" | "message"` 已存在（`extensions/task-ui/types.ts:178`），无需新增枚举值。
- 组合根 `extensions/task-composition.ts` 已加载 `task-ui.json`（`extensions/task-ui/config.ts`），并创建唯一的 `TaskCoordinator`。
- 非交互模式（`-p` / 无 TTY）由 `detectNonInteractive` 判定（`extensions/process-tasks/lifecycle.ts:411`），当前拒绝正数阈值。
- 模型可见描述分布：`tools/bash.ts` 的 `promptGuidelines`、`tools/bash-params.ts` 的 schema description、`extensions/runtime-tasks/tools.ts` 的 `processGuidance` / `agentGuidance`。

## Requirements

### R1 统一的前台上限（默认 600 秒）

- `task-ui.json` 新增数值键 `waitCapSeconds`（默认 600，`0` 表示关闭上限），非法值给出警告并回退默认，沿用 `task-ui/config.ts` 现有解析风格。
- 上限由 `TaskCoordinator` 对所有 `registerWait` 统一执行：注册时挂一个 `unref()` 的 `setTimeout`，到期 `detach("timeout")`；`complete`/`detach`/`interrupt`/`dispose` 一律清理计时器。
- 上限只释放等待，绝不停止或重启执行。

### R2 bash 前台等待服从上限

- 有效阈值 = `-1` → 上限；`>0` → `min(请求值, 上限)`；`0` → 立即后台（不变）。
- 删除 `runForeground` 里自建的 `timeoutTimer`，改由协调器计时，避免双计时器；转后台后的结果文案与 job 生命周期保持现状（`outcome.reason === "timeout"` 分支）。
- `MAX_BACKGROUND_AFTER_SECONDS`（2147483.647）仍是参数上界；超出上限的请求值被夹到上限而非报错。

### R3 非交互模式不设上限

`detectNonInteractive` 为真时上限视为关闭（`0`），与"非交互前台等到完成"的现有契约一致；不引入新的拒绝分支。

### R4 其他 wait 到期给出可区分文案

- `process_manage action=wait`：到期返回 `wait_outcome: "released"`，正文区分"到达等待上限"与"用户释放"。
- `agent_manage action=wait`（subagent/workflow）：同上；未完成的执行状态不变。
- 不新增 `wait_outcome` 枚举值（`extensions/runtime-tasks/contracts.ts` 的白名单与 beautify 渲染不扩），保持 schema/校验成本不变。

### R5 模型可见参数与描述的调整方式

- **不新增任何工具参数**，不新增枚举值，不新增示例行。
- 描述只做等长替换性质的语义更新：
  - `tools/bash.ts` `-1` 那条 bullet：`wait until completion or manual /task-detach` → 补上"或到达配置上限"。
  - `tools/bash-params.ts` `background_after_seconds` 描述：同一句补充。
  - `runtime-tasks/tools.ts` `processGuidance` 的 wait bullet、`agentGuidance` 的 wait 段落：各加一处"或被等待上限释放"。
- 体积预算：每个工具描述净增 ≤ 120 字符（约 30 token），不引入"参数教学"或迁移叙述；`schema` 不增加字段（性能与缓存友好）。

### R6 运行时开销

- 每个活跃 wait 至多一个 `unref()` 计时器；bash 路径净增 0 个计时器（替换原有自建计时器）。
- 不新增轮询、不新增 `changed()` 广播、不在稳态路径分配新对象。

## Acceptance Criteria

- [ ] `task-ui.json` 未配置时上限为 600 秒；`waitCapSeconds: 0` 关闭；负数/非数字给出警告并使用默认值。
- [ ] 交互模式下 `background_after_seconds=-1` 的命令超过上限后自动转后台：原 PID 存活、日志继续增长、返回文案说明在后台运行并给出 task id、完成后仍按现有机制投递通知。
- [ ] 交互模式下 `background_after_seconds=3600` 实际等待被夹到 600 秒。
- [ ] 非交互模式下前台等待不因上限被释放（保持等到完成）。
- [ ] `process_manage action=wait` 与 `agent_manage action=wait` 超过上限时返回 `wait_outcome: "released"`，正文含"到达等待上限"字样，执行状态未变更，且其后的 `status`/`output`/`wait` 仍可用。
- [ ] 到期释放不被误判为完成或取消：不消费终态结果、不重复通知。
- [ ] 工具注册参数集不变（`bash` 仍只有 `command`/`background_after_seconds`/`description`；`process_manage`/`agent_manage` 字段表不变），描述净增 ≤ 120 字符/工具。
- [ ] `pnpm run typecheck` 与相关 `node --test` 套件通过；新增配置、协调器、bash、process/agent wait 的回归测试。

## Out of scope

- 恢复 `PROCESS_TASKS_TIMEOUT_MS` 或同名旧配置语义；不做配置迁移。
- 新增每次调用的等待上限参数（如 `max_wait_seconds`）。
- 终止或降级超时执行（含 kill 超时）、改变后台通知/结果消费模型。
- monitor 的 `timeout_ms`/`wake_absent_ms` 语义。
- TUI 面板新增上限展示控件。

## Open Questions

无阻塞问题。默认 600 秒、范围 bash + 各类 wait 已由用户确认。
