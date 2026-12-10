# 修复 clear-thinking 内存/磁盘一致性误判并移除宿主版本白名单

## 目标与用户价值

修复 `/clear-thinking` 在活跃会话中因内存条目携带 `undefined` 可选属性而误报 `Cleanup failed before commit. Session memory and disk differ; reopen this session before clearing` 的问题，同时移除硬编码的 `SUPPORTED_HOST_VERSIONS` 版本白名单门禁，改为依赖现有的运行时能力检查、session v3 格式校验与写入前后缀/身份一致性校验，使 Pi 升级小版本后无需手动改代码即可正常使用 `/clear-thinking`。

## 已确认事实

1. **内存/磁盘对比误判根因**：
   - `extensions/clear-thinking/session.ts:20-25`（`verifyDisk`）与 `extensions/clear-thinking/session.ts:46`（`refreshSession`）直接使用 `node:util` 的 `isDeepStrictEqual(sessionManager.getEntries(), plan.entries)` 对比内存条目与磁盘 JSONL 解析结果。
   - Pi `SessionManager` 在运行期追加条目（如 `appendCustomMessageEntry` 不传 `details`、`appendCustomEntry` 不传 `data`、`appendCompaction`、`appendLabelChange`、`branchWithSummary` 等）时，会把含 `undefined` 属性键的对象直接存入内存 `fileEntries`，落盘时通过 `JSON.stringify(entry)` 序列化（自动丢弃值为 `undefined` 的对象属性键）。
   - `isDeepStrictEqual({ a: 1, details: undefined }, { a: 1 })` 返回 `false`，导致任何已追加过含 `undefined` 属性条目的未重开会话在预览/提交前即误报 `Session memory and disk differ; reopen this session before clearing`；若 `session_start` 钩子在重开后追加含 `undefined` 属性的条目，也可能在 `refreshSession` 触发多余重开或收敛失败。
   - 现有测试先将条目写盘再 `SessionManager.open()` 读回，未覆盖“运行期内存追加含 `undefined` 属性条目后直接执行 `/clear-thinking`”场景。
2. **宿主版本白名单限制**：
   - `extensions/clear-thinking/index.ts:13-16,45` 当前导出 `SUPPORTED_HOST_VERSIONS` / `SUPPORTED_HOST_VERSION` 并在命令入口硬拒绝未列出的 Pi 版本（如已安装的 Pi 1.9.0）。
   - 命令本身已具备运行时能力检查（`hasUI`/`ui.select`/`switchSession`）、session v3 头与 JSONL 结构校验、inode/dev/mode/uid/gid/hash 校验、`checkpoint` 追加前缀校验和提交后 `committed` 追加前缀校验。
   - 用户明确决策：直接移除硬编码的宿主版本白名单限制。

## 需求

### R1. JSON 序列化语义等价的内存/磁盘条目比对
- 在 `extensions/clear-thinking/session.ts` 中抽取条目比对函数（供 `verifyDisk` 与 `refreshSession` 共用）：
  - 先检查条目数组长度；逐条比对时，先以 `isDeepStrictEqual(memoryEntry, diskEntry)` 走零分配快路径；
  - 若不等，再按 `SessionManager._persist` 的持久化语义对单条内存条目执行 `JSON.parse(JSON.stringify(memoryEntry))`（捕获异常或 `undefined` 序列化结果视为不匹配）后与磁盘条目做 `isDeepStrictEqual`。
- 保持真实差异的严格拒绝语义：
  - 内存与磁盘条目数量不同、字段值不同（如内存 `undefined` 对应磁盘 `null` 或非空值）、磁盘文件被外部篡改/缺失/多出条目、内存含不可 JSON 序列化值时，仍必须拒绝并报 `Session memory and disk differ; reopen this session before clearing`。
  - 不改变 `planCleanup`、`commitCleanup`、文件快照校验及原文本无损保留策略。

### R2. 移除宿主版本白名单门禁
- `extensions/clear-thinking/index.ts`：
  - 移除 `SUPPORTED_HOST_VERSIONS`、`SUPPORTED_HOST_VERSION`、`VERSION` 导入及 `hostVersion` 参数和版本拒绝逻辑。
  - 保留全部运行时能力检查、session v3 格式校验、快照/身份/前缀校验与刷新校验。
- `extensions/clear-thinking/__tests__/unit-host.ts` 与 `extensions/clear-thinking/__tests__/command.test.ts`：
  - 移除 `unitHost` 中的 `hostVersion` 选项与白名单拒绝测试用例，保留 cancel/no-op/invalid-args 及所有安全边界测试。
- `docs/extensions/clear-thinking.md`：
  - 按当前行为直接描述宿主能力与格式边界（不保留已移除的版本白名单或迁移历史 prose）。
- `.trellis/spec/development/sdk-compatibility.md`：
  - 更新 `Destructive Same-Session Reopen` 章节：移除 `SUPPORTED_HOST_VERSIONS` 白名单与未列出版本拒绝要求，明确依赖运行时能力/格式/前后缀校验以及 SDK 升级后的实际宿主套件回归验证。

### R3. 回归测试覆盖与 Pi 1.9.0 实际宿主验证
- 在单元测试与真实 SDK 宿主测试中新增回归用例：
  - 运行期追加含 `undefined` 属性的条目（如 `appendCustomMessageEntry(..., undefined)`、`appendCustomEntry(..., undefined)` 以及嵌套对象含 `undefined` 属性）后直接执行 `/clear-thinking` 成功清理并重载。
  - `session_start` 钩子追加 `data: undefined` 的 custom entry 时，`refreshSession` 一次重开即可收敛，不误判内存/磁盘不一致。
  - 负面用例：内存 `details: undefined` 而磁盘对应字段被改为 `null` 或字符串时，仍严格拒绝并报 `Session memory and disk differ`。
- 在当前已安装的 Pi 1.9.0 SDK 上跑通全部 clear-thinking 单元测试与 SDK 宿主套件（无 `--test-force-exit` 自然退出），并跑通隔离环境下的 `pnpm check`。

## 验收标准

- [x] 内存条目含 `undefined` 可选属性（顶层或嵌套）但与 `JSON.stringify` 落盘内容一致时，`verifyDisk` 与 `refreshSession` 均通过，`/clear-thinking` 可正常弹窗确认、清理并重载。
- [x] 真实内存/磁盘差异（条目数不同、值不同、`undefined` vs `null`、外部改盘、不可序列化值）仍被严格拒绝，不写入、不切换会话。
- [x] `SUPPORTED_HOST_VERSIONS` / `SUPPORTED_HOST_VERSION` 已完全移除，不再按硬编码 Pi 版本号拒绝清理；所有运行时能力、格式、快照与刷新校验保持有效。
- [x] Pi 1.9.0 SDK 下 clear-thinking 全部单元测试与 SDK 宿主套件（自然退出）以及隔离环境 `pnpm check` 全部通过。
- [x] `docs/extensions/clear-thinking.md` 与 `.trellis/spec/development/sdk-compatibility.md` 与实现一致，且用户文档不包含迁移历史。

## 排除范围

- 不修改 Pi 已安装 SDK（`SessionManager`、`AgentSession` 等）。
- 不改变 `/clear-thinking` 的确认交互、checkpoint/committed 记录格式、错误签名匹配规则或已接受的 `waitForIdle()` 异步输入预检兼容边界。
- 不做个人安装/同步（`sync.mjs` / `pi update`）或 `git push`。

## 执行计划与检查点（轻量单阶段任务）

- **执行角色**：主会话直接实现并自审（变更范围明确、文件少、上下文已在主会话中；`implement.jsonl` 与 `check.jsonl` 保持空，启动时显式使用 `task.py start <task> --allow-empty-context`）。
- **单阶段提交检查点**：
  1. 修改 `extensions/clear-thinking/session.ts` 与 `extensions/clear-thinking/index.ts`；
  2. 更新 `extensions/clear-thinking/__tests__/`（移除旧白名单用例，新增 `undefined` 属性单元与真实 SDK 宿主回归用例）；
  3. 同步更新 `docs/extensions/clear-thinking.md` 与 `.trellis/spec/development/sdk-compatibility.md`；
  4. 在隔离 `PI_CODING_AGENT_DIR` 下运行聚焦自然退出测试与 `pnpm check`，自审并本地提交。
- **验证记录**（已安装 SDK：Pi `1.9.0`，隔离临时 `PI_CODING_AGENT_DIR` + `PI_SDK_DIR`）：
  1. 初次聚焦自然退出运行：`node --test extensions/clear-thinking/__tests__/*.test.ts` → exit `1`（49/50 PASS；`sdk-runtime.test.ts:22` 断言 `summary.cases === 13`，因 `sdk-host.mjs` 新增 2 个回归用例后实际返回 `15`）。
  2. 更新 `extensions/clear-thinking/__tests__/sdk-runtime.test.ts` 预期 case 数为 `15` 后重跑：
     - `PI_SDK_DIR=... PI_CODING_AGENT_DIR=<tmp> node --test extensions/clear-thinking/__tests__/*.test.ts` → exit `0`（50/50 PASS，自然退出）。
     - `PI_SDK_DIR=... PI_CODING_AGENT_DIR=<tmp> pnpm check` → exit `0`（typecheck + 2209/2209 PASS）。
     - `git diff --check` → exit `0`。
  3. 限制说明：本地离线隔离测试未覆盖真实线上模型续聊或物理终端 TUI 人工交互；个人环境同步（`sync.mjs`）不在本任务范围内。
