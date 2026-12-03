# Response Trace 规则化采集设计

## 配置

```json
{
  "rules": [
    {
      "name": "gemini-model-version",
      "when": { "source": "provider_event", "provider": "^google$", "api": "^google-generative-ai$" },
      "operations": [{ "mode": "first", "from": "modelVersion", "to": "gemini.model_version" }]
    },
    {
      "name": "trace-id",
      "when": { "source": "response" },
      "operations": [{ "mode": "last", "from": "headers.x-trace-id", "to": "x-trace-id" }]
    }
  ]
}
```

- 顶层只允许 `rules`（数组，可为空）；规则字段 `name`、`when`、`operations`；`when` 字段 `source`（必填）、`provider`/`model`/`api`（正则，`u` 标志）；操作字段 `mode`、`from`、`to`。未知字段报错，错误带位置（如 `rules[0].operations[1].from`），风格与 Request Tailor 一致。
- `to`：非空单行字符串，≤128 字符，禁止 `__proto__`/`prototype`/`constructor`。
- 同一 `to` 的 mode 必须一致。
- 文件缺失 → `rules: []`；坏 JSON 或非法配置 → `{ ok: false, error }`。

## 数据来源与求值

| source | 根对象 | 匹配 identity |
| --- | --- | --- |
| `response` | `{ status, headers }`（header 名小写） | `ctx.model` 的 provider/api/id |
| `provider_event` | `event.data` | 事件自带 provider/api/model |
| `message` | 最终 assistant message | message 自带 provider/api/model |

规则按配置顺序、操作按数组顺序求值；`getPath` 未找到则跳过。

值转换 `boundedJson(value)`：
- string → 超过 2048 个字符（code point）截断为 2047 + `…`，标记 truncated；
- 有限 number / boolean / null → 原值；
- object / array → `JSON.stringify`，失败或结果 `undefined` 则跳过；长度 ≤2048 → `JSON.parse` 得到独立副本；否则保存截断字符串并标记；
- 其他（undefined、非有限数、bigint、function）→ 跳过。

写入：
- `last`：覆盖；
- `first`：key 已存在则忽略；
- `append`：数组不存在则创建，长度 <100 时 push，否则丢弃并标记。

attributes 使用普通对象，key 已在配置阶段排除危险名。

## 生命周期与 attempt

状态（工厂激活内）：`config`、`windowOpen`、`attempts[]`。

1. `session_start`：加载配置；失败则通知并保持 `config = undefined`（不采集）。
2. `turn_start`：`attempts = []`，`windowOpen = true`。
3. `after_provider_response`：窗口外忽略；否则新建 attempt（status 仅在 100..599 整数时保存、receivedAt、identity=ctx.model），执行 response 规则。
4. `provider_stream_event`：窗口外忽略；无 attempt，或最后一个 attempt 状态码 ≥400（错误响应在流数据前抛出，后续流属于重试；Google 成功的重试不报告 HTTP 响应）时，新建无 status 合成 attempt（identity=事件）；执行 provider_event 规则写入最后一个 attempt。
5. `message_end`（assistant）：`windowOpen = false`。
6. `turn_end`：关闭窗口；若无 attempt 跳过；对 assistant message 执行 message 规则写入最后一个 attempt；逐个 attempt 写 v2 记录；清空。
7. `session_shutdown`：全部清空、停止。

provider_event 规则开销：每个事件对每条规则执行 source 比较和最多三个正则匹配，规则数量小，不做缓存。

已知限制：流式响应持续超过 cache warming 延迟时，warming 可能落入窗口；记录在文档限制中。

## 记录格式

```ts
interface TraceData {
  version: 2;
  targetEntryId: string;
  status?: number;           // 100..599；合成 attempt 无此字段
  provider: string;
  api: string;
  model: string;
  receivedAt: string;        // ISO
  attributes: Record<string, JsonValue>;
  truncated?: string[];      // 发生截断/丢弃的 key
}
```

- entry type `preset.response-trace.v2`；identity 优先用 assistant message，缺失时用 attempt identity。
- `parseTraceData` 只接受 v2，校验 attributes 为对象、truncated 为字符串数组。
- JSONL：`{"time","status","provider","api","model","attributes","entryId"}`，status 缺失时为 `null`，有 truncated 时追加 `truncated`。

## 消费者

- `/trace` 列表：时间、状态码或 `—`、attributes 摘要（`key: value`，非字符串值用紧凑 JSON）、回复预览；详情：`Attributes · N`（key + 值，长值折行；空时 `No attributes`）、Response 段补 API、截断 key 列表。
- cache-panel：`HTTP` 行改为 `Trace` 行：`状态码或 — · 时间`；其后每个 attribute 一行 `key value`（单行截断）；原始记录标题用 entry type 常量。

## 共享路径模块

`git mv` `extensions/request-tailor/{path,json}.ts` → `extensions/shared/json-path/{path,json}.ts`，路径测试一起迁移；Request Tailor 改为导入共享模块，代码不变。

## 文件

- `extensions/shared/json-path/{path,json}.ts`、`__tests__/path.test.ts`
- `extensions/request-tailor/{config,engine,index,types}.ts`
- `extensions/response-trace/{config,capture,index,records,command,picker}.ts` 与测试
- `extensions/cache-panel/{index,detail}.ts` 与测试
- `docs/extensions/response-trace.md`、`docs/extensions/cache-panel.md`、`docs/index.md`、`README.md`（只暂存本任务 hunk）
