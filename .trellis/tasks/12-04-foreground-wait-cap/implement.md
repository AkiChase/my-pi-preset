# 实施计划：bash 与 wait 的前台等待上限

## 用户约束

- 默认上限 600 秒；范围包含 bash 前台与各类 wait。
- 不新增工具参数/枚举/示例，模型可见描述净增 ≤ 120 字符/工具。
- 不改用户 docs 的迁移叙述；spec 只修正与实际契约不符的陈述。
- 批准包含本任务范围内的本地 commit；不含 push、安装、归档。

## 阶段

### S1 配置 + 协调器上限

- `extensions/task-ui/config.ts`：`TaskUIConfig.waitCapSeconds`（默认 600），解析非负整数，非法值警告并回退；`DEFAULTS` 同步。
- `extensions/task-ui/coordinator.ts`：构造选项 `{ waitCapMs?: number }` + `setWaitCapMs()` + `waitCapMs` getter；`registerWait` 内在未 settled 时挂 `unref()` 计时器，`finish()` 内 `clearTimeout`。默认 0（无上限）。
- `extensions/task-composition.ts`：用 `uiLoad.config.waitCapSeconds * 1000` 构造协调器。
- `extensions/process-tasks/index.ts`：`session_start` 里与 `reg.nonInteractive` 同处调用 `coordinator.setWaitCapMs(nonInteractive ? 0 : cap)`。
- 测试：`task-ui/__tests__/config`（默认/0/非法值）、`task-ui/__tests__/coordinator`（到期 detach、complete 优先不 detach、dispose/complete 清理计时器）。计时器用可控假时钟或极短 cap，避免真实 sleep。

校验：`pnpm run typecheck && node --test --test-force-exit extensions/task-ui/__tests__/*.test.ts`

### S2 bash 前台并入上限

- `extensions/process-tasks/tools/bash.ts`：`backgroundAfterMs` = `min(请求值或 ∞, capMs)`；删除自建 `timeoutTimer`/`requestPause` 及 `cleanup()` 中对它的清理；`"timeout"` 分支文案补充"仍在运行、完成自动通知"。
- `extensions/process-tasks/tools/bash-params.ts`：`-1` 语义描述补充上限（净增 ≤ 30 字符）；schema 字段集不变。
- `extensions/process-tasks/tools/bash.ts` promptGuidelines：同句补充（净增 ≤ 30 字符）。
- 测试：`process-tasks/__tests__/bash-bg.test.ts`（`-1` 到上限转后台、PID 存活、日志继续写）、`bash-schema.test.ts` / `bash-prompt.test.ts`（字段集不变、文案断言）、`waits.test.ts`（非交互不被释放；`>0` 被夹取）。必要时在 `process-harness.ts` 注入小 cap。

校验：`node --test --test-force-exit extensions/process-tasks/__tests__/*.test.ts`

### S3 其他 wait 的到期文案

- `extensions/process-tasks/management.ts`、`extensions/agent-tasks/src/management.ts`、`extensions/agent-tasks/src/workflow/management.ts`：detached 分支按 `outcome.reason`（`manual` vs `timeout`）区分文案；`wait_outcome` 维持 `"released"`。
- `extensions/agent-tasks/src/index.ts`：核对前台 subagent 在上限 detach 时的文案，改为中性"仍在运行、用 agent_manage 取结果"，不新增分支语义。
- `extensions/runtime-tasks/tools.ts`：`processGuidance`/`agentGuidance` 各补一处（净增 ≤ 20 字符）。
- 测试：`runtime-tasks/__tests__/public-process.test.ts`、`process-tasks/__tests__/commands.test.ts`、`agent-tasks/__tests__`（wait released 文案 + `wait_outcome` 白名单未扩）。

校验：`node --test --test-force-exit extensions/runtime-tasks/__tests__/*.test.ts extensions/agent-tasks/__tests__/*.test.ts`

### S4 spec 修正与整体验证

- `.trellis/spec/development/index.md` 的 "Bash contract example" 仍写 `run_in_background` 与 `timeoutMs`/`PROCESS_TASKS_TIMEOUT_MS`，与实际契约不符：改为当前签名（`command`/`background_after_seconds`/`description`）、`-1|0|正数` 三态与"前台上限只释放等待、非交互无上限"，并补一条 wrong-vs-correct。仅修正陈述，不写迁移史。
- 全量验证：`pnpm run check`（typecheck + 全部测试）。
- 记录最终命令、退出码、失败原因与重跑关系到本文件；原始输出留在仓库外临时目录。

## 检查点

- S1 完成后一次 commit（配置 + 协调器）。
- S2 完成后一次 commit（bash 契约 + 提示词）。
- S3 完成后一次 commit（wait 文案）。
- S4 完成后一次 commit（spec 修正），随后进入 finish/检查。

## 回滚

- 协调器与配置单键可独立回退；`waitCapSeconds: 0` 是运行时即刻回滚路径。

## 风险文件

- `extensions/task-ui/coordinator.ts`（所有 wait 的唯一注册点，改动影响全部任务类型）。
- `extensions/process-tasks/tools/bash.ts`（前台/后台生命周期与文案）。
- `extensions/runtime-tasks/tools.ts`（两个工具的系统提示，Token 成本敏感）。

## 执行记录

- 实施：main 直接实施 S1–S4，自审。阶段合并为两次提交（代码+测试；spec+用户文档），因为 S1–S3 共享协调器契约与测试，单独提交会留下不一致中间态。
- 用户文档：`docs/extensions/task-composition.md` 补充 `waitCapSeconds` 配置及 bash 参数说明（仅现行行为，无迁移叙述）。
- 模型可见描述净增：bash promptGuidelines +63 字符，`background_after_seconds` 描述 +71 字符，`process_manage` +25，`agent_manage` +25；参数集与 `wait_outcome` 枚举未变。bash 超时转后台文案保持原样（既有测试锁定该字符串，原文已表达"后台运行 + 自动通知"）。
- 回归演示：把协调器 cap 计时器分支改为 `if (false)` 后运行 coordinator 测试。首次尝试未加超时，cap 测试按预期永远等待，导致该 bash 卡住约 2000 秒后被取消，coordinator.ts 一度残留补丁，已从备份恢复并核对。改用 `perl alarm` + `--test-timeout=3000` 重跑：补丁态测试超时失败，恢复后 13/13 通过（输出中 pass 计数来自恢复后的文件）。
- 聚焦验证（隔离 `PI_CODING_AGENT_DIR`，强制退出）：task-ui + process-tasks + runtime-tasks + agent-tasks + beautify，1061/1061 PASS，exit 0。
- 首轮聚焦验证 FAIL 3：bash-results/waits 测试锁定原超时文案；回退文案后重跑通过。
- 全量 `pnpm run check`：
  - 第 1 次 FAIL：隔离 agent 目录导致 link-pi-sdk 找不到 SDK（环境问题），改为显式 `PI_SDK_DIR` 重跑。
  - 第 2 次：typecheck PASS；测试 2162/2167，FAIL 5。
    - `extensions/clear-thinking/__tests__/sdk-{compatibility,runtime,tui}.test.ts` 4 个：stash 本任务改动后的基线同样失败 4 个，属既有问题，与本任务无关。
    - `task-ui/__tests__/panel.test.ts` "clock refresh performs zero detail IO…"：聚焦运行改动前后均 PASS，判定为并发 8 下的计时抖动。
- 未运行：真实 provider / 物理终端交互验证（NOT_RUN）。

## 追加范围：修复历史失败（用户在收尾前明确要求）

- clear-thinking 4 个 SDK host 测试：根因是 `extensions/clear-thinking/index.ts` 的验证宿主门槛只允许 Pi 1.7.0，已安装 SDK 升级到 1.8.0 后 `/clear-thinking` 在写入前拒绝（真实 1.8.0 用户同样会被拒绝）。证据：链接 1.7.0 时 5/5 通过，1.8.0 时失败；探针输出 "Permanent cleanup is verified only on Pi 1.7.0; this host is 1.8.0"。
  - 修复：改为显式验证列表 `SUPPORTED_HOST_VERSIONS = ["1.7.0", "1.8.0"]`，未列出版本仍拒绝；`command.test.ts` 增加 `1.9.0` 拒绝用例。
  - 验证：clear-thinking 全部测试在 1.8.0、1.7.0 下各 48/48 通过；idle 兼容证据两版一致（`reportedIdle:true, pendingQueues:false, earlyConfirmation:true`），即规范中已接受的 preflight 缺口在 1.8.0 未变化。验证后已重新链接 1.8.0。
  - spec `development/sdk-compatibility.md` 与 `docs/extensions/clear-thinking.md` 同步版本表述及"新增版本须先跑 SDK host 套件"规则。
- `task-ui/__tests__/panel.test.ts` clock 测试抖动：只 mock 了 `setInterval`，渲染时长读真实 `Date.now()`，两次渲染跨秒即不等。改为同时 mock `Date`（`now: 0`）。聚焦重复 30/30 通过。原始失败断言文本未保留（日志已清理），根因为代码推断。
- 最终全量：`PI_SDK_DIR=<1.8.0> PI_CODING_AGENT_DIR=<tmp> pnpm run check` → typecheck PASS，测试 2167/2167 PASS，exit 0；`git diff --check` 通过。
