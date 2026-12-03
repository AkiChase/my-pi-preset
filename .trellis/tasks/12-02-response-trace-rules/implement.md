# Response Trace 规则化采集实施计划

执行者：main session 直接实现，按阶段自检并提交；全部完成后派发 `trellis-check` 对整个变更做一次独立审阅（使用 `check.jsonl`）。`implement.jsonl` 有意为空，使用 `task.py start --allow-empty-context`。

并行工作：clear-thinking 任务的未提交改动（含 `README.md`、`docs/index.md`）必须保留，提交时只暂存本任务的文件/hunk。

测试统一在隔离 agent 目录下运行：

```bash
agent_dir="$(mktemp -d)"; PI_CODING_AGENT_DIR="$agent_dir" <command>; rm -rf "$agent_dir"
```

## Stage 1：共享安全路径模块

- [ ] `git mv` path/json 与路径测试到 `extensions/shared/json-path/`，更新 Request Tailor 导入。
- Checkpoint：提交 `refactor(request-tailor): share safe JSON path helpers`。

验证：`node --test extensions/shared/json-path/__tests__/*.test.ts extensions/request-tailor/__tests__/*.test.ts`、`pnpm typecheck`。

## Stage 2：规则化采集、记录与消费者

- [ ] config：规则解析/校验；capture：值约束与规则执行；index：窗口与 attempt；records：v2 parser/JSONL。
- [ ] picker、command、cache-panel 适配 attributes。
- [ ] 测试：配置、规则语义、窗口、重试隔离、合成 attempt、message 合并、截断、坏配置、SDK AgentSession 实测（response + provider 事件）、picker/command/cache-panel。
- Checkpoint：提交 `feat(response-trace): capture rule-based attributes per attempt`。

验证：`node --test extensions/response-trace/__tests__/*.test.ts extensions/cache-panel/__tests__/*.test.ts`、`pnpm typecheck`。

## Stage 3：文档与整体检查

- [ ] 更新 response-trace、cache-panel 文档，README 与 docs/index 摘要。
- [ ] `pnpm check`（隔离）、`git diff --check`。
- Checkpoint：提交 `docs(response-trace): document rule-based capture`。

## Stage 4：独立审阅

- [ ] 派发 trellis-check 审阅 Stage 1-3 范围；修正后提交。

## 记录

### Stage 1

- `node --test extensions/shared/json-path/__tests__/*.test.ts extensions/request-tailor/__tests__/*.test.ts`（隔离 agent 目录）：19 pass / 0 fail，exit 0。
- `pnpm typecheck`：无错误。
- 提交问题：`git mv` 的重命名已在暂存区，被一并提交进 `74166d4 chore(task): plan ...`；`6db6c83 refactor(request-tailor): ...` 只含导入修改。`74166d4` 单独检出时 Request Tailor 导入不可解析，`6db6c83` 起正确。未授权改写历史，待用户决定是否合并两个提交。

### Stage 2

- `node --test extensions/response-trace/__tests__/*.test.ts extensions/cache-panel/__tests__/*.test.ts`（隔离 agent 目录，无 forced exit）：首次 61 pass / 1 fail——测试用例误把 `$.a` 当作非法路径，但共享路径语法允许 `$` 字段名（Request Tailor 原有语义，不改）；改用 `a.*` 后重跑 62 pass / 0 fail，exit 0。
- `pnpm typecheck`：无错误。`git diff --check`：无问题。
- SDK 实测覆盖 AgentSession 中 429→200 重试、provider 事件只入最后 attempt、无 HTTP 响应的合成记录、最终错误、缺省配置空 attributes、旧 headers 配置禁用。

### Stage 3

- 文档：重写 `docs/extensions/response-trace.md`，更新 `docs/extensions/cache-panel.md`；README 与 `docs/index.md` 只暂存本任务的一行（clear-thinking 并行改动保留在工作区）。
- 核实：`provider_stream_event` 于 pi-coding-agent 0.99.0 引入；`/debug-provider` 是 SDK 示例扩展，需自行加载。
- `PI_SDK_DIR=<installed> PI_CODING_AGENT_DIR=<mktemp> pnpm check`：typecheck 通过，2154 pass / 0 fail，exit 0（工作区含 clear-thinking 未提交改动）。
- `git diff --check`、文档相对链接：无问题。
