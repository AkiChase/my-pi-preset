# 实施计划

批准范围见 `prd.md`，技术设计见 `design.md`。每阶段独立验证并提交，提交信息使用英文。

## 阶段 A · 共享派生与状态栏

新增 `extensions/shared/cache-stats/`：

- `records.ts`：`RequestRecord`、`DeriveConstants`（丢失缓存阈值 2000 / 20%、默认 TTL 300s）。
- `derive.ts`：`deriveRequests(branchEntries)`，从当前分支 assistant 消息派生逐请求记录，含 `prompt`、`hitRate`、`lost`、`deltaPrompt`、`gapMs`、`kind`、`cause`、`between`。
- `format.ts`：`formatTokens`、`formatGap`、`formatHitRate`、`hitRateColor`（从 `extensions/status-bar.ts` 迁移，保持输出不变）。

修改 `extensions/status-bar.ts`：`collectUsage` 改用 `sessionManager.getBranch()`，`latestCacheHitRate` 改用共享派生结果，`formatTokens` / `hitRateColor` 改从共享模块导入。

测试：`extensions/shared/cache-stats/__tests__/derive.test.ts`、`format.test.ts`；`extensions/__tests__/status-bar.test.ts` 补分支隔离用例。

验证：`pnpm run check`（typecheck + 全量测试）。
提交检查点：`feat(cache-stats): derive per-request cache usage from the current branch`

## 阶段 B · 堆叠柱状图

新增 `extensions/shared/cache-stats/chart.ts`：`renderStackedChart(records, options)`，输出等宽行数组，堆叠顺序 read → write → input，图例固定三段并附合计，列宽 2/1 字符自适应，超出宽度只画最近 N 次，失败请求画 `·`，半格用 `▁▂▃▄▅▆▇`。

测试：`extensions/shared/cache-stats/__tests__/chart.test.ts`（固定宽度快照、宽度压缩、图例合计、失败占位、空数据、选中列高亮）。

验证：`pnpm run check`。
提交检查点：`feat(cache-stats): render stacked request chart`

## 阶段 C · `/cache` 面板

新增 `extensions/cache-panel.ts`（单行 re-export）与 `extensions/cache-panel/`：

- `index.ts`：注册 `/cache`，读快照、`runOverlay`、生命周期与关闭语义参照 `extensions/memory/command.ts`。
- `panel.ts`：list / detail 两页，`NativeLayout` + `ScrollView`，`render`/`handleInput` 只读快照。
- `detail.ts`：详情分区构建、原始 entry 格式化 JSON、response-trace 按 `targetEntryId` 关联。

测试：`extensions/cache-panel/__tests__/panel.test.ts`、`detail.test.ts`、`registration.test.ts`。

验证：`pnpm run check`。
提交检查点：`feat(cache-panel): add /cache request inspector`

## 阶段 D · 文档与收尾

- `docs/` 增加用户可见说明（命令、键位、限制），README 插件列表补一行。
- 全量 `pnpm run check`，记录实际命令与结果。

提交检查点：`docs: document /cache request inspector`

## 记录

### 阶段 A（2026-12-02）

- 实施：`trellis-implement`（`mp-chat/step-5-working`）完成首版；子 Agent 自报 focused 22 项通过、isolated `pnpm check` 2054 项通过。
- 主会话审查修正两处推断：上下文编辑检测改为回溯到上一条有效请求（中间夹失败请求时不再漏判）；基准请求写入 1h 缓存时 TTL 取 1 小时。补两个回归用例；设计文档同步修正配色分档描述（80/50，与现状一致）。
- 行为变化：状态栏 `req NN%` 改为取当前分支最后一条**有效**请求的命中率；此前最后一条为失败请求时字段会消失。
- 验证：
  - `node --test extensions/shared/cache-stats/__tests__/*.test.ts extensions/__tests__/status-bar.test.ts` → exit 0，24/24 通过。
  - isolated `PI_SDK_DIR=… PI_CODING_AGENT_DIR=$(mktemp -d) pnpm check` → exit 0，typecheck 通过，2056/2056 通过。

### 阶段 B（2026-12-02）

- 实施：`trellis-implement`（`mp-chat/step-5-working`）完成首版；子 Agent 自报 isolated `pnpm check` 2065 项通过。
- 主会话用真实会话数据渲染发现缺陷：`segmentCells` 的补齐循环把每根柱子填满到图表顶部，且"至少一格"规则把 2–4 token 的 input 画成整行。改为按 1/8 行累计边界逐格取段；更新 3 个基于错误行为的断言，新增"矮柱不被填满"回归用例。
- 验证：`node --test extensions/shared/cache-stats/__tests__/chart.test.ts` → 10/10；isolated `pnpm check` → exit 0，2066/2066。
