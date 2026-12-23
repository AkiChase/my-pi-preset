# PRD：按需折叠文件展示插件（`present`）与关闭自动内联图片渲染

## 背景与问题

1. **内置 `read` 读取图片导致终端卡顿**：
   Pi 宿主 [`ToolExecutionComponent`](file:///Users/jyxc-dz-0101322/.pi/agent/install/releases/1.10.0/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/tool-execution.js#L291-L315) 在 `terminal.showImages` 为 `true` 时，会无条件渲染所有 tool `result.content` 中的 `{ type: "image" }` 块，且不随卡片折叠状态隐藏。连续读取图片后，大量图形协议帧常驻滚动历史，容易引发终端卡顿。经核查，本预设的扩展不依赖 `terminal.showImages: true`。
2. **缺少面向用户的按需文件展示工具**：
   `read` 面向 LLM 上下文（会把图片 base64 或大段文本送入模型上下文），而实际协作中常需要把已有文件（生成的图表/截图、Markdown 文档、代码片段、纯文本报告）以**默认折叠、点击展开**的方式展示给人类用户，同时保持 Session JSONL 轻量化、零图片 token 开销。

## 目标

1. 在 `pi-preset.json` 的受管理 `settings` 默认值中设置 `terminal.showImages: false`，彻底消除 `read` 等工具自动平铺画图带来的终端卡顿（不影响模型看图）。
2. 新增独立扩展 `extensions/present.ts`（辅助模块位于 `extensions/present/`），注册 `present_file` 工具：
   - 仅接收文件路径与轻量展示参数，**不把文件内容或图片 base64 存入 `result.content` 或 `result.details`（Session JSONL）**；
   - 复用 `extensions/beautify/tool-card.ts` 的合作式卡片规范（`createToolCardRenderers`），默认折叠，点击单卡或按展开快捷键后**按需从磁盘异步读取并缓存渲染**；
   - 支持四类文件：**图片**（`png`/`jpeg`/`gif`/`webp`）、**Markdown**、**代码**（带行号与语法高亮）与**纯文本**；
   - 对大文件、超长行、二进制非图片文件、缺失/不可读文件提供明确保护与优雅降级。
3. 补充对应测试与用户文档（`docs/extensions/present.md`、`docs/preset.md`、`docs/index.md`、`README.md`）。

## 范围

### 包含
- `pi-preset.json`：在 `settings` 中新增 `terminal: { showImages: false }`。
- `extensions/present.ts`（薄入口）及 `extensions/present/` 内部模块：
  - `present_file` 工具注册、参数校验与执行逻辑；
  - 基于 `createToolCardRenderers` 的默认折叠卡片与展开态异步懒加载渲染器；
  - 图片、Markdown、代码、纯文本四类渲染与大文件上限保护。
- 单元测试与集成测试：`extensions/present/__tests__/*.test.ts`、`scripts/pi-manifest.test.mjs` 对应断言。
- 用户文档：`docs/extensions/present.md`、`docs/preset.md`、`docs/index.md`、`README.md`。

### 不包含（排除项）
- 不修改 Pi 宿主源码，不引入私有/未公开 SDK 路径。
- 不修改内置 `read` 工具的执行语义或 `beautify/tools/read.ts` 的现有渲染逻辑。
- 不支持将内联大段文本或内联 base64 图片直接传入 `present_file`（本质为按路径展示已有文件）。
- 不新增外部 npm 依赖，不执行本机个人目录同步（`sync`）或发版操作。

## 验收标准

1. **配置与同步**：
   - `pi-preset.json` 声明 `settings.terminal.showImages: false`，且与 `preserve.settings` 无冲突；
   - `scripts/sync.test.mjs` 与 `scripts/pi-manifest.test.mjs` 全量通过，`extensions/present.ts` 被准确识别为顶层扩展且不加载其子目录模块。
2. **工具契约与校验**：
   - `present_file` 使用 closed schema（`additionalProperties: false`），通过实际宿主 `validateToolArguments` 校验与运行时校验；
   - 拒绝不存在路径、目录、二进制非图片文件、超大图片（超过上限）、非正整数/小数 `offset`/`limit`，以及对图片传入 `offset`/`limit` 的非法组合，且失败均抛出错误/`isError: true`；
   - 成功返回中：`result.content` 仅包含短文本确认摘要（无 `image` block、无文件正文）；`result.details` 仅包含轻量元数据（路径、类型、标题/说明、尺寸/行数、范围等），不含文件内容或 base64。
3. **UI 与按需渲染**：
   - 通过 `createToolCardRenderers` 接入 Beautify 卡片体系与计时适配（`withToolCardTiming`），全卡片可点击切换展开/折叠；
   - 折叠态不触发任何磁盘读取、图片解码或语法高亮；
   - 展开态异步读取文件并缓存，`render(width)` 无同步文件 I/O，支持图片（含 `maxWidthCells`/`maxHeightCells` 约束与不支持图形终端时的降级）、Markdown、代码高亮+行号、纯文本+行号与大文件截断提示；
   - 文件在展示后被删除或不可读时，展开态显示清晰错误提示而不崩溃；
   - 会话关闭或卡片收起时正确取消/忽略过期异步回调，无内存/句柄泄漏。
4. **验证门禁**：
   - 隔离环境下 `pnpm check`（typecheck + 全量测试）及 `extensions/present/__tests__/*.test.ts` 无 `--test-force-exit` 自然退出测试全部通过。
   - 用户文档链接、锚点与内容准确无误。

## 授权边界

- 当前仅获准创建任务并完成规划（Plan）；**尚未获得代码实施授权**。
- 获得明确实施批准后，按 `implement.md` 分阶段实施、验证并做本地 scoped commit（不含 `git push`、发版或本机 `sync`）。
