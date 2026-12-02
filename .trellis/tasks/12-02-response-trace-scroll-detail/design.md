# Response Trace 选择器技术设计

## 组件与职责

- `picker.ts`：从手写 `offset` 组件改为 `TracePicker implements Component, Focusable`。拥有列表/详情两个原生 `ScrollView`、当前页、光标、勾选和只读反馈；只渲染快照，不直接访问剪贴板或 session。
- `command.ts`：通过 `runOverlay` 创建一次交互，加载共享原生布局，并把复制回调传给选择器。复制结果、错误提示和关闭仍由命令所有者处理。
- `records.ts`：保持数据采集、校验和 JSONL 序列化不变。
- `docs/extensions/response-trace.md`：更新全屏浏览、详情和按键说明。
- 共享 `native-layout.ts`、`wheel.ts`、`overlay.ts` 只消费，不修改。

## 布局与滚动

采用 Memory Panel 已验证的 bounded layout：

```text
┌ 固定标题（可压缩）────────────────┐
│ ScrollView：记录列表 / 记录详情    │ ← basis=0, grow=1
├ 固定操作提示与位置─────────────────┤
└────────────────────────────────────┘
```

- `render(width)` 每次读取 `tui.terminal.rows`/`columns`，通过 `layout.render()` 生成精确终端行数的 frame。
- 两个页面各自持有 `ScrollView({ follow: "none", overscroll: "contain", scrollbar: "always" })`。
- 列表行继续使用现有单行、清洗和宽度裁剪逻辑；选中行背景高亮。
- 列表方向键更新光标后设置 `ensureSelected`，在原生布局后将光标滚入视口；列表 `PageUp`/`PageDown` 按当前视口移动光标并保证可见，`Home`/`End` 选择首尾。
- 滚轮通过 `handleMouse` 和 `consumeWheel` 路由到当前页，固定区域和边缘的滚轮也被消费。
- 详情页方向键/翻页键直接操作详情 `ScrollView`，不改变列表状态。
- 返回列表复用原 `ScrollView`，因此滚动位置、勾选和光标不变。
- 标题/提示按 Memory Panel 的优先级策略在极小窗口压缩；正文占用所有剩余高度，正文内容通过原生 ScrollView 裁剪，绝不返回超过 `rows` 的行。

## 交互契约

| 页面 | 按键 | 行为 |
| --- | --- | --- |
| 列表 | `↑`/`↓`、`k`/`j` | 移动光标并保持可见 |
| 列表 | `Shift+↑`/`Shift+↓` | 移动并连续选择 |
| 列表 | `PageUp`/`PageDown` | 按视口移动光标 |
| 列表 | `Home`/`End` | 跳到首/尾记录 |
| 列表 | `Space` | 切换当前勾选 |
| 列表 | `a` | 全选/取消全选 |
| 列表 | `Enter` | 进入当前记录详情 |
| 列表 | `y` | 复制勾选项，未勾选时复制当前项，然后完成交互 |
| 列表 | `Esc`/`Ctrl+C` | 取消 |
| 详情 | `↑`/`↓`、`PageUp`/`PageDown`、`Home`/`End` | 滚动 |
| 详情 | `y` | 复制当前记录，保持详情打开 |
| 详情 | `Esc`/`←` | 返回列表 |
| 详情 | `Ctrl+C` | 取消整个交互 |

## 详情页内容与视觉设计

详情页优先回答三个问题：这条响应是否成功、捕获了什么 trace 信息、对应哪次助手回复。原始响应头放在正文最前，定位元数据和回复预览随后展示。

下面的框线仅表示页面区域，产品不绘制外框；示例值仅用于展示布局。

```text
Response Trace · Detail                                      12/208
200 · 2026-12-02 09:42:31.125 UTC
──────────────────────────────────────────────────────────────────
Captured headers · 2                                             ┃
x-trace-id                                                       ┃
  6d8f9724fba24bb7a38f093159cbed22                                ┃
x-request-id                                                     ┃
  req_01JEXAMPLE01234567890123456789012345678901234567890123456789   ┃
  0123456789                                                     ┃
                                                                 ┃
Response                                                         ┃
Provider   anthropic                                             ┃
Model      claude-sonnet-4-5                                      ┃
Entry ID   b2c3d4e5                                              ┃
                                                                 ┃
Reply / tool previews                                            ┃
  我会先检查配置，然后运行相关测试……                             ┃
                                                                 ┃
                                                                 ┃
Esc/← Back · y Copy record                         Lines 1–17/24
↑/↓ Scroll · PgUp/PgDn · Home/End
```

### 固定区与信息层级

- 顶部第一行固定显示 `Response Trace · Detail` 和当前记录在列表中的位置 `12/208`；右侧序号只是列表位置，不作为新身份标识。
- 顶部第二行显示 HTTP 状态与完整 UTC 时间（含毫秒），状态码使用主题的语义色：2xx 成功、3xx 普通强调、4xx/5xx 警告或错误。状态码始终保留文本，颜色不承担唯一语义。
- 内容区只出现一个原生滚动条。标题用 accent，字段标签和辅助说明用 muted/dim，值用普通 text；响应头值不套 Markdown、不使用代码高亮，避免改变原始内容的阅读方式。
- 底部两行固定显示返回/复制、滚动提示和原生视口行数。复制反馈替换第二行，绝不插入正文导致内容或滚动位置变化。
- 窄屏优先保留 `Esc Back` 与 `y Copy`，然后缩短翻页提示；超窄屏不要求所有快捷键同时可见。高度不足时依次隐藏顶部分隔线、时间摘要行和第二行提示；仍尽可能保留正文与返回入口。1 行窗口只显示含返回入口的提示。

### 正文区块

1. **Captured headers · N**：N 是此记录实际捕获的 header 数量。沿用记录内字段顺序，每项采用两层布局：header 名单独一行，value 缩进两列并自动折行。长 trace-id、URL 或无空格 token 也按终端列宽折行，不用省略号截断。空值显示 `(empty)`；合法的空 headers 对象显示 `No captured headers`。
2. **Response**：显示 provider、model、关联助手消息的 `Entry ID`。正常宽度采用短标签和值对齐；窄屏改为标签一行、值缩进折行。空 provider/model 显示 `—`。Entry ID 使用 `data.targetEntryId`，与复制 JSONL 中的 `entryId` 一致；不额外暴露插件存储条目的 id。
3. **Reply / tool previews**：显示现有 `record.previews`，每个工具项独立成段并折行；缺失消息时显示现有占位。当前快照没有独立的预览类型字段，统一标题即可，无需猜测字符串或扩展记录结构。工具预览已在采集阶段截为 48 字符，区块注明 `Tool arguments may be abbreviated`，详情不将摘要冒充完整参数。本次不增加完整回复或完整工具参数读取。

所有外部字段先去除终端控制序列，再按实际正文宽度折行；展示清洗和折行不改变复制用的原始记录。时间和 provider/model 也不能因窄屏永久不可读：完整时间在必要时进入可滚动的 Response 区，固定摘要可简写；所有正文值都可纵向滚动读完。

### 复制反馈与返回状态

- 默认第二行底部提示为滚动按键。
- 按 `y` 后显示 `Copying…`，期间再次按 `y` 不重复复制；仍允许滚动和返回。
- 成功显示 `Copied 1 record as JSONL`，详情页、滚动位置和列表勾选均保持原样。
- 失败显示 `Copy failed: <reason>`，可再次按 `y` 重试；完整错误通过命令所有者通知，底部按宽度裁剪。
- 详情只复制正在看的这一条，不受列表已勾选项影响，提示明确写 `Copy record`；列表提示使用 `Copy selected` 或 `Copy current`。
- `Esc`/`←` 返回此前列表位置。再次打开详情时从顶部开始，避免新记录继承上一条的滚动偏移。

## 异步复制与生命周期

- `TracePickerOptions.copy(records): Promise<void>` 由命令注入；生产实现调用现有 `copyToClipboard`。
- `y` 进入 busy 状态，阻止重复复制；成功/失败写入页面内 notice，并调用 `tui.requestRender()`。
- 详情复制完成后不关闭；列表复制完成后通过 `interaction.complete(indices)` 关闭，命令继续显示原有复制通知。
- 选择器关闭后忽略输入；异步复制返回后若交互已结束，不显示迟到反馈。
- 使用共享 `runOverlay` 的 `isCurrent`/signal 生命周期；宿主关闭、session shutdown、重复 dispose 均只结算一次。
- `layoutError`/`unavailable` 沿用 Memory 的失败关闭策略：提示共享布局不可用并结束交互，不实现自制滚动条。
- `command.ts` 依赖注入 `run`、`loadLayout` 和复制函数，测试可不打开真实终端。

## 数据与兼容性

- 不改变 `TraceData`、`TraceRecord`、`traceJsonl` 或持久化条目。
- 列表复制顺序仍为记录显示顺序；详情只复制当前记录。
- 旧会话和配置继续有效；不需要迁移。
- 用户可感知的兼容变化仅是按键：`Enter` 从复制改为详情，复制主键改为 `y`。

## 失败与回滚

- 无记录、非 TUI、无 custom UI：维持现有提示/退出路径。
- 复制失败：命令提示错误；详情内保留错误且可重试。
- 原生布局加载/渲染失败：按共享策略失败关闭，不输出错误尺寸 frame。
- 回滚范围为 `extensions/response-trace/picker.ts`、`command.ts`、对应测试与用户文档；共享组件及其他插件不在修改范围。

## 验证策略

- 通过共享 loadNativeLayout 加载真实原生布局，使用公共 ScrollView/VStack 验证 frame 尺寸、滚动区域、滚动条和滚轮路由；布局错误用注入的抛错边界单独覆盖。
- 覆盖 1–40 行终端高度、1–120 列宽度、200 条记录、resize、选中项可见性、详情往返状态、busy/迟到复制、失败与 dispose。
- 命令测试验证 Overlay 参数、复制回调、结果/错误/取消，以及不再使用普通 custom 或缓存 rows。
- 运行 response-trace 全套、shared scroll-panel 和 interaction 测试、严格类型检查；真实安装 Pi 的视觉冒烟作为最终验证，未执行则明确记录。
