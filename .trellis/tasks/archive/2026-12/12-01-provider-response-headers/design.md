# 设计

## 模块划分（`extensions/response-trace/`）

| 文件 | 职责 |
| --- | --- |
| `config.ts` | 读取并校验 `<agent-dir>/response-trace.json`，返回 `{ headers }` 或错误；只读，不写文件 |
| `capture.ts` | 纯函数：`pickHeaders(names, responseHeaders)` 忽略大小写匹配，无命中返回 `undefined` |
| `records.ts` | 条目类型、`data` 校验、从 `getBranch()` 收集记录、生成预览、序列化 JSONL |
| `picker.ts` | 多选 TUI 组件（`ctx.ui.custom`），只负责选择交互，返回选中下标 |
| `index.ts` | 注册事件与 `/trace` 命令，管理每次激活的状态 |

入口 `extensions/response-trace.ts` 只做 re-export，与 `recap.ts` 等一致。

## 数据流

1. `session_start`：读取配置，创建新的激活对象（`pending: Record[]`、`closed=false`）；配置非法时通知一次并设为暂停。
2. `after_provider_response`：暂停或已关闭则跳过；`pickHeaders` 命中则 push `{status, headers, receivedAt}` 到 `pending`。
3. `turn_end`：取出并清空 `pending`，从 `event.message` 取 `provider`/`model`（非 assistant 时置空），对每条调用 `pi.appendEntry`。追加失败只通知，不影响对话。
4. `session_shutdown`：关闭激活并丢弃 `pending`，防止迟到数据写入新 session。

处理函数是同步、轻量的，不在流事件中做 I/O。

## 条目契约

```json
{"type":"custom","customType":"preset.response-trace.v1","data":{"version":1,"targetEntryId":"b2c3d4e5","status":200,"headers":{"x-trace-id":"abc"},"provider":"anthropic","model":"claude-...","receivedAt":"2025-12-01T07:00:00.000Z"}}
```

读取时校验字段类型，不合法条目跳过；未知 `version` 跳过。

## `/trace`

- 收集：遍历 `getBranch()`，取合法记录；用 `getEntry(targetEntryId)` 取助手消息生成预览。
- 预览：text 块拼接、折叠空白、截断（按终端列宽，由组件 `truncateToWidth` 处理）；无 text 时 `→ 工具名列表`；找不到显示 `(reply unavailable)`。
- 组件：用 SDK 主题与 `truncateToWidth`/`visibleWidth`，处理 `render(width)`，滚动窗口跟随光标，键位用 `matchesKey` 并兼容 `tui.select.up/down`。完成通过 `done` 回调结束，只结束一次。
- 复制：`copyToClipboard(lines.join("\n"))`，可注入以便测试。
- 非 TUI（`ctx.hasUI` 为假或模式不支持 custom）：提示后返回。

## 失败与回滚

- 配置错误：暂停捕获，不影响 pi 其他功能。
- 追加/复制失败：通知，不重试。
- 回滚：删除入口文件即可停用；已写入的 custom 条目对 LLM 无影响。

## 风险

- 部分 provider/传输不触发事件或 headers 为空：文档说明限制。
- `turn_end` 若因错误/中止未触发，本轮记录会丢失；接受该限制并在文档注明（错误响应在正常 `turn_end` 下仍会记录）。实现时用真实 SDK 测试确认错误响应场景下 `turn_end` 的行为，若不触发再调整为在 `agent_end` 兜底。
