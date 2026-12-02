# 逐请求缓存命中记录与可视化面板

## 背景

状态栏目前只显示最近一次 assistant 响应的命中率（`req NN%`），看不到整段会话中每次请求的命中变化，也就无法定位"哪一次请求把缓存打穿了"。

## 现状调研（2026-12-02）

- 逐请求数据**已经持久化**：每次 provider 请求对应一条 `message`（role=`assistant`）entry，`usage` 内含 `input / cacheRead / cacheWrite / cacheWrite1h / output / cost`，外加 `timestamp`、`provider`、`model`、`stopReason`。已用当前会话文件核对。
- `type: "usage"` entry（如 `cache_warm`）、`compaction` / `branch_summary` 也带 usage。
- 状态栏 `extensions/status-bar.ts` 的 `collectUsage()` 是从 session entries 派生的，**数据本身不在内存**；只有 `statsCache` 记忆化、吞吐量、pi-cache-optimizer 状态芯片是进程内状态。
- 现有问题：`collectUsage()` 遍历 `sm.getEntries()`（全部分支），分支切换后的总量和"最近一次命中率"可能混入其他分支的数据。
- 用户确认：状态栏不是纯内存状态，上一轮的理解有误。
- `response-trace` 扩展已经示范了用 `pi.appendEntry(customType, data)` 写 custom entry、按 `targetEntryId` 关联 assistant 消息的做法。

## 已确认的决定

1. **不新增持久化 entry**：用户只要求数据落盘、重开会话后可查看，assistant 消息里的 `usage` 已经满足。逐请求记录由纯函数派生，状态栏和面板共用。
2. 状态栏改为按当前分支（`getBranch()`）统计，与面板口径一致。
3. 面板列：序号、时间、间隔（自动换算单位）、read / write / input、prompt、命中率、丢失缓存、说明。
4. 顶部图表改为堆叠柱状图（cacheRead / cacheWrite / input 三段），不再画命中率折线，也不提供命中率视图切换。
5. "丢失缓存" = `max(0, 上一次 prompt − 本次 cacheRead)`；异常阈值为 ≥ 2k token 且 ≥ 上一次 prompt 的 20%。
6. 列表按 Enter 打开详情页，显示该响应的派生指标、响应内容、区间记录、关联的全部 Response Trace 记录；原始 entry JSON 在页面底部默认显示（每条预览上限 4000 字符，超出提示截断）。

## 目标

- 提供统一的逐请求缓存记录派生逻辑（当前会话分支）。
- 新增 TUI 命令面板 `/cache`：堆叠柱状图 + 逐请求表格 + 详情页。
- 状态栏与面板使用同一口径。

## 范围外

- 子 Agent 请求统计。
- 跨会话历史 / HTML 报告。

## 验收标准

- `/cache` 打开全屏面板，展示当前分支的全部请求；会话为空时给出提示。
- 堆叠柱状图按终端宽度自适应，放不下时只显示最近 N 次；极窄终端退化为单行 sparkline。
- 表格可以滚动，选中行在图上高亮；丢失缓存超过阈值的请求在"说明"列给出简短原因（如 `前缀分歧 @25.9k`）；失败请求单独占一行。
- 间隔自动换算单位（`8s` / `2m25s` / `1h03m` / `1d02h`）。
- Enter 进入详情页，Esc 返回；原始 JSON 常驻底部，不设展开键。
- 重开会话后面板数据不变；切换分支后状态栏和面板都只统计当前分支。
- 状态栏 `req NN%` 与面板最后一行的命中率一致。
- 命中率公式统一为 `cacheRead / (input + cacheRead + cacheWrite)`。
- 派生函数、原因推断、单位换算、柱状图渲染器、面板交互都有单元测试；`pnpm run check` 通过。
