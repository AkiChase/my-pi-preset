# 逐请求缓存面板 · 设计

## 定位

数据来源是 session 里已有的 assistant 消息 `usage`，不新增持久化 entry。派生逻辑做成纯函数，状态栏和面板共用同一份口径。

## 数据模型

**字段语义已由 pi-ai 归一化**：`input` / `cacheRead` / `cacheWrite` 互不重叠，相加即 prompt 总量。Anthropic 的 `input_tokens` 本身不含缓存（`api/anthropic-messages.js`）；OpenAI Responses / Chat Completions 的 `input_tokens` / `prompt_tokens` 含缓存，pi-ai 已减去 `cached_tokens` 与 `cache_write_tokens`（`api/openai-responses-shared.js`、`api/openai-completions.js`）。本功能不按 provider 分支处理。OpenAI 自动前缀缓存通常没有 `cacheWrite`，新增内容计入 `input`。

```ts
export interface RequestRecord {
  index: number;            // 1-based，与图上柱子对应
  entryId: string;          // session entry id
  at: Date;                 // entry timestamp
  gapMs?: number;           // 与上一次有效请求的间隔
  model: string;
  provider: string;
  api?: string;
  stopReason?: string;
  usage: { input: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number;
           output: number; reasoning?: number; total: number; cost: number };
  prompt: number;           // input + cacheRead + cacheWrite
  hitRate?: number;         // cacheRead / prompt，prompt 为 0 时 undefined
  deltaPrompt?: number;     // prompt - 上一次有效请求的 prompt
  lost?: number;            // max(0, 上一次 prompt - cacheRead)
  between: SessionEntry[];  // 本次与上一次请求之间出现的 context_edit / compaction / model_change / usage
  kind: "first" | "ok" | "lost" | "error";
  cause?: "first" | "ttl" | "edited" | "switch" | "prefix" | "error";
}
```

`error` 记录（`usage` 全为 0 或 `stopReason === "error"`）保留在列表里占位，参与序号和间隔计算，但不参与丢失缓存的比较基准。

## 派生规则（`derive.ts`）

1. 遍历**当前分支** entry（`sessionManager.getBranch()`），只取 `type === "message" && role === "assistant"`。
2. 逐条计算 `prompt`、`hitRate`；`prompt === 0` 视为失败请求。
3. 失败请求之后的第一次有效请求，比较基准向后顺延到上一条有效请求。
4. `lost = max(0, prevPrompt - cacheRead)`；`prevPrompt` 指上一条**有效**请求，失败请求不参与。
5. 触发"异常"需要**同时**满足：`lost >= 2000` 且 `lost >= 0.2 * prevPrompt`。
6. 原因推断（按顺序取第一个命中的）：
   - 首次请求 → `first`
   - 失败请求 → `error`
   - 自上一条有效请求以来出现 `context_edit` / `compaction` / `branch_summary` → `edited`（上下文被编辑或压缩）。`between` 字段仍只保存与上一条 assistant 之间的 entry，供详情页展示
   - `model` 或 `provider` 与上一次不同 → `switch`
   - 距上一条有效请求超过 TTL → `ttl`（可能缓存已过期）。TTL 取 5 分钟；若基准请求写入了 1 小时缓存（`cacheWrite1h > 0`），取 1 小时
   - 否则 → `prefix`，`cacheRead === 0` 记为"前缀自起点分歧"，否则记为"前缀于 `<cacheRead>` 处分歧"
7. 阈值与 TTL 常量集中在 `records.ts`，注释说明来源，便于后续调整。
8. `hitRate` 以 `0..1` 比例存储，展示层自行转百分比；状态栏与面板共用同一份派生结果。

## 格式化（`format.ts`）

- `formatTokens`：复用状态栏现有实现（`1.2k` / `34.5k` / `1.21M`），挪到共享模块。
- `formatGap`：`< 60s` → `8s`；`< 60m` → `2m25s`；`< 24h` → `1h03m`；否则 `1d02h`。
- `hitRateColor`：沿用状态栏现有的 80/50 分档配色，也挪进共享模块。

## 图表（`chart.ts`）

`renderStackedChart(requests, { width, height, theme }): string[]`

- 每列 = 一次请求；柱宽随终端加宽（`floor(plotWidth / 请求数) - 1`，上限 10 列），柱间留 1–2 列撑满绘图区；请求密集时回落到每请求 1 列。
- 纵轴 = prompt token 总量，线性，顶部标注最大值。
- 自下而上堆叠：`cacheRead`（mdLink 蓝）→ `cacheWrite`（warning 琥珀）→ `input`（muted 灰）。三段顺序与颜色固定；选中只标记刻度，不改变柱色。
- 图例始终列出三段，并附本会话合计：`▄ cacheRead 243.5k  ▄ cacheWrite 4.0k  ▄ input 70.5k`，合计为 0 也显示；色块用半高块 `▄`，与柱形区分。
- 柱高严格按 prompt 总量线性缩放（以 1/8 行为单位）。不足半行的分段不占格子，避免把几个 token 放大成整行；其数值由图例合计、表格和详情页给出。（实施中修正：原"至少画一行"规则会把 2 token 的 input 画成两整行，并把所有柱子填满到顶。）

参考效果（模拟 GPT 会话，input 占比较大）：

```
  38k ┤                              ░░░░░░
      ┤                  ░░░███   ███▒▒▒███
      ┤         ░░░░░░█████████   █████████
      ┤      ░░░███░░░█████████   █████████
  19k ┤░░░█████████░░░█████████   █████████
      ┤░░░█████████░░░█████████   █████████
      ┤░░░█████████░░░█████████   █████████
      ┤░░░█████████░░░█████████···█████████
      └1  2  3  4  5  6  7  8  9  10 11 12
       █ cacheRead 243.5k   ▒ cacheWrite 4.0k   ░ input 70.5k   · 请求失败
```

Anthropic 会话里 input 只有 2–4 token，在图上不可见，只体现在图例合计（如 `░ input 64`）和表格中。
- 整块用 `█`；只覆盖部分行高的段落用 `▁▂▃▄▅▆▇` 表现高度，避免出现锯齿。
- 请求数超过可用列数时，只显示**最近 N 次**，并在表头注明 `最近 N / 共 M 次`。
- 选中行对应的柱子用反色高亮（主题 `accent` 文字或背景色）。
- 失败请求画成 `·`（dim），不占高度。

## 面板（`extensions/cache-panel/`）

文件：

| 文件 | 职责 |
| --- | --- |
| `extensions/cache-panel.ts` | 单行 re-export，匹配 `response-trace.ts` 的写法 |
| `extensions/cache-panel/index.ts` | 注册 `/cache` 命令，读取 session 快照，调用 `runOverlay` |
| `extensions/cache-panel/panel.ts` | `Component`，list / detail 两页共用一个 overlay |
| `extensions/cache-panel/detail.ts` | 详情分区构建 + 原始 entry 的格式化 JSON + response-trace 关联 |

沿用 `extensions/memory/panel.ts` 的形态：`NativeLayout` + `ScrollView` 负责视口、裁剪和滚动条；`render` / `handleInput` 只读快照，不做 I/O。

### 列表页

```
/cache                                              分支 main · 共 29 次请求
──────────────────────────────────────────────────────────────────────────────
  80k ┤                                                ▒▒    ████
      ┤                        ▒▒▒▒████████▒▒██▒▒████  ██████████
  40k ┤▒▒████████  ▒▒████  ██████▒▒████████▒▒██▒▒████  ██████████
      ┤▒▒████████··▒▒████··██████▒▒██████████████████··██████████
      └1 ──────5 ────────10────────15────────20────────25────────
       █ cacheRead   ▒ cacheWrite   · 请求失败
       （本草图由脚本按真实会话数据生成；实际面板用主题颜色代替字符，并用 ▁▂▃▄▅▆▇ 表现半格高度）
──────────────────────────────────────────────────────────────────────────────
  #   时间      间隔     read    write   prompt   命中  丢失缓存   说明
 13  06:11:25    17s   49.0k    3.1k   52.1k    94%       —
▸14  06:11:34     8s       0   50.4k   50.4k     0%   52.1k  前缀分歧 @0
 15  06:11:43     9s   50.4k    0.7k   51.1k    99%       —
 19  06:14:38  2m25s   25.9k   29.3k   55.2k    47%   28.5k  前缀分歧 @25.9k
 24  06:22:01  2m32s       —       —       —      —       —  失败 error
```

- 列宽按内容测量（表头与所有实际值取最大），剩余宽度全部给"说明"列；绝不在仍有空位时截断。真正放不下时按 时间 → 命中 → 间隔 → input → write → read → 说明 的顺序丢列，保留 `#`、`prompt`、`丢失缓存`。
- 图表与表头固定，表格行单独滚动。浏览历史请求时，图表窗口止于选中请求，图例仍使用整个当前分支的合计。
- 选中行以 `▸` 和 accent 色标记；`lost` 非零的单元格用 warning，同时达到 ≥2k token / ≥20% 两个异常阈值时用 error。
- `j/k` 或 `↑/↓` 移动，`PgUp/PgDn` 翻页，`Home/End` 首尾，滚轮滚动。

### 详情页（Enter）

示例为当前会话第 14 次请求的真实数据（entry `18bacd3d`），宽度 78 列。

```
 #14   06:11:34   claude-opus-5-5-working   mp-messages               toolUse 
──────────────────────────────────────────────────────────────────────────────
 诊断        缓存未命中 · 前缀自起点分歧
             间隔 8s，位于 TTL 内 · 区间内无上下文变更

 Token                read        write        input       prompt       output
                         0       50,377            2       50,379          272
                              1h 50,377                           reasoning 56

 构成        ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒
             read 0%  ·  write 100%  ·  input <0.1%

 用户        状态栏可能也要跟着调整，因为状态栏这个好像是完全内存级别的…
 响应        —
 工具        bash  command="P=/Users/…/dist; rg -n 'cacheRead…'"

 区间事件    toolResult ×2 · response-trace ×1
 HTTP        200 · x-trace-id 38d3b9c3…4953 · 06:11:32.037

 原始记录 ────────────────────────────────────────────────────────────────────
   message 18bacd3d
   {
     "type": "message",
     "id": "18bacd3d",
     "timestamp": "2026-12-02T06:11:34.135Z",
     "message": { "role": "assistant", "model": "claude-opus-5-5-working", … }
   }
   preset.response-trace.v1
   { "targetEntryId": "18bacd3d", "status": 200, "headers": { … } }
```

#### 排版规则

- 顶栏：序号、时间、模型、provider 左对齐，`stopReason` 右对齐；下接整宽分隔线。
- 主体为两列：标签列固定 12 列宽，值列左对齐；分组之间空一行，不画分隔线。
- Token 为五列右对齐数字表（read / write / input / prompt / output），次级数值（`1h`、`reasoning`）放在第三行同列，仅非零时出现。
- 构成条与列表页图表同色同字符：read `█`、write `▒`、input `░`；宽度固定，非零分段至少 1 格。下方一行写三段百分比，`< 0.1%` 显式标出。
- 配色走主题 token（跨浅/深色与终端调色板自适应）：read → `mdLink`（蓝，大面积冷色）、write → `warning`（黄/橙，小面积强调）、input → `muted`（中性灰）、失败 → `dim`、坐标 → `borderMuted`。不用 `success` 绿：绿黄相邻在多数调色板下过于刺眼，且对红绿色弱不友好；蓝—暖—灰的区分度更高。
- 选中不改柱子颜色，只染序号 `▸` 与刻度 `▲`；图例色块用半高块 `▄`，比柱形 `█` 更轻。
- 原始记录用带标题的分隔线隔开，整段 dim；每条 JSON 2 空格缩进，单条超过 4000 字符截断并标注 `… truncated`。
- 数字统一千分位；时间用本地时区 `HH:MM:SS`，HTTP 收到时间精确到毫秒；trace id 中间省略（保留首 8、尾 4）。

#### 诊断文案

诊断只陈述可由数据确认的事实，每行一个短语，用 `·` 分隔，不写解释性长句。

| 条件 | 第一行 | 第二行 |
| --- | --- | --- |
| 首次请求 | `首次请求 · 建立缓存` | — |
| 失败请求 | `请求失败 · <stopReason>` | 无计量时 `无用量数据`；有计量时 `已记录部分用量` |
| 命中正常 | `命中 <hit>%` | `间隔 <gap>` |
| 丢失 · 区间内有上下文变更 | `缓存命中下降 · 区间内有上下文变更` | 比较数字 + `<context_edit/compaction/…> × n` |
| 丢失 · 模型或 provider 变更 | `缓存命中下降 · 模型变更` 或 `缓存命中下降 · provider 变更` | 比较数字 + `<旧值> → <新值>` |
| 丢失 · 间隔超过 TTL | `缓存命中下降 · 超出估计 TTL` | `上一条 prompt <n> · 本次读取 <n> · 未读回 <n> · 间隔 <gap>，估计 TTL <ttl>` |
| 丢失 · 以上皆否且 read = 0 | `缓存命中下降 · 无缓存读取` | `上一条 prompt <n> · 本次读取 0 · 未读回 <n> · 间隔 <gap> · 区间内无上下文变更` |
| 丢失 · 以上皆否且 read > 0 | `缓存命中下降 · 读取减少` | 同上（本次读取为实际值） |

列表页"说明"列使用第一行文案的短形式：`首次`、`失败 503`、`上下文编辑/压缩`、`模型/provider 切换`、`超出估计 TTL`、`无缓存读取`、`缓存读取减少`。

文案只陈述记录到的事实（命中数量、间隔、区间内存在的 entry），不声称因果关系；`前缀分歧 @N` 的旧写法表示“第 N 个 token 处发生变化”，缓存读取数并不能证明这一点，已废弃。

#### 数据来源

- 用户：本条 entry 之前最近一条 `user` 消息，单行截断。
- 响应 / 工具：本条 assistant 的文本与 `toolCall`，参数压成单行；无文本显示 `—`。
- 区间事件：上一条 assistant entry 与本条之间的所有 entry，按类型计数；`custom` 显示 `customType`。
- HTTP：response-trace 中 `targetEntryId === 本条 id` 的全部记录（不丢弃重试响应）；缺失时显示 `—  response-trace 未记录`。
- 详情只用打开时算好的快照，`render` 期间不做 I/O。

### 键位

`↑/↓/j/k` 选择（详情页内为滚动）· `PgUp/PgDn` 翻页 · `Home/End` 首尾 · `Enter` 详情 · `Esc` 返回/关闭 · `r` 重新读取快照 · `q` 关闭。原始 JSON 常驻详情页底部，不设切换键。

## 状态栏调整

- `collectUsage()` 改为遍历 `ctx.sessionManager.getBranch()`，与面板口径一致，修正切换分支后混入其他分支数据的问题。
- `latestCacheHitRate` 与面板共用 `derive.ts` 的 `hitRate` 计算；`req NN%` 文字和配色不变。
- 状态栏不显示"丢失缓存"，避免一行里塞太多内容。

## 明确不做

- 不新增 custom entry / 不改 session 写入路径。
- 不做跨会话历史、子 Agent 请求统计、HTML 导出。
- 不改 pi-cache-optimizer 那个外部状态芯片。

## 测试计划

| 文件 | 覆盖 |
| --- | --- |
| `extensions/shared/cache-stats/__tests__/derive.test.ts` | 首次/正常/失败/Switch/编辑/TTL 各分支、失败后基准顺延、阈值边界（1999 vs 2000、19% vs 20%）、分支隔离、空会话 |
| `extensions/shared/cache-stats/__tests__/format.test.ts` | 单位换算边界（59s/60s/59m59s/24h）、token 缩写、命中率配色分档 |
| `extensions/shared/cache-stats/__tests__/chart.test.ts` | 列数/宽度压缩、堆叠顺序、部分高度字符、超出宽度时的"最近 N"、失败请求占位、无请求时的空图 |
| `extensions/cache-panel/__tests__/panel.test.ts` | 列表选择/翻页边界、Enter 进详情返回、常驻原始 JSON、空态与失败请求详情、`render` 不触发 I/O、固定表头和历史选中、刷新失败重试 |
| `extensions/__tests__/status-bar.test.ts` | 现有断言保持通过；新增分支隔离用例 |

命令：`pnpm run check`（typecheck + 全量测试）；面板渲染只做快照断言，不挂真实 TUI（遵循 `.trellis/spec/testing` 的分层规则）。

## 分阶段实施

1. **阶段 A**：`shared/cache-stats` 的 records/derive/format + 测试；状态栏切到 `getBranch()` 并复用派生逻辑。验收：`pnpm run check` 通过，状态栏行为不变。
2. **阶段 B**：`chart.ts` 堆叠柱状图 + 测试。验收：给定固定宽度和数据，输出稳定快照。
3. **阶段 C**：`cache-panel` 扩展（列表页 + 详情页 + 原始 JSON）+ 测试。验收：`/cache` 可开关，键位可用。
4. **阶段 D**：文档更新（如有对应的用户文档）与收尾自查。

每阶段独立提交。

## 待定与风险

- TTL 诊断仅为估计：默认取 5 分钟，基准请求有 `cacheWrite1h > 0` 则取 1 小时；不能凭 usage 确定服务端缓存存活时间或实际失效原因。前缀分歧也是基于缓存命中数字的推断，不是请求体字节对照。
- 图表在极窄终端（< 40 列）退化为单行 sparkline，此时不显示堆叠分段。
- response-trace 未启用时详情页缺少 `status`/响应头，只在对应分区说明，不影响其余内容。
- `prompt === 0` 的成功响应（罕见代理实现）会被当成失败请求处理，需在实现时于详情页标出原始 usage 以便核对。

