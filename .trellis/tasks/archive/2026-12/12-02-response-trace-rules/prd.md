# Response Trace 规则化采集

## Goal

把 Response Trace 改为统一的规则化采集：每个本轮模型请求 attempt 写一条 trace 记录，用户按规则从 HTTP 响应、provider 解析事件和最终助手消息中提取 key:value 写入 `attributes`，便于诊断、`/trace` JSONL 导出和 cache-panel 查看。

## Background

- 当前扩展只支持 `headers` 名单，且只在命中 header 时记录，失败请求或无 header 的响应不会留下记录。
- Pi 的 `provider_stream_event`（SDK ≥ 0.99.0）暴露 provider SDK 解析后的事件对象；Gemini `modelVersion` 可从 `data.modelVersion` 读取。
- Google provider 只有失败 attempt 会触发 `after_provider_response`；成功的流式请求只有 provider 事件，没有 HTTP 状态/头。
- cache warming 复用原请求回调，会在任意时刻触发 `after_provider_response` / `provider_stream_event`，事件不带请求标识。
- Request Tailor 已有安全点分路径实现（`parsePath`/`getPath`）。

## Requirements

- 配置文件 `response-trace.json` 只支持新的 `{ "rules": [...] }` 格式；不兼容旧 `{ "headers": [...] }`（作为未知字段报错）。缺失文件等价于无规则。
- 规则有序；`when.source` 必填（`response` / `provider_event` / `message`），`when.provider` / `when.model` / `when.api` 为可选正则。
- 操作 `{ mode, from, to }`：
  - `from` 使用 Request Tailor 安全点分路径（对象字段、数组下标、`-1`）；
  - `to` 是 attributes 中的字面量 key（不解析为路径）；
  - `mode`：`last`（覆盖为最后一次命中）、`first`（只保留第一次命中）、`append`（每次命中追加到数组，未命中不占位，从未命中不出现该 key）。
  - 同一 `to` 在不同操作中必须使用同一 mode，否则配置非法。
- `response` 来源根对象为 `{ status, headers }`，header 名统一小写。
- 采集窗口：仅 `turn_start` 到本轮 assistant `message_end` 之间的 response/provider 事件；窗口外（cache warming 等）丢弃。
- 每次 `after_provider_response` 开启一个 attempt；后续 provider 事件写入最新 attempt；窗口内首个 provider 事件之前没有 response 时创建无状态码的合成 attempt。
- `message` 来源规则在 `turn_end` 对最终助手消息执行一次，只合并到本轮最后一个 attempt；本轮无 attempt 时不写记录。
- 每个 attempt 写一条记录，未命中规则时 `attributes` 为 `{}`。
- 值限制：字符串超过 2048 字符截断并加 `…`；对象/数组序列化 JSON 超过 2048 字符则保存为截断的 JSON 字符串；非 JSON 值跳过；`append` 数组最多 100 个元素，超出丢弃。发生截断或丢弃的 key 记入记录的 `truncated` 列表。命中时立即转为有界 JSON 副本，不保存 provider 对象引用。
- 配置非法时警告并在本 session 不写任何记录。
- 新记录 entry type `preset.response-trace.v2`；不再读取 v1 记录。
- `/trace` 列表和详情、JSONL 导出改为展示/输出 attributes；状态码缺失显示 `—`（JSONL 中为 `null`）。
- cache-panel 详情展示 trace 的状态码、时间和 attributes 格式化内容，不再特殊处理 trace id。
- 抽取 Request Tailor 安全路径到共享模块，Request Tailor 行为不变。
- 更新中文用户文档（response-trace、cache-panel、README 摘要）。

## Acceptance Criteria

- [ ] 无配置文件时每个本轮 attempt 写一条 `attributes: {}` 记录。
- [ ] 旧 `{headers}` 配置被拒绝并警告，本 session 不写记录。
- [ ] 规则按 provider/model/API/source 匹配，只读取所选来源。
- [ ] Gemini 风格 provider 事件可通过 `modelVersion` 规则记录；无 HTTP response 时生成无状态码记录。
- [ ] response 规则可按小写 header 名读取；message 规则只写入最后一个 attempt。
- [ ] `last` / `first` / `append` 语义、截断及 `truncated` 标记符合要求；`append` 未命中不出现 key。
- [ ] 窗口外的 response/provider 事件不产生记录、不影响 attempt。
- [ ] 429 重试后 200 时，流事件字段只写入第二个 attempt。
- [ ] `/trace` 与 cache-panel 展示 v2 attributes；JSONL 包含 attributes。
- [ ] Request Tailor 现有测试全部通过。
- [ ] 中文文档准确描述配置、来源、窗口、限制和 SDK 版本要求。

## Out of Scope

- 请求体/请求头采集。
- 修改 Pi SDK/provider 以暴露原始 SSE 字节或 SDK 丢弃字段。
- WebSocket 握手头或原始网络帧。
- 完整 JSONPath 通配符、过滤器、多值选择和任意表达式。
- v1 历史记录读取或迁移。

## Key Decisions

- 统一规则模型，不内置默认规则，不兼容旧配置。
- 来源枚举区分数据形状，不额外匹配流式/非流式。
- 采集窗口过滤后台请求（用户选择方案 A）。
- `to` 为字面量 key，mode 命名 `last` / `first` / `append`。
- 坏配置整体禁用（用户选择方案 A）。
