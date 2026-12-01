# Response Trace：持久化 LLM 响应头到 session

## Goal

把每次 LLM HTTP 响应头里的指定字段（默认 `x-trace-id`）持久化到 session JSONL，方便用户从 JSONL 捞取 trace-id 去其他平台查询；并提供 `/trace` 命令，在列表中看到每条响应对应的回复预览，多选后按 JSONL 复制到剪贴板。

## Requirements

### R1 捕获
- 在 `after_provider_response` 读取 `event.status` 与 `event.headers`，header 名匹配忽略大小写。
- 名单内 header 在该次响应中全部缺失时不记录；命中至少一个即记录命中项。
- 重试与 4xx/5xx 响应同样记录，按到达顺序保留 `status`。

### R2 持久化
- 在 `turn_end` 用 `pi.appendEntry("preset.response-trace.v1", data)` 写入，每次命中的响应一条；不进入 LLM 上下文。
- `data`：`{ version: 1, targetEntryId, status, headers, provider, model, receivedAt }`。`targetEntryId` 为本轮助手消息 entry id（`event.messageEntryId`），`headers` 键使用配置名单中的写法，`receivedAt` 为 ISO 时间。
- 回复正文不重复存储。
- 本轮未到 `turn_end` 就结束（中止、session 切换）时，暂存数据随激活状态丢弃，不写入到其他 session。

### R3 配置
- 文件：`<agent-dir>/response-trace.json`（默认 `~/.pi/agent/`，随 `PI_CODING_AGENT_DIR`），格式 `{"headers":["x-trace-id"]}`。
- 文件不存在用默认名单 `["x-trace-id"]`；坏 JSON、非对象、`headers` 非非空字符串数组时提示警告并暂停捕获（不回落默认），不改写文件。
- 在 `session_start` 读取；手改后 `/reload` 生效。预设同步不发放此文件。

### R4 `/trace` 命令
- 列出当前分支（`getBranch()`）上的记录，新的在前。每行显示时间、状态码、命中的 header 值摘要，以及对应助手回复预览：取 text 块并折叠为单行截断；无 text 时显示工具调用名（如 `→ bash, read`）；目标消息不在当前分支或无内容时显示占位。
- 多选列表：上下移动、Space 切换选中、`a` 全选/全不选、Enter 复制、Esc 取消；未选中任何条目时 Enter 复制光标所在条。
- 复制内容为 JSONL，按列表显示顺序每条一行：`{"time","status","provider","model","headers","entryId"}`（`entryId` 即 `targetEntryId`），不含预览文本。
- 成功提示复制条数；无记录、非 TUI 模式、复制失败分别给出明确提示。

### R5 交付
- 独立入口 `extensions/response-trace.ts`，实现位于 `extensions/response-trace/`。
- 用户文档 `docs/extensions/response-trace.md`，并在 `docs/index.md`、README 插件列表各加一条。

## Acceptance Criteria

- [ ] AC1 响应带任意大小写的 `X-Trace-Id` 时，JSONL 出现 `customType: "preset.response-trace.v1"` 条目，`targetEntryId` 指向本轮助手消息。（R1, R2）
- [ ] AC2 响应不含名单内任何 header 时不产生条目。（R1）
- [ ] AC3 一轮内多次响应（重试/错误）各自产生条目，`status` 可区分。（R1, R2）
- [ ] AC4 自定义名单生效；缺失文件用默认；非法配置提示并暂停，文件未被改写。（R3）
- [ ] AC5 `/trace` 列表显示时间、状态、header 值与回复预览；多选后剪贴板为每行一条的 JSONL。（R4）
- [ ] AC6 无记录、非 TUI、复制失败、Esc 取消均有明确行为且不复制。（R4）
- [ ] AC7 session 切换/重载后旧暂存不会写入新 session。（R2）
- [ ] AC8 `pnpm typecheck`、新增测试、`scripts/pi-manifest.test.mjs` 通过；文档链接有效。（R5）

## Out of Scope

- WebSocket 传输与流内错误（`after_provider_response` 不触发，文档注明）。
- 记录请求头、响应体全文、其他统计；项目级或单会话配置覆盖；配置菜单。
- 修改 pi 本身或已有 session 条目。

## Decisions

- 插件名 Response Trace：入口 `extensions/response-trace.ts`，配置 `response-trace.json`，条目类型 `preset.response-trace.v1`（与 `preset.session-name.v2` 命名一致），命令 `/trace`，文档标题“Response Trace：记录 LLM 响应头”。
- 配置位于 agent 目录独立 JSON（与其他插件一致，包更新不覆盖）。
- `/trace` 多选，复制 JSONL；预览只用于显示。
- 正文预览运行时从 session 读取，不冗余存储。
