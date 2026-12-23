# Implementation Plan：`present_file` 扩展与 `terminal.showImages` 默认配置

> 当前状态：已完成全部 4 个阶段实施与验证（待用户验收与决定是否归档）。

## 执行记录与验证证据

### 已完成提交检查点
- **Stage 1**：`b89bece` — `chore(preset): disable automatic inline tool images by default`
  - 验证：`node --test scripts/sync.test.mjs scripts/pi-manifest.test.mjs` → 47/47 PASS（exit 0）。
- **Stage 2**：`74fb186` — `feat(present): add file inspection, validation, and bounded preview loader`
  - 首次 `pnpm typecheck` 发现测试文件 `inspect-loader.test.ts` 中 `bad` 字面量数组联合类型推导与 `JsonObject` 不兼容；补充显式 `Record<string, string | number>[]` 后重跑通过。
  - 验证：`node --test extensions/present/__tests__/inspect-loader.test.ts && pnpm typecheck` → 7/7 PASS，typecheck exit 0。
- **Stage 3**：`1154eac` — `feat(present): add collapsible present_file extension with Beautify card renderer`
  - 首次运行发现两处测试与类型细节：`dispatchMouseEvent` 返回值除 `handled: true` 外含 `target` 元数据（改为断言 `zoomClick?.handled === true`），以及 `ToolTiming.kind` 应为 `"execution"` 与 `readonly string[]` 缓存返回类型；修复后全部通过。
  - 验证：`node --test extensions/present/__tests__/*.test.ts extensions/beautify/__tests__/card-click.test.ts extensions/beautify/__tests__/tool-card.test.ts scripts/pi-manifest.test.mjs && pnpm typecheck` → 28/28 PASS，typecheck exit 0。
- **Stage 4**：用户文档与全量隔离回归
  - 隔离环境（临时 `PI_CODING_AGENT_DIR`，现有已链接 SDK）：
    - `PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm check` → **1961/1961 PASS**（exit 0）。
    - `PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" node --test extensions/present/__tests__/*.test.ts extensions/beautify/__tests__/card-click.test.ts extensions/beautify/__tests__/tool-card.test.ts scripts/pi-manifest.test.mjs scripts/sync.test.mjs`（无 `--test-force-exit`）→ **62/62 PASS**，自然退出（exit 0）。
    - `git diff --check` → exit 0。
- **真机试用修复**：
  - `1700cb8` — `fix(present): constrain image zoom click hit-testing to rendered image columns`（将图片缩放点击范围精确限制在 `0 <= event.x < hitColumns`，点图片右侧空白正常冒泡折叠卡片；补充右空白点击回归测试，14/14 PASS + typecheck exit 0）。
  - `1b9740c` — `chore(present): clarify collapse click area in image zoom hint`（明确提示点击折叠区域；11/11 PASS + typecheck exit 0）。
- **隔离 tmux 端到端验证**：真实 `pi 1.10.0` + 隔离 `tmux` + 本地 Mock Provider 验证 `present_file` 图片/Markdown/代码三卡默认折叠、`Ctrl+O` 展开异步渲染与再次折叠全部通过（`stderr` 0 字节，临时 server 与目录已清理）。

## 阶段划分与提交检查点

### Stage 1：受管理默认配置与文档对齐
- **改动文件**：
  - `pi-preset.json`：在 `settings` 中新增 `"terminal": { "showImages": false }`。
  - `docs/preset.md`：在“当前清单会管理以下配置”列表中补充 `terminal.showImages: false` 说明。
- **验证命令**：
  - `node --test scripts/sync.test.mjs scripts/pi-manifest.test.mjs`
- **提交检查点**：`chore(preset): disable automatic inline tool images by default`

### Stage 2：`extensions/present` 核心模块（校验、嗅探与有界加载）
- **改动文件**：
  - `extensions/present/schema.ts`：TypeBox closed schema、参数校验与上限常量。
  - `extensions/present/inspect.ts`：文件路径解析、图片/文本/代码/Markdown 识别、二进制拒绝、大文件保护与轻量 `PresentFileDetails` 生成。
  - `extensions/present/loader.ts`：展开态异步有界文本读取、图片读取与按需 `resizeImage` 缩放、缺失/错误安全处理。
  - `extensions/present/__tests__/inspect-loader.test.ts`：覆盖 `validateToolArguments` 实际宿主校验、非法参数组合（小数、未知字段、图片传 offset/limit）、二进制拒绝、大图片拒绝、文本行数/字节截断、缺失文件处理与自然退出。
- **验证命令**：
  - `node --test extensions/present/__tests__/inspect-loader.test.ts`
  - `pnpm typecheck`
- **提交检查点**：`feat(present): add file inspection, validation, and bounded preview loader`

### Stage 3：Beautify 卡片渲染器、扩展入口与集成测试
- **改动文件**：
  - `extensions/beautify/tool-card.ts`：在 `cardComponent` 中透传 `handleMouse` 至内部 `Box`（无鼠标处理器的子组件返回 `undefined`，保持既有点击行为不变）。
  - `extensions/present/renderer.ts`：接入 `createToolCardRenderers`，实现折叠态零 I/O 卡片、展开态异步懒加载状态机、图片点击 `60 cols ↔ Fit` 切换与四类内容渲染（图片/Markdown/代码/文本）及收起/销毁清理。
  - `extensions/present/index.ts` & `extensions/present.ts`：工具注册、生命周期管理与薄入口导出。
  - `extensions/present/__tests__/renderer-extension.test.ts`：覆盖折叠态零 I/O、展开异步重绘、过期回调丢弃、`ToolExecutionComponent` 单卡点击展开/折叠与图片点击切换 `60 cols ↔ Fit` 不冲突、与 Beautify `withToolCardTiming` 协作、窄宽/Unicode/控制字符安全、Session 轻量化（`content` 无 image block、`details` 无正文/base64）、以及真实 SDK 工具注册与 prompt 组装。
  - `scripts/pi-manifest.test.mjs`：补充 `extensions/present.ts` 顶层入口加载且不加载子目录的守卫断言。
- **验证命令**：
  - `node --test extensions/present/__tests__/*.test.ts extensions/beautify/__tests__/card-click.test.ts extensions/beautify/__tests__/tool-card.test.ts scripts/pi-manifest.test.mjs`
  - `pnpm typecheck`
- **提交检查点**：`feat(present): add collapsible present_file extension with Beautify card renderer`

### Stage 4：用户文档与全量回归验证
- **改动文件**：
  - `docs/extensions/present.md`：用户功能、用法与限制说明（不写 Agent 调参教学或迁移历史）。
  - `docs/index.md`、`README.md`：登记 `Present` 插件条目与链接。
- **验证命令**（在临时隔离 `PI_CODING_AGENT_DIR` 下）：
  - `pnpm check`
  - `node --test extensions/present/__tests__/*.test.ts`（无 `--test-force-exit` 验证自然退出）
  - `git diff --check`
- **提交检查点**：`docs(present): document present_file extension and navigation`

## 执行方式选择

- 本任务范围清晰、上下文已在主会话完整建立，计划由**主会话直接实施**并执行自检（不额外分派子 Agent，若需独立评审可再决定）；因此 `task.py start` 时可显式使用 `--allow-empty-context`（未使用的 role manifest 保持为空）。
