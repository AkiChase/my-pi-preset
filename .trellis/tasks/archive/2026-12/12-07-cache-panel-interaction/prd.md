# Cache Panel 交互优化：鼠标点击、详情切换与图表窗口防抖

## 目标

改进 `/cache` 面板（`CachePanel`）的浏览与切换体验，解决当前鼠标滚轮与选中脱节、详情页无法直接切换相邻请求、以及移动选中项时顶部柱状图频繁整体平移的问题。

## 范围

### 包含

1. **列表页鼠标单击选中与双击进入详情**（`extensions/cache-panel/panel.ts`）
   - 在列表页（`page === "list"`）处理 `type === "click"` 且 `button === "left"` 的鼠标事件。
   - 仅当点击落在列表内容区域（`listScroll` 视口内且排除右侧滚动条列）并对应有效记录行时生效：
     - **单击**：选中该行（更新 `selected`，不强制跳动当前列表视口）。
     - **双击**：打开该行对应的详情页（`detailScroll` 重置到顶部）。同时识别宿主提供的 `clickCount >= 2` 与组件内时间窗口兜底（同一行在 400ms 内连续左键点击，覆盖点击空白填充区时宿主不累加 `clickCount` 的情况；时间源支持通过选项注入便于确定性单测）。
   - 保持 `type === "press"` 返回 `undefined`，不破坏现有宿主点击/选择语义与滚轮消费语义。
   - 在 `update`、切页、键盘切换选中、关闭/销毁时清理上次点击状态，避免残留误触发双击。

2. **详情页 `←` / `→` 切换相邻请求**（`extensions/cache-panel/panel.ts`）
   - 在详情页（`page === "detail"`）按 `left` 切换到上一条请求（到第 0 条时保持边界不变），按 `right` 切换到下一条请求（到末条时保持边界不变）。
   - 切换后保持在详情页，重置 `detailScroll` 到顶部，刷新详情内容与头部信息；标记 `ensureSelected = true`，返回列表页时确保新的选中行在视口内可见。
   - 更新详情页底部快捷键提示（`hints`）以体现 `←/→ 切换`。

3. **顶部图表窗口防抖**（`extensions/shared/cache-stats/chart.ts`、`extensions/cache-panel/panel.ts`）
   - 在 `extensions/shared/cache-stats/chart.ts` 导出纯计算辅助函数（窗口容量 `chartWindowCapacity` 与窗口位置解析 `resolveChartWindow`），复用 `renderStackedChart` 的同一套列宽/容量口径（含窄终端 `< 20` 退化为 sparkline 的容量口径），保持 `renderStackedChart` 现有 `lastVisibleIndex` 公开语义向后兼容。
   - `CachePanel` 维护图表窗口右边界状态：
     - 初始显示最新的完整窗口。
     - 当 `selected` 仍在当前窗口内时，保持窗口不变，仅移动 `▲` 标记，不再每步整体平移柱状图。
     - 仅当 `selected` 移出窗口左/右边界时，才按需滑动窗口将 `selected` 纳入，且在总量大于窗口容量时保持完整窗口宽度（例如按 `Home` 时显示 `#1–#<capacity>`，而非收缩成 `#1–#1`）。
     - 终端尺寸变化或 `update` 刷新快照后重新按当前容量与记录数收敛窗口边界，保证 `selected` 始终位于窗口内。

4. **测试与用户文档同步**
   - 更新并补充单元测试：`extensions/cache-panel/__tests__/panel.test.ts`、`extensions/shared/cache-stats/__tests__/chart.test.ts`。
   - 同步更新用户文档：`docs/extensions/cache-panel.md` 中的操作说明与窗口跟随描述。

### 不包含

- 不新增键盘筛选、异常跳转（`n`/`N`）、`Ctrl+U`/`Ctrl+D` 等未批准的快捷键。
- 不改变鼠标滚轮与 `selected` 的分离策略（滚轮仍只滚动视口）。
- 不支持点击柱状图柱子或详情页鼠标点击切换。
- 不修改其他面板（如 `MemoryPanel`、`TaskPanel`）。

## 验收标准

- 列表页左键单击有效行后 `selected` 更新为对应行且不切页；点击滚动条列、固定头部/底部或空白无记录区域不误选中。
- 列表页对同一行双击（无论宿主 `clickCount >= 2` 还是 400ms 内连续两次左键点击）进入该行详情页；超过时间阈值或点击不同行不误触发双击；`press` 事件仍返回 `undefined`。
- 详情页按 `←` / `→` 在 `[0, records.length - 1]` 范围内切换请求，头部/正文更新且 `detailScrollTop` 归零；`Esc` 返回列表页时保留新选中行并确保其在视口内可见。
- 记录数大于图表容量时，在当前图表窗口内移动 `selected` 不会改变图表显示的起止请求范围；移出左/右边界时窗口平滑跟随并保持完整窗口容量；按 `Home` 显示 `#1–#<capacity>` 而非 `#1–#1`；窄终端与宽终端均保持行宽不越界。
- 相关单元测试、类型检查与全量检查通过。

## 实施计划与检查点

- **执行方式**：轻量单阶段任务，主会话直接实现并自检（无需派发子 Agent，启动时使用 `task.py start 12-07-cache-panel-interaction --allow-empty-context`）。
- **验证命令**（在隔离的临时 `PI_CODING_AGENT_DIR` 与已链接 SDK 下运行）：
  - `node --test extensions/cache-panel/__tests__/*.test.ts extensions/shared/cache-stats/__tests__/*.test.ts`
  - `pnpm check`
- **提交检查点**：单阶段验证通过后，由主会话执行一次 scoped local commit（除非用户明确要求不提交）。

## 验证记录

均在隔离的临时 `PI_CODING_AGENT_DIR` 与已链接宿主 SDK（`PI_SDK_DIR`）下运行：

1. **首次聚焦测试**（`node --test extensions/cache-panel/__tests__/*.test.ts extensions/shared/cache-stats/__tests__/*.test.ts`）：exit 1，51/53 PASS，2 FAIL：
   - `keeps chart/table headers fixed while selection scrolls, including the initial last row`：width=78 下 40 条记录全部可容纳，按 `Home` 后不再出现 `#1–#1 / 共 40 次` 横幅，而是保持完整 40 根柱子并将 `▲` 移至 `#1`；修正测试断言以匹配该预期行为。
   - `stabilizes the chart window while selection moves inside it and slides only at the edges`：`renderFrame` 将每行补齐至终端宽度导致行尾带空格；修正 `banner()` 使用 `.trim()`。
2. **修正测试后聚焦测试 + 类型检查**：
   - `node --test extensions/cache-panel/__tests__/*.test.ts extensions/shared/cache-stats/__tests__/*.test.ts`：exit 0，53/53 PASS（无 `--test-force-exit`，自然退出）。
   - `pnpm typecheck`：exit 0。
3. **全量检查与 Diff 检查**：
   - `pnpm check`：exit 0，2181/2181 PASS，0 FAIL。
   - `git diff --check`：exit 0。
4. **真实终端 tmux 验证与修复闭环**（`pi 1.8.0`、`tmux 3.6a`、隔离 `HOME`/`PI_CODING_AGENT_DIR`/独立 `tmux -L`、`36×28`、35 条请求 fixture，模拟 SGR 鼠标输入）：
   - **首次 tmux 验证**：FAIL — 图表防抖、单击、头部/滚动条忽略、详情 `←`/`→` 切换与退出均 PASS，但连续两次 SGR 左键点击列表行未打开详情页。
   - **根因**：`CachePanel.handleMouse` 未消费 `type === "press"` 时，`TuiAltScreen.handleSelectionMouseEvent` 将第 2 次 press 识别为选词（`selectionAnchor = range.start`），导致 release 时 `selectionAnchor.col === point.col` 为 false 而丢弃第 2 次 `click` 事件。
   - **修复**：在 `CachePanel.handleMouse` 对落在列表有效行内容区的左键 `press` 返回 `{ handled: true }`，交由宿主 `getComponentClickCount` 正常派发连续 `click`；同步补充单测断言。
   - **复测 tmux 验证**：PASS — 单击 `#5` 仅选中不跳动滚动条；在 `#8` 文本区与行尾空白填充区各执行 2 次快速 SGR 左键点击均立即打开 `#8` 详情；头部/滚动条点击忽略、详情 `←`/`→` 切换、`Esc` 返回及 `/quit` 正常退出（OS 级进程退出确认），隔离 tmux 服务与临时目录已清理。
   - **验证局限**：鼠标输入为 `tmux send-keys -H` 模拟的 SGR 序列，非物理鼠标硬件验证。

