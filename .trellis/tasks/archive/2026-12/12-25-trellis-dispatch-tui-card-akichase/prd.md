# 对齐 `trellis_dispatch` 与 `subagent_run` 的 TUI 卡片显示风格

## 背景与目标

当前 `subagent_run` 通过 `extensions/beautify/tool-card.ts` 的 `createToolCardRenderers` 提供合作式卡片渲染（简洁标题 + 结构化目标状态正文 + 收起/展开切换 + `beautify` 自动计时注入）。
而 `trellis_dispatch`（`extensions/trellis/lib/subagent-rpc.ts`）未注册 `renderCall` / `renderResult`，落入了 `beautify` 的通用默认卡片，导致：
- 标题栏把 `action / agent / task / prompt / model` 全量拼在一起，长 `prompt` 挤占标题；
- 运行中直接平铺原始参数（含完整 `prompt`）；
- 完成后按普通纯文本预览显示原始结果，与 `subagent_run` 后台启动的 `  ⎿  Target: running in background (ID: ...)` 风格不一致。

本任务目标是为 `trellis_dispatch` 接入与 `subagent_run` 对齐的合作式 TUI 工具卡片渲染，同时保持原有执行语义、参数校验、模型可见结果文本和并发租约机制不变。

## 范围与边界

### 包含
1. **合作式卡片渲染器**（`extensions/trellis/lib/subagent-rpc.ts` 或拆分独立纯渲染模块 `extensions/trellis/lib/dispatch-card.ts`）：
   - 接入 `extensions/beautify/tool-card.ts` 的 `createToolCardRenderers("trellis_dispatch", undefined, describe)`，兼容 `beautify` 的 `withToolCardTiming` 计时注入与整卡点击展开/收起。
   - **标题（identity + summary）**：
     - `identity` 为 `"trellis_dispatch"`；
     - `action === "dispatch"` 时，`summary` 仅展示有效参数 `<agent> · <task>`（若传了非 `default`/`null` 的显式 `model` 可附带），不把 `prompt` 拼进标题；
     - `action === "stop"` 时，`summary` 展示 `stop` 及有效 `<task>`（忽略 `"default"` / `"null"` 哨兵值）；
     - 异常/未知入参时安全降级，剥离外部控制字符，不抛错。
   - **收起态正文（collapsed）**：
     - Pending / Running（无结果或 partial）：不平铺整段 `prompt`，保持简洁卡片头部与状态标记；
     - `dispatch` 成功：对齐 `subagent_run` 后台风格，显示 `  ⎿  Target: running in background (ID: <agentId>)`（宽窄终端安全截断/换行）；
     - `stop` 成功：显示 `  ⎿  Target: stop requested (<agentIds>)`；
     - 失败（`isError`）：显示首行错误摘要 `Error: <reason>`（`error` 色调），与 `subagent_run` 错误收起风格一致；
     - 历史/异形 `details`：校验字段后安全回退到纯文本紧凑预览（最多 3 行）。
   - **展开态正文（expanded）**：
     - 展示结构化元信息（role / task / model / directory / agentId 等）与完整结果文本；
     - 在无结果或需要核对派发内容时，展开态可查看 `prompt` 文本。
2. **向后兼容的结果 `details`**：
   - `dispatch` 保留现有 `agentId`、`mode: "source"`、`cwd`，按需补充 `action: "dispatch"`、`role`、`task`、`model`（若显式传入）；
   - `stop` 保留现有 `agentIds`，按需补充 `action: "stop"`、`task`、`unidentified`（若有）；
   - 模型可见的 `content` 文本保持不变。
3. **测试覆盖**：
   - 在 `extensions/beautify/__tests__/` 中补充/新增实际 SDK `ToolExecutionComponent` 渲染测试，覆盖 `trellis_dispatch` 的 `dispatch` / `stop` / `error` / 历史异形 `details` / 哨兵值省略 / 窄宽终端与 ANSI 控制字符清理 / 点击展开收起 / `withToolCardTiming` 计时注入；
   - 保持 `extensions/trellis/__tests__/dispatch.test.mjs` 等现有逻辑测试全部通过（遵守 `.trellis/spec/testing/index.md` 中 Trellis 目录仅放 fake-pi 逻辑测试的边界）。

### 排除
- 不修改 `trellis_dispatch` 的参数 schema、校验规则、RPC 协议、并发租约逻辑或模型可见 `content` 文本；
- 不修改 `trellis_worktree_enter` 或其他工具（除非后续明确扩展）；
- 不修改 `.trellis/scripts`、`.pi/agents`、`.pi/skills` 等部署资源；
- 不执行安装、发布、push 或修改个人全局配置。

## 实施计划与提交检查点

- **执行方式**：由主会话直接实施并自检（无需派发子 agent；启动任务时使用 `task.py start <task> --allow-empty-context`）。
- **单阶段实施**：
  1. 在 `extensions/trellis/lib/dispatch-card.ts`（或 `subagent-rpc.ts`）实现 `trellis_dispatch` 的合作式 `createToolCardRenderers` 渲染器并在 `registerDispatchTool` 挂载，补充向后兼容的 `details` 字段；
  2. 新增 `extensions/beautify/__tests__/trellis-dispatch-card.test.ts` 验证实际 `ToolExecutionComponent` 渲染、展开/收起、计时注入、错误与边界输入，并在 `extensions/trellis/__tests__/dispatch.test.mjs` 核对 `details` 兼容性；
  3. 运行隔离环境下的定向测试与完整 `pnpm check`。
- **提交检查点**：验证通过后在本阶段形成 1 个 scoped 本地提交（除非用户明确要求不提交）。

## 验收标准

1. `trellis_dispatch` 在 TUI 中以 `createToolCardRenderers` 渲染，`beautify` 能正常通过 `withToolCardTiming` 注入计时，标题栏不再出现长 `prompt` 或 `"default"` / `"null"` 哨兵字面量。
2. `dispatch` 成功收起态显示 `  ⎿  Target: running in background (ID: <agentId>)`，`stop` 成功收起态显示停止请求目标，错误收起态显示首行 `Error: ...`，与 `subagent_run` 视觉风格一致；展开态可查看完整信息与结果。
3. 所有外部文本均经 `clean` 清理控制字符并遵守 `width` 边界；历史/异形 `details` 不抛错并优雅降级。
4. 以下校验全部通过：
   - 隔离环境定向测试：`node --test extensions/beautify/__tests__/trellis-dispatch-card.test.ts extensions/beautify/__tests__/tool-card.test.ts extensions/trellis/__tests__/dispatch.test.mjs`
   - 隔离环境全量检查：`pnpm check`（含 strict `typecheck` 与全量测试）
   - `git diff --check` 无空白/格式问题。

## 验证记录

- 隔离环境（临时 `PI_CODING_AGENT_DIR` + 现有链接 `PI_SDK_DIR`）：
  - `node --test extensions/beautify/__tests__/trellis-dispatch-card.test.ts extensions/beautify/__tests__/tool-card.test.ts extensions/trellis/__tests__/dispatch.test.mjs` → PASS（10/10，exit 0）
  - `pnpm typecheck` → PASS（exit 0）
  - `pnpm check` → PASS（1975/1975，exit 0）
  - `git diff --check` → PASS（无输出，exit 0）
- 限制说明：已补充真实终端 `tmux 3.6a` + `pi 1.11.0` 离线会话验收（独立 `-L` server、临时 `HOME`/`PI_CODING_AGENT_DIR`/`cwd`、`env -i`、`-a -ne -ns -np -nc --no-mcp --no-themes --use-theme dark --tui-mode regular`、显式加载 `extensions/beautify.ts`、`extensions/task-composition.ts`、`extensions/trellis.ts`）：
  - **120×42 收起态**：`subagent_run` 与 `trellis_dispatch`（`dispatch` / `stop` / `error`）标题、配色（SGR `38;5;140` / `38;5;72` / `38;5;102` / `38;5;174`）及 `  ⎿  Target: ...` 行完全对齐；长 `prompt` 与 `"default"` / `"null"` 哨兵值均未泄露到标题或收起态正文。
  - **120×42 展开态（真实 `C-o`）**：`trellis_dispatch` 正常展开显示元信息、完整结果和 `Prompt`，再次 `C-o` 正常收起。
  - **60×42 动态缩放收起态**：与 `subagent_run` 一致使用 `›` 截断摘要并保留右侧 `Completed` / `Failed` 标记，无溢出。
  - **退出与清理**：`/quit` 正常退出（`SESSION_CLOSED=yes`），独立 tmux server 与临时目录已清理。
  - 未覆盖范围：在线模型调用、物理鼠标点击、IME 输入法、浅色主题。
