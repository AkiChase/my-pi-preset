# 设计：bash 与 wait 的前台等待上限

## 1. 归属与边界

上限是"等待"的属性，不是 bash 的属性。唯一的等待注册点是 `extensions/task-ui/coordinator.ts::TaskCoordinator.registerWait`，bash 前台、`process_manage wait`、`agent_manage wait`、workflow wait、subagent 前台都经过它。因此：

- **协调器负责计时与释放**：`registerWait` 内挂一个 `setTimeout(...).unref()`，到期调用自身的 `lease.detach("timeout")`；`finish()`（`complete`/`detach`/`interrupt`/`dispose` 的唯一出口）里 `clearTimeout`。
- **配置归 `task-ui.json`**：组合根 `extensions/task-composition.ts` 已加载它并创建唯一协调器，新增键 `waitCapSeconds`（默认 600，`0` 关闭）。
- **执行与终态所有权不变**：上限只释放等待（`DetachReason = "timeout"`，`extensions/task-ui/types.ts:178` 已存在），不 stop、不重启、不消费终态、不改变通知去重。
- **非交互不设上限**：`detectNonInteractive`（`process-tasks/lifecycle.ts:411`）为真时把有效上限置 0。`process-tasks/index.ts` 的 `session_start` 处理器已经在重算 `reg.nonInteractive`，在同处同步 `coordinator.setWaitCapMs(...)`，避免第二个判定点。

协调器默认 `waitCapMs = 0`（无上限）：未显式配置时行为与今天完全一致，子会话自建协调器（`agent-tasks/src/agent-runner.ts:945`）不受影响。

## 2. 数据流

```
task-ui.json: waitCapSeconds=600
  → loadConfig()（task-composition.ts）
  → new TaskCoordinator({ waitCapMs }); / session_start 时 setWaitCapMs(非交互 ? 0 : cap)
  → registerWait(): 若 capMs > 0 且未 settled，arm unref 计时器
  → 到期: lease.detach("timeout")
  → launch 等待: registration.onDetach(reason)（bash 转后台 / agent detachRun）
     retrieval 等待: WaitOutcome.kind === "detached", reason === "timeout"
  → finish(): clearTimeout + 既有 cleanup/通知抑制逻辑
```

计时器只在 `registerWait` 时创建一次，不轮询、不订阅、不额外触发 `changed()`。

## 3. bash 前台

`extensions/process-tasks/tools/bash.ts`：

- `backgroundAfterMs` 的计算改为 `min(请求值, 上限)`；`-1` 视为"请求值 = ∞"，即使用上限。上限从协调器（`reg.coordinator`）读取，不在 bash 侧保留第二份配置。
- 删除 `runForeground` 内自建的 `timeoutTimer` 及 `requestPause("timeout")` 调用：协调器计时后，detach 走同一条 `onDetach` 路径。**bash 路径的计时器数量净增 0**。
- 保留 `QUICK_COMPLETION_MS` 快速完成窗口与 `reg.foreground` 槽位语义（手动 `/task-detach` 仍需可用）。
- 结果文案保持现有 `outcome.reason === "manual" | "timeout"` 两个分支；`"timeout"` 分支补充一句"到达前台等待上限，仍在运行、完成会自动通知"，不改 task id / 日志路径 / `structuredContent` 形状（`exit_code: 0` 仍是"运行中占位"，无需新字段）。
- 上限 ≤ 请求值时不得报错：`MAX_BACKGROUND_AFTER_SECONDS` 仍是 schema 上界，夹取是静默语义。

## 4. 其他 wait 的文案

- `extensions/process-tasks/management.ts`：`outcome.kind === "detached"` 分支按 `outcome.reason` 区分 —— `"timeout"` → `Wait released at the wait cap; target unchanged.`，`"manual"` → 现有 "released by user"。
- `extensions/agent-tasks/src/management.ts`：同样按 reason 区分；`wait_outcome` 仍为 `"released"`；`"message"` 分支不受影响。
- `extensions/agent-tasks/src/workflow/management.ts`：同规则。
- **不新增 `wait_outcome` 值**：`runtime-tasks/contracts.ts`、`runtime-tasks/tools.ts::isManagementDetails` 白名单、`beautify/tools/task-manage.ts` 判定都不需要改，避免 schema/校验/渲染三处扩散。
- subagent 前台（`registerAgentWait(..., "launch")`）在上限处 detach 时，`agent-tasks/src/index.ts` 的 detach 文案需核对 reason：若当前文案只按 `"manual"` 措辞，改为中性"仍在运行，用 agent_manage wait/output 取结果"，不新增分支数量。

## 5. 模型可见描述（性能预算）

原则：**零新增参数、零新增枚举、零新增示例**，只做语义等长替换。

| 位置 | 现状 | 调整（示意） | 净增 |
| --- | --- | --- | --- |
| `tools/bash.ts` promptGuidelines `-1` bullet | `wait until completion or manual /task-detach` | `wait until completion, manual /task-detach, or the configured wait cap` | ~+30 字符 |
| `tools/bash-params.ts` `background_after_seconds` description | 同上句 | 同上补充 | ~+30 字符 |
| `runtime-tasks/tools.ts` `processGuidance` wait bullet | `/task-detach or cancellation releases only the wait` | `/task-detach, cancellation or the wait cap releases only the wait` | ~+18 字符 |
| `runtime-tasks/tools.ts` `agentGuidance` | `/task-detach or cancellation releases a wait without stopping execution` | 同上补充 `or the wait cap` | ~+15 字符 |

约束：

- 每个工具描述净增 ≤ 120 字符；不得引入参数教学、迁移史或新例子行。
- 文案不得让模型以为上限是失败或取消；必须表达"仍在运行 + 完成自动通知 + 不要轮询"。
- 描述与 schema 一致性验证复用现有 `bash-prompt.test.ts` / `bash-schema.test.ts` 断言方式（真实注册定义，而非局部字符串）。

## 6. 兼容性与回滚

- 默认 600 秒**改变现有 `-1` 行为**（此前无上限）；`task-ui.json` 里 `waitCapSeconds: 0` 可恢复旧行为，无需迁移、不需要读旧键。
- 旧 `PROCESS_TASKS_TIMEOUT_MS` 的 retired 警告保持不变，不复用该名字。
- 回滚点：协调器改动是单一文件（`task-ui/coordinator.ts`）+ 构造参数；配置改动是单一键。任一处回退即恢复无上限。

## 7. 风险

| 风险 | 处置 |
| --- | --- |
| 模型把"转后台"误判为失败并重跑命令 | 文案显式说明"仍在运行、完成自动通知、`process_manage wait/output` 取结果"；不得出现 error 语义 |
| 到达上限后模型立即再 wait，形成空转 | 上限对重复 wait 同样生效，每回合代价有界；文案提示先做其他工作或读 output |
| 计时器泄漏导致进程不退出 | 统一 `unref()` + `finish()` 内 `clearTimeout`；测试覆盖 complete/dispose 路径 |
| 子 agent 前台 600 秒后被释放，破坏"前台拿到结果"的预期 | 释放不等于失败：记录不消费、通知仍在；核对 agent 结果文案后接受该行为（与 bash 一致） |
| 上限与 `QUICK_COMPLETION_MS`、手动 detach 竞争 | 全部走 `lease.detach`，`settled` 保证幂等；不加第二套状态 |

## 8. 备选方案（未采用）

- **每次调用新增 `max_wait_seconds` 参数**：模型不知道合理的值，会增加 schema 与 prompt 成本，且用户诉求正是"防止模型自己忘设上限"。
- **上限到期直接 kill**：违背"不终止执行"和现有后台通知模型。
- **只改 bash**：`process_manage wait` / `agent_manage wait` 同样能卡死 agent，且协调器是唯一改动点，分开做反而更贵。
- **把上限放 `process-tasks.json`**：它是 bash 侧配置，而 other waits 属于 `task-ui`/`agent-tasks`；放协调器配置避免同一语义两份来源。
