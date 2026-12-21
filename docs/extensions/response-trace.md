# Response Trace：按规则记录 LLM 响应信息

Response Trace 为每次模型请求在当前 session 中写一条 trace 记录，并按你配置的规则，从 HTTP 响应、provider 原始事件和最终回复中提取字段（例如 `x-trace-id`、Gemini 的 `modelVersion`）。记录可通过 `/trace` 复制为 JSONL，再到其他平台查询同一次请求的日志。

记录不会发给 LLM，不占用上下文，也不会在聊天记录中显示为消息。

## 记录内容

每次模型请求尝试（包括重试）对应一条记录，包含：

- 状态码：HTTP 响应状态。没有 HTTP 响应回调时（例如部分 provider 的成功流式请求、WebSocket 传输）不含状态码；
- 收到时间、provider、API、model；
- `attributes`：规则采集到的键值。没有规则命中时为空对象 `{}`；
- `truncated`：可选，列出被截断或丢弃过数据的键。

记录只覆盖本轮对话请求：从一轮开始到助手回复结束。后台请求（例如 prompt cache 保温、上下文压缩生成摘要）不会被记录。

## 配置

配置文件位于 agent 目录：

```text
~/.pi/agent/response-trace.json
```

设置 `PI_CODING_AGENT_DIR` 时，配置位于该目录下。文件不存在时没有任何规则，每次请求仍会写入 `attributes` 为空的记录。

示例：

```json
{
  "rules": [
    {
      "name": "trace-id",
      "when": { "source": "response" },
      "operations": [
        { "mode": "last", "from": "headers.x-trace-id", "to": "x-trace-id" }
      ]
    },
    {
      "name": "gemini-model-version",
      "when": { "source": "provider_event", "provider": "^google$", "api": "^google-generative-ai$" },
      "operations": [
        { "mode": "first", "from": "modelVersion", "to": "gemini.model_version" }
      ]
    },
    {
      "name": "finish-reasons",
      "when": { "source": "provider_event", "provider": "^google$" },
      "operations": [
        { "mode": "append", "from": "candidates.0.finishReason", "to": "finish_reasons" }
      ]
    },
    {
      "name": "response-id",
      "when": { "source": "message" },
      "operations": [
        { "mode": "last", "from": "responseId", "to": "response_id" }
      ]
    }
  ]
}
```

### 规则

规则按顺序执行，每条规则包含：

- `name`：规则名称，用于标识规则；
- `when.source`（必填）：数据来源，见下表；
- `when.provider` / `when.model` / `when.api`（可选）：正则表达式，分别匹配 provider 名、模型 id 和 API 类型，例如 `"^google$"`、`"^gemini-"`、`"^anthropic-messages$"`；省略表示不限制；
- `operations`：非空的提取操作列表。

| `source` | 读取的数据 | 每次请求出现次数 |
| --- | --- | --- |
| `response` | `{ "status": 状态码, "headers": { 响应头 } }`，响应头名全部为小写 | 每次 HTTP 响应一次 |
| `provider_event` | provider SDK 解析后的原始流事件，结构因 provider/API 而异 | 通常每个流事件一次，可能很多次 |
| `message` | 本轮最终助手消息（含 `responseId`、`usage`、`stopReason` 等） | 一轮一次，只写入本轮最后一次尝试的记录 |

想知道 `provider_event` 的具体结构，可以加载 Pi 安装目录中的示例扩展 `examples/extensions/debug-provider.ts`，用它提供的 `/debug-provider` 查看原始事件。`provider_event` 需要 Pi 0.99.0 或更新版本。

### 提取操作

每个操作包含 `mode`、`from` 和 `to`：

- `from`：在来源数据中读取的路径，用 `.` 分隔对象字段和数组下标，`-1` 表示数组最后一项，例如 `headers.x-trace-id`、`candidates.0.finishReason`、`output.-1.id`。不支持通配符、过滤器等完整 JSONPath 语法；`__proto__`、`prototype`、`constructor` 不能作为路径段。
- `to`：写入 `attributes` 的键名，按字面使用（`gemini.model_version` 就是一个键，不会生成嵌套对象）。
- `mode`：

| `mode` | 行为 |
| --- | --- |
| `last` | 每次命中都覆盖，保留最后一次的值 |
| `first` | 只保留第一次命中的值 |
| `append` | 每次命中追加到数组；没有命中的事件不占位置；一次都没命中时不出现这个键 |

路径不存在时跳过，不会写入 `null`。同一个 `to` 只能使用一种 `mode`。

### 值的限制

- 字符串超过 2048 个字符时截断，末尾为 `…`；
- 对象或数组按 JSON 保存，序列化后超过 2048 个字符时改存为截断的 JSON 字符串；
- `append` 数组最多 100 项，之后的命中会被丢弃；
- 发生截断或丢弃的键会列在记录的 `truncated` 中。

`provider_event` 中可能包含模型生成的正文。采集的数据会写入 session 文件，只配置确实需要保留的字段。

### 配置错误

配置是严格校验的：未知字段、非法正则、非法路径、未知 `source` 或 `mode` 都会使整份配置无效，错误信息会指出位置，例如 `rules[1].operations[0].from`。配置无效时，启动 session 会显示警告，本 session 不写任何记录，也不会改写配置文件。

修改文件后在 Pi 中运行 `/reload`。本预设会同步此文件的 `rules`，同步 Config files 时本机修改会被预设内容覆盖；需要长期自定义时，在自己的 profile 中写入 `response-trace.json`（见[同步范围与受管理配置](../preset.md#用-profile-定制)）。

## `/trace`：查看并复制

输入 `/trace` 打开当前分支的记录列表，最新的在最前面。列表以全屏面板显示，标题和操作提示固定，中间列表支持鼠标滚轮、滚动条及键盘翻页，并随终端尺寸调整高度。

每条记录占一行：依次显示 `[x]` / `[ ]`、时间（UTC，精确到秒）、状态码（没有时为 `—`）、属性摘要和回复预览。没有正文、只有工具调用时，预览显示 `工具名 + 参数`，每项最长 48 个字符，按当前宽度显示尽可能多的完整工具项；目标消息不可用时显示占位。光标所在行用背景色高亮；较长的属性会压缩显示，为预览保留空间。

操作：

| 按键 | 行为 |
| --- | --- |
| `↑` / `↓` 或 `k` / `j` | 移动光标 |
| `Shift + ↑` / `Shift + ↓` | 移动光标并连续选择经过的记录，可反向调整范围 |
| `Space` | 勾选或取消当前条 |
| `a` | 全选；已全选时全部取消 |
| `PageUp` / `PageDown` | 按一屏移动光标 |
| `Home` / `End` | 跳到第一条或最后一条 |
| `Enter` | 打开当前记录详情 |
| `y` | 复制勾选项；没有勾选时复制光标所在条，成功后关闭列表 |
| `Esc` / `Ctrl+C` | 取消 |

详情页先列出全部属性，每项分为键和值，非字符串值显示为 JSON，长值自动折行；有截断时列出对应键。随后显示完整 UTC 时间、状态码、provider、API、model、关联助手消息的条目 id，以及回复或工具预览。工具参数预览可能已缩略，不代表完整参数。

详情页操作：

| 按键 | 行为 |
| --- | --- |
| `↑` / `↓` 或 `k` / `j` | 滚动正文 |
| `PageUp` / `PageDown` | 按一屏滚动 |
| `Home` / `End` | 滚到开头或末尾 |
| `y` | 复制当前记录，保持详情页打开；底部显示复制结果 |
| `Esc` / `←` | 返回列表，保留此前的光标、勾选和滚动位置 |
| `Ctrl+C` | 关闭面板 |

列表和详情页都支持鼠标滚轮。复制失败会给出提示，面板保持打开，可以重试。

复制内容是 JSONL，每条记录一行，顺序与列表一致：

```jsonl
{"time":"2025-12-01T07:00:00.000Z","status":200,"provider":"google","api":"google-generative-ai","model":"gemini-2.5-pro","attributes":{"x-trace-id":"abc123","gemini.model_version":"gemini-2.5-pro-001"},"entryId":"b2c3d4e5"}
```

没有状态码时 `status` 为 `null`；有截断时追加 `truncated`。`entryId` 是对应助手消息在 session 中的条目 id。预览文字不会复制。没有记录、非交互式 TUI 或复制失败时会给出提示。

## session 中如何保存

每条记录是一个自定义条目，`customType` 固定为 `preset.response-trace.v2`：

```json
{"type":"custom","id":"h8i9j0k1","parentId":"b2c3d4e5","timestamp":"2025-12-01T07:00:00.000Z","customType":"preset.response-trace.v2","data":{"version":2,"targetEntryId":"b2c3d4e5","status":200,"provider":"google","api":"google-generative-ai","model":"gemini-2.5-pro","receivedAt":"2025-12-01T07:00:00.000Z","attributes":{"x-trace-id":"abc123"}}}
```

`parentId` 是写入时的最新条目，不一定是助手消息；`targetEntryId` 才指向对应的助手消息。一轮中的重试会分别记录，`status` 和 `receivedAt` 可用于区分。`/tree` 分支导航只显示当前分支上的记录，但其他分支的数据仍保留在 session 文件中。

可以直接用 `jq` 提取：

```bash
jq -c 'select(.type == "custom" and .customType == "preset.response-trace.v2") | .data' /path/to/session.jsonl
```

`/trace` 和 Cache Panel 只读取 `preset.response-trace.v2` 记录。

## 限制

- 只能读取 Pi 暴露给扩展的数据：HTTP 状态码和响应头、provider SDK 解析后的事件对象、最终助手消息。原始 SSE 字节、SDK 已丢弃的字段、请求体和请求头无法采集。
- 不同 provider 触发的回调不同：部分 provider 只在请求失败时提供 HTTP 响应，成功时只有流事件，此时记录没有状态码；失败响应之后出现的流事件会记为一次新的尝试。连接失败时可能没有任何记录。
- 部分 provider 只返回空响应头或省略部分响应头。
- 流式响应持续时间很长时，个别后台保温请求可能恰好落在本轮采集范围内，被计为一次额外尝试。
- 记录在每轮结束时写入；本轮结束前 Pi 崩溃、退出或切换 session 时，尚未写入的数据会丢失。
- `/trace` 只查看当前分支已有记录，不会重新请求 provider。
