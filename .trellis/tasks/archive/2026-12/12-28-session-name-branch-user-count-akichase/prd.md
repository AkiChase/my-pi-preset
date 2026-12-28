# PRD：Session Name 按分支新增 user 消息计数

## 背景与目标

在外部消息桥接场景（如通过飞书 / Web 控制台接入 Pi 的桥接扩展）中，桥接扩展通过 `pi.sendUserMessage(...)` 注入人类用户消息，Pi 内部固定以 `source: "extension"` 触发 `input` 事件。

当前 `extensions/session-assist/session-name/index.ts` 通过维护 `candidates` 队列并在 `input` 阶段过滤 `event.source === "extension"`、在 `agent_settled` 阶段按文本精确匹配来统计有效输入，导致：
1. 桥接扩展注入的用户消息完全无法计入配额，纯桥接会话永远不会触发自动命名；
2. 重复文本、被前置扩展 `transform` 改写的文本、纯图片消息容易漏计；
3. 维护文本归因候选队列增加了不必要的复杂度。

经核查本仓库现状：后台任务通知（`process-tasks`）与子智能体通知（`agent-tasks`）均使用 `pi.sendMessage(...)`（落盘为 `custom_message`），扩展斜杠命令与被 `handled` 拦截的输入均不会落盘为 `role === "user"`。因此直接按当前分支新增落盘的 `role === "user"` 消息计数更简洁、更健壮，且无需引入跨扩展事件协议。

## 范围与边界

### 包含
1. **核心计数逻辑重构**（`extensions/session-assist/session-name/index.ts`）：
   - 移除 `Candidate`、`textOf` 及 `candidates` 文本匹配机制；
   - 在 `restore(ctx)`（`session_start` / `session_tree`）中记录当前分支已有 `role === "user"` 消息的 ID 基线 `seenUserIds`；
   - 在 `session_before_tree` / `session_before_switch` / `session_shutdown` 中清空 `seenUserIds`；
   - 保留 `pi.on("input", ...)` 对进行中自动请求的取消与挂起手动请求的失效（`cancel(); manualGeneration++; manualPending = undefined;`）；
   - 在 `collectDelivered(ctx)` 中直接遍历当前分支（从 `lastCountedId` 之后开始），对每个未在 `seenUserIds` 中的 `entry.type === "message" && entry.message.role === "user"` 条目计数，更新 `seenUserIds`、`quota.count` 与 `quota.lastCountedId`；
   - 保持 `STATE_TYPE`（`preset.session-name.v2`）持久化结构、两次自动命名配额语义、手动/未知标题 `ownership` 保护、中断取消、配置管理与模型模式完全不变。
2. **测试更新与补充**（`extensions/session-assist/session-name/__tests__/runtime.test.ts`、`sdk-runtime.test.ts`）：
   - 更新原断言“extension / 重复文本 / 改写文本不计数”的用例，改为验证按分支新增 `role === "user"` 计数的新契约：
     - 覆盖 `sendUserMessage`（`source: "extension"`）、`steer` / `followUp`、重复文本、被 `transform` 改写后的落盘消息、纯图片消息均可正常计数；
     - 覆盖 `custom_message`、未落盘的斜杠命令与被 `handled` 拦截的输入不计数；
     - 覆盖已有历史消息（含无 v2 状态的老会话、切换分支后原分支已有消息）不重复计数；
   - 在真实 `AgentSession` 集成测试（`sdk-runtime.test.ts`）中补充通过 `session.sendUserMessage(...)` 触发首次与二次自动命名的回归测试。
3. **用户文档同步**（`docs/extensions/session-name.md`）：
   - 更新“自动命名的两次机会”一节中关于计数口径的说明，准确反映当前行为，不写入迁移历史或内部实现细节。

### 不包含
- 不新增跨扩展 `pi.events` 协议；
- 不修改 Pi SDK 或其他扩展（`recap`、`process-tasks`、`agent-tasks`、`session-cd` 等）；
- 不修改 `session-name.json` 配置格式、提示词或 `preset.session-name.v2` 存储结构；
- 不修改 `.trellis/spec/`（本次为单个插件计数口径简化，若实现后评估无需更新则不改 spec）。

## 验收标准

1. **功能正确性**：
   - 真实 `AgentSession` 中，通过 `session.sendUserMessage(...)` 发送的用户消息能够正常计入配额，按首次（第 1 条）和二次（第 1 + N 条）触发自动命名；
   - 同轮连续发送相同文本、文本被其他扩展改写、或多模态/纯图片 `user` 消息落盘后均正常计数（空文本对话仍由 `buildMaterial().empty` 保护，不发空请求且不消耗机会）；
   - `custom_message`、未落盘的斜杠命令与被 `handled` 拦截的输入不计入；
   - 会话恢复（`session_start`）和分支切换（`session_tree`）后，分支上原有的历史 `role === "user"` 消息不会被误计或重复计数；
   - 现有 `ownership` 保护、两轮配额上限、失败不补发、中断不消耗、模型模式与配置菜单行为全部保持通过。
2. **代码与文档质量**：
   - 无未使用的 `Candidate` / `textOf` / `candidates` 残留代码；
   - `docs/extensions/session-name.md` 与实际行为一致，无过时描述或迁移历史。
3. **验证通过**：
   - 在隔离 `PI_CODING_AGENT_DIR` 下运行聚焦测试（自然退出，不带 `--test-force-exit`）：
     `node --test extensions/session-assist/session-name/__tests__/*.test.ts`
   - 在隔离 `PI_CODING_AGENT_DIR` 下运行 `pnpm check`（含 `typecheck` 与完整测试套件）全部通过；
   - `git diff --check` 无空白/格式问题。

## 实施计划与提交检查点

- **执行方式**：直接由主会话实现与自检（单阶段轻量任务，无需派发子智能体；`task.py start` 时使用 `--allow-empty-context`）。
- **单阶段检查点**：完成代码重构、单测与 SDK 集成测试更新、用户文档更新并通过全部验证命令后，执行 1 次 scoped local commit。
- **授权边界**：本 PRD 仅完成规划；在用户明确批准实施前不执行 `task.py start`，不修改产品代码。

## 验证记录

- **执行环境**：当前 checkout（`main`），隔离临时 `PI_CODING_AGENT_DIR` + 现有 linked SDK（`PI_SDK_DIR`）。
- **聚焦自然退出测试**：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" node --test extensions/session-assist/session-name/__tests__/*.test.ts` → **PASS**（exit 0，自然退出，无 `--test-force-exit`）。
- **全量类型检查与测试**：`PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm check` → **PASS**（exit 0，1981 tests / 89 suites / 0 fail）。
- **格式检查**：`git diff --check` → **PASS**（exit 0，无输出）。
- **未运行限制**：未在线调用真实外部 LLM provider 或手动在 TUI/飞书端到端验证标题质量（全部为离线 scripted provider / SDK 集成验证）。
