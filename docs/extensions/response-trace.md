# Response Trace：记录 LLM 响应头

Response Trace 把 LLM HTTP 响应头中的指定字段写入当前 session，便于从 JSONL 中取出 trace-id，再去其他平台查询同一次请求的日志。默认只记录 `x-trace-id`，可以配置更多字段。

记录不会发给 LLM，不占用上下文，也不会在聊天记录中显示为消息。

## `/trace`：查看并复制

输入 `/trace` 打开当前分支的响应记录列表，最新的在最前面。每行显示：

- 响应时间（UTC，精确到秒）；
- HTTP 状态码；
- 命中的响应头及值；
- 对应回复的正文预览。没有正文、只有工具调用时显示 `工具名 + 参数`；每项最长 48 个字符，按当前宽度显示尽可能多的完整工具项。目标消息不可用时显示占位。

每条记录占一行：依次显示 `[x]` / `[ ]`、时间、状态码、响应头和回复/工具预览。光标所在行用背景色高亮；较长的响应头会压缩显示，为工具参数保留空间。

操作：

| 按键 | 行为 |
| --- | --- |
| `↑` / `↓` 或 `k` / `j` | 移动光标 |
| `Shift + ↑` / `Shift + ↓` | 移动光标并连续选择经过的记录，可反向调整范围 |
| `Space` | 勾选或取消当前条 |
| `a` | 全选 |
| `n` | 清空全部选择 |
| `Enter` | 复制勾选项；没有勾选时复制光标所在条 |
| `Esc` / `Ctrl+C` | 取消 |

复制内容是 JSONL，每条记录一行，顺序与列表一致：

```jsonl
{"time":"2025-12-01T07:00:00.000Z","status":200,"provider":"anthropic","model":"claude-sonnet-4-5","headers":{"x-trace-id":"abc123"},"entryId":"b2c3d4e5"}
```

`entryId` 是对应助手消息在 session 中的条目 id。预览文字不会复制。没有记录、非交互式 TUI 或复制失败时会给出提示。

## session 中如何保存

每条命中的 HTTP 响应写一条自定义条目，`customType` 固定为 `preset.response-trace.v1`：

```json
{"type":"custom","id":"h8i9j0k1","parentId":"b2c3d4e5","timestamp":"2025-12-01T07:00:00.000Z","customType":"preset.response-trace.v1","data":{"version":1,"targetEntryId":"b2c3d4e5","status":200,"headers":{"x-trace-id":"abc123"},"provider":"anthropic","model":"claude-sonnet-4-5","receivedAt":"2025-12-01T07:00:00.000Z"}}
```

`parentId` 是写入时的最新条目，不一定是助手消息；`targetEntryId` 才指向对应的助手消息。一轮中的重试或多次响应会分别记录，`status` 和 `receivedAt` 可用于区分。`/tree` 分支导航只显示当前分支上的记录，但其他分支的数据仍保留在 session 文件中。

可以直接用 `jq` 提取：

```bash
jq -c 'select(.type == "custom" and .customType == "preset.response-trace.v1") | .data' /path/to/session.jsonl
```

## 配置

配置文件位于 agent 目录：

```text
~/.pi/agent/response-trace.json
```

设置 `PI_CODING_AGENT_DIR` 时，配置位于该目录下。默认配置等价于：

```json
{
  "headers": ["x-trace-id"]
}
```

自定义示例：

```json
{
  "headers": ["x-trace-id", "x-request-id", "x-amzn-requestid"]
}
```

- header 名不区分大小写；写入的键使用配置中的写法。
- 只要名单内至少一个字段存在，就记录所有命中的字段；全部缺失时不写条目。
- `headers` 必须是非空字符串数组，字符串不能为空或包含换行。重复名称会去重。
- 配置文件不存在时使用默认名单。坏 JSON 或非法配置会给出警告并暂停捕获，不会回落到默认名单，也不会改写文件。
- 修改文件后在 Pi 中运行 `/reload`。
- 预设同步不会发放或覆盖此文件。

## 限制

- 依赖 provider 的传输实现。WebSocket 传输、连接失败以及流式输出开始后出现的错误不会触发 `after_provider_response`，因此可能没有记录。
- 部分 provider 只返回空 headers 或省略部分响应头。
- 记录在本轮正常结束时写入；会话被中止、崩溃或提前切换时，尚未写入的暂存记录可能丢失。
- `/trace` 只查看当前分支已有记录，不会重新请求 provider。
