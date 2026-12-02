# Response Trace 原生滚动与详情页

## 目标与用户价值

`/trace` 在长 session 中应能可靠浏览、翻页并查看完整记录，再复制所需响应头。当前选择器自行计算固定行数和 `offset`，没有复用项目的原生 `ScrollView`，因此缺少滚轮、滚动条和原生翻页，且按命令打开时的终端行数计算高度，容易在长列表和尺寸变化时显示不全。

## 背景与已确认事实

- `extensions/response-trace/picker.ts` 是手写列表组件，只处理单行渲染、`cursor`/`offset` 和少量按键；没有 `handleMouse`。
- `extensions/response-trace/command.ts` 通过普通 `ctx.ui.custom()` 打开它，并把高度固定为打开时的 `tui.terminal.rows`。
- 项目已有共享全屏 Overlay 生命周期 `extensions/shared/interaction/overlay.ts`、原生布局入口 `extensions/shared/scroll-panel/native-layout.ts` 和滚轮路由 `extensions/shared/scroll-panel/wheel.ts`；Memory 与 Cache Panel 已使用这些组件。
- 记录数据只包含配置名单内实际捕获的响应头，不包含 provider 返回的所有响应头；`previews` 是显示用、有长度上限的摘要。
- 复制格式由 `traceJsonl()` 决定，不包含预览；数据采集和持久化无需改变。
- 工作区已有无关的未跟踪 `extensions/cache-panel.ts` 与 `extensions/cache-panel/`，本任务不得修改或提交它们。

## 需求

### R1 原生全屏列表

- `/trace` 复用共享 `runOverlay`、`loadNativeLayout`、原生 `ScrollView`/`VStack` 和 `consumeWheel`，不新增平行滚动实现。
- 标题和操作提示固定，中间列表使用剩余终端高度；列表始终按实际终端尺寸渲染，显示常驻滚动条。
- 鼠标滚轮可滚动列表；Overlay 消费滚轮事件，不穿透滚动主会话。
- 支持 `PageUp`/`PageDown` 按视口翻页、`Home`/`End` 跳到首尾，方向键移动后选中项保持可见。
- 长列表不再依赖打开时缓存的终端行数；resize 后不丢选择或滚动状态。

### R2 详情页

- 列表按 `Enter` 打开当前记录详情；`Space`、`a`、`Shift+方向键` 的多选行为保留。
- 详情页显示完整记录：UTC 接收时间、HTTP 状态、provider、model、关联助手消息条目 id、全部已捕获响应头及现有回复/工具预览。
- 详情页独立使用原生 `ScrollView`，支持方向键、`PageUp`/`PageDown`、`Home`/`End` 和滚轮。
- `Esc` 或 `←` 返回列表，保留列表选择、光标和滚动位置。
- 详情页 `y` 复制当前记录，成功后保持详情页并显示反馈；失败时显示错误且不关闭。
- 详情页只查看已保存数据，不请求 provider、不重新读取或修改 session。

### R3 复制与兼容性

- 列表 `y` 复制已勾选项；没有勾选项时复制当前行，完成后关闭。
- 复制结果保持现有 JSONL 字段、顺序和格式，不包含预览。
- `Esc`/`Ctrl+C` 取消；空记录、非 TUI、复制失败仍给出明确提示。
- 保留现有记录采集、JSONL 持久化、配置校验和 SDK 行为。

## 验收标准

- [x] AC1：长列表在小窗口和大窗口中均精确占满可用高度，标题/提示不被挤掉，滚动条可见。
- [x] AC2：滚轮、方向键、`PageUp`/`PageDown`、`Home`/`End` 可滚动列表；选中项始终可见，resize 后状态正确。
- [x] AC3：`Enter` 进入详情，所有已捕获响应头完整可读；详情可独立滚动和翻页。
- [x] AC4：详情 `Esc`/`←` 返回后，列表勾选、光标和滚动位置不变。
- [x] AC5：详情 `y` 复制当前记录并留在详情页；列表 `y` 复制勾选或当前记录后关闭；JSONL 与现有格式一致。
- [x] AC6：复制失败有错误反馈，不产生部分成功提示；取消和重复完成安全。
- [x] AC7：原生布局不可用时按现有共享组件的失败关闭策略处理，不使用自制滚动条回退。
- [x] AC8：相关单元测试、类型检查及共享滚动/Overlay 回归通过；用户文档更新为新按键和行为。

## 不在范围内

- 修改响应头捕获名单、存储格式、记录数量或复制 JSONL 结构。
- 保存 provider 的全部原始响应头。
- 改变预览的 48 字符上限或增加完整回复正文读取。
- 搜索、排序、导出文件、删除记录。
- 修改其他插件或无关 cache-panel 工作。

## 技术约束

- 沿用 `.trellis/spec/development/index.md` 的共享 ScrollView/Overlay 契约；`native-layout.ts` 继续作为内部布局 API 唯一 owner。
- 渲染不做 I/O；复制属于命令所有者，通过显式回调执行。
- 不引入新依赖、不改 SDK、不修改生成的运行时资源。
