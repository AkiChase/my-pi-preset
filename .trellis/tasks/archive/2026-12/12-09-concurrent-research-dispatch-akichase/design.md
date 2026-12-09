# Design：同一任务并发 research 派发

## 0. 一句话

现在每个任务（或每个 worktree binding）只有**一个**执行记录文件，只要它在运行就拒绝任何新派发。改成**每次派发写一个独立记录文件**，派发时读出全部运行中的记录，按角色判断：research 之间可以共存，implement/check 必须独占。

## 1. 场景对照（改完后的行为）

| 当前运行中 | 新派发 | 现在 | 改后 |
| --- | --- | --- | --- |
| 无 | 任意角色 | 允许 | 允许 |
| research ×1 | research | **拒绝** | 允许 |
| research ×N | implement / check | 拒绝 | 拒绝 |
| implement 或 check | research | 拒绝 | 拒绝 |
| implement 或 check | implement / check | 拒绝 | 拒绝 |
| 任意运行中 | worktree prepare / recover / remove | 拒绝 | 拒绝（不变） |

"运行中"= 记录状态为 `starting`、`running` 或 `unknown`，**且 owner 进程仍存活**（见 2.1）。owner 已退出的记录视为过期，自动清理，不阻止任何操作。

## 2. 记录文件布局

| 模式 | 现在（单文件） | 改后（目录，每次派发一个文件） |
| --- | --- | --- |
| 共享目录 source | `.trellis/.runtime/pi-trellis/source-executions/<sha256(taskDir)>.json` | `.trellis/.runtime/pi-trellis/source-executions/<sha256(taskDir)>/<requestId>.json` |
| managed worktree | `.trellis/.runtime/pi-trellis/execution-<bindingId>.json` | `.trellis/.runtime/pi-trellis/executions/<bindingId>/<requestId>.json` |

- 记录内容（JSON 字段）完全不变，只是文件位置变了。`requestId` 本来就是每次派发生成的 UUID，直接用作文件名；读写前校验为 UUID 格式。
- 为什么每次一个文件，而不是一个文件里放数组：每条记录只被它自己的生命周期写（派发写 starting/running，终态事件或会话关闭时删除）。多条记录互不读改写同一个文件，就不会出现"research A 结束时把 research B 的记录覆盖掉"的竞态。
- 一个目录最多 64 条记录，超过直接报错（防止异常堆积）。
- **记录只代表“正在运行”，结束即删除**：
  - 收到 completed / failed 终态事件 → 删除该记录文件（现在是改状态后保留）。执行结果/错误从 `agent_manage` 查看，不依赖记录文件。
  - 会话关闭 / reload → 删除本会话名下的全部记录（现在是写 `unknown` 并永久阻塞）。
  - `starting` / `running` / `unknown` 在 owner 存活期间保留；owner 退出后按 2.1 自动清理。
  - `recover` 仅作为极端情况的人工兜底（见 2.1），正常中断不需要。
  - 删除前同样校验 requestId 匹配，只删自己那一条。读取时遇到刚被删除的文件（ENOENT）视为不存在。
  - 结果：目录里只有正在跑的执行。串行多阶段始终 0–1 个文件；并发 N 个 research 最多 N 个，结束后归零。残留文件本身就是“有异常执行待处理”的信号。
- worktree `remove` 时连同该 binding 的记录目录一起删。

### 2.1 过期记录：按 owner 进程存活判断（宽松策略）

依据：subagent 在 Pi 主进程内运行（`extensions/agent-tasks/src/agent-runner.ts` 进程内 `createAgentSession`），且 agent-tasks 在 `session_shutdown` 时主动 stop 全部 subagent。因此 **agent 的生命周期不会超过派发它的进程/会话**。

| 情况 | 处理 |
| --- | --- |
| 正常结束（completed/failed 事件） | 删除记录 |
| 会话关闭、`/reload` | trellis 的 `session_shutdown` 删除本会话名下的记录（`sourceOwned` / `owned` 中的全部） |
| 进程崩溃 / 被 kill，来不及删 | 记录残留；之后任何读取发现 `ownerPid` 已不存在 → 视为过期，不计入运行中；TS dispatch 在锁内顺手删除 |
| 另一个 Pi 进程仍在运行它派发的 agent | `ownerPid` 存活 → 有效，正常阻止冲突派发（记录要保护的核心场景） |
| 本会话内 spawn 回复失败/超时 | 写 `unknown`；收到终态事件或本会话关闭时删除，不会永久卡住 |
| PID 被其他进程复用导致误判存活（极少） | 人工 `worktree.py recover`，或手动删除该记录文件 |

- 存活判断：TS 用 `process.kill(pid, 0)`（ESRCH = 已退出；EPERM 等无法判断 = 视为存活）；Python 沿用现有 `owner_alive()`，规则一致。
- `ownerPid === process.pid` 但记录不在本会话内存（`sourceOwned` / `owned`）中：说明是同进程上一轮会话遗留（正常情况下已在 shutdown 时删除，此为删除失败的兜底），同样视为过期。
- Python 侧只做“过期记录不计入运行中”的判断，不删除文件；删除由 TS 或 `recover` 负责。

### 2.2 旧文件：不兼容

旧的单文件记录（`source-executions/<hash>.json`、`execution-<bindingId>.json`）新代码完全不读、不写、不删。升级前由用户人工确保没有仍在运行的派发（已确认）；残留旧文件无害，可手动删除。版本隔离由 runtime release 校验保证：改动 runtime 后 `releaseId` 变化，项目执行 Update resources 前新版本无法 dispatch。

## 2.4 追加变更：任意角色并发 + 提醒（2026-12-09 用户批准）

第 1 节表格与 3.3 节 `admit()` 已被取代：

- 同一任务允许任意角色并发派发，source 与 managed 一致。理由：共享目录中不同任务的 implement 本就可同时写同一目录，靠主 agent 分配文件范围；同任务内硬性独占没有技术必要。
- `admit()` 替换为 `concurrencyNotice(active)`：派发前（锁内、写入本条记录前）读取该任务其他运行中记录，在结果文本追加 `Also running for this task: <role> (<agentId>|agent id unknown), …. Coordinate file scope; agents share the directory.`；没有则为空。
- 运行中记录仍阻止 worktree `prepare` / `recover` / `remove` 与未绑定任务的 `create` / `adopt`；stop 仍停止全部。

## 2.3 实现差异说明（以实际代码为准）

- 公共逻辑集中在新文件 `extensions/trellis/lib/execution-records.ts`：`admit()`、目录列举 `listRecords()`（UUID 文件名、64 条上限、ENOENT 视为不存在、解析失败即报错）、`removeRecord()`、owner 存活判断 `ownerAlive()` / `isActive()`、宿主令牌 `registerHost()`。
- 同进程宿主判断不用“记录是否在本会话内存中”，而用 `globalThis` 上的存活宿主令牌集合：子 agent 会话也在同一进程加载扩展，按内存判断会把父会话的记录误判为过期；令牌集合只在宿主 `session_shutdown` 时移除对应令牌。
- 跨宿主的终态对账（`sourceExecutionForAgent`、`pending`/`publishPending` 队列）已删除：记录只由创建它的宿主删除，关闭时一并释放；残留记录由 owner 存活判断兜底。
- 记录状态只剩 `starting` / `running` / `unknown`；completed/failed/stopped 不再落盘，出现即视为格式错误。
- stop 结果 `details` 改为 `{ agentIds }`。
- 原计划两个阶段合并为一个：TS 与 Python 共用同一目录布局，dispatch 测试同时驱动两侧，分开提交会留下不一致的中间状态。

## 3. 逐文件修改

### 3.1 `extensions/trellis/lib/source-executions.ts`（source 记录层）

| 现在 | 改后 |
| --- | --- |
| `sourceExecutionFile(identity)` → 单文件路径 | 删除；新增 `sourceExecutionDir(identity)` 与 `sourceExecutionRecordFile(identity, requestId)` |
| `readSourceExecution(identity)` → 0/1 条 | 改为 `listSourceExecutions(identity)` → 目录内全部记录 |
| `writeSourceExecution(record)` → 写单文件 | 写 `<dir>/<requestId>.json`；新增 `removeSourceExecution(record)`（requestId 匹配才删） |
| `sourceActive(record)` | 不变（判断单条） |
| `sourceExecutionForAgent(root, repo, agentId)` 扫描 `source-executions/*.json` | 改为扫描 `source-executions/<hash>/*.json` 子目录 |

路径安全检查（拒绝 symlink、必须在 runtime 目录内）沿用 `checkedPath`，对新增的子目录同样适用。

### 3.2 `extensions/trellis/lib/executions.ts`（managed 记录层）

| 现在 | 改后 |
| --- | --- |
| `executionFile(binding)` → `execution-<bindingId>.json` | 改为 `executionRecordFile(binding, requestId)` → `executions/<bindingId>/<requestId>.json` |
| `readExecution(binding)` → 0/1 条 | 改为 `listExecutions(binding)` → 目录内全部 |
| `writeExecution(binding, record)` | 写 `<requestId>.json`；新增 `removeExecution(binding, record)`（requestId 匹配才删） |
| `activeExecution(binding)` → 布尔 | 改为返回运行中记录数组 `activeExecutions(binding)` |

### 3.3 新增准入函数（放在 `extensions/trellis/lib/source-executions.ts` 或新文件 `execution-admission.ts`）

```ts
// active: 运行中记录（source 或 managed），role: 本次要派发的角色
function admit(role: TrellisRole, active: { role: string }[]): void {
  if (active.length === 0) return;
  if (role === "trellis-research" && active.every((r) => r.role === "trellis-research")) return;
  throw new Error(`Task has running/unknown ${active.map((r) => r.role).join(", ")}; ${role} cannot run concurrently`);
}
```

TS dispatch 用这一个函数；Python 侧不需要（Python 只做生命周期操作，规则就是"有任何运行中记录即拒绝"）。

### 3.4 `extensions/trellis/lib/subagent-rpc.ts`（dispatch 工具）

1. **派发前检查**（现第 166、173 行 `sourceActive(readSourceExecution(identity))`；第 202 行 `activeExecution(executionBinding)`）
   → 改为 `admit(args.agent, 运行中记录)`。加锁前、锁内两次检查的结构保留。
2. **写入新记录**（现第 183、211 行）→ 写到 `<requestId>.json`，不再写共享单文件。
3. **stop**（现第 141–149 行只取一条记录）
   → 取该任务所有运行中记录，逐个调用 provider `stop`。
   - 有记录没有 agentId（启动中崩溃）：其余照停，结果里列出这些记录路径，提示人工检查。
   - 某个 stop 失败：继续停其它的，最后汇总失败的 agentId。
   - 租约照旧保留到收到终态事件，stop 本身不改记录状态。
4. **终态事件 / 会话关闭**（现第 53–107 行 `pending`、`sourceOwned`、`owned`）
   - 这些 Map 本来就以 requestId / agentId 为键，可以保存多条；需要改的是回写：现在是“读任务唯一文件 → requestId 一致才写终态”，改为“读这条记录自己的文件 → requestId 一致才**删除**”（completed/failed）。会话关闭时同样按 requestId 删除本会话的全部记录（不再写 `unknown`）。
   - managed 终态回写（现第 94–95 行）同样按记录自身路径删除。
5. **启动时恢复**（现第 133–139 行：读到运行中记录就登记到 `sourceOwned`）→ 对列表中每条记录：owner 已退出或属于本进程的上一轮会话 → 删除；否则（其他存活进程的记录）只计入运行中，不登记为本会话所有。
6. tool description 中 "retains occupancy" 等文字补一句：research 可并发，implement/check 独占，stop 停止任务全部执行。

### 3.5 Python runtime `extensions/trellis/runtime/pi_trellis_worktree/records.py`

| 现在 | 改后 |
| --- | --- |
| `execution_file(b)` 单文件 | 改为 `execution_dir(b)` |
| `read_execution(b)` → 0/1 条 | 改为 `list_executions(b)` → 目录内全部，单条校验规则不变 |
| `active_execution(b)` → 布尔 | 改为“目录中存在运行中且 `owner_alive()` 的记录” |
| `active_source_execution(source, task)` 读单文件 | 改读 `source-executions/<hash>/` 目录，任一运行中且 owner 存活即为真 |

### 3.6 Python runtime `extensions/trellis/runtime/pi_trellis_worktree/manager.py`

- `status`：输出新增 `executions`（当前运行中记录列表）；保留 `execution` 字段 = 最新一条（按 `createdAt`，没有则为 null），兼容现有调用方与测试（`worktree-cli.test.mjs` 第 80 行在用）。因为结束即删，status 不再显示“上一次已完成的执行”。
- `recover`：现在判断“唯一记录 owner 已死”才放行；改为删除所有 owner 已退出的记录；仍有存活 owner 的记录则拒绝（提示通过 provider stop）。正常中断后不再需要 recover。
- `remove`：删除 binding 时连同 `executions/<bindingId>/` 目录一起删。
- `prepare`、`create`/`adopt`：调用的 `active_execution` / `active_source_execution` 语义自动变成"有任何运行中"，代码不用改。

### 3.7 `extensions/trellis/resources/runtime-baseline.json`

改了 `records.py`、`manager.py` 的字节，更新这两个文件的 adapted hash（规范要求：不改历史 source hash，只改与字节对应的 adapted hash）。

## 4. 不做

- 不改 `trellis_dispatch` 参数 schema；单独停一个用 `agent_manage stop`。
- 不改 research 写权限；不加自动调度。
- 不兼容旧记录文件，不迁移、不自动删除（用户人工保证升级时无运行中派发）。
- 不手改本仓库已部署的 `.trellis/scripts/`（后续走 Update resources，单独确认）。

## 5. 风险

- **新旧版本混跑**：由 runtime release 校验隔离（见第 2 节），不另做机制。
- **TS 与 Python 布局不一致**：两侧测试都覆盖“新目录多条记录”场景。
- `releaseId` 随 runtime hash 变化，需同步更新 `runtime-baseline.json` 的 `releaseId`（`engine.ts` 第 104 行会校验）。
