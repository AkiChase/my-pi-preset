# Design：`extensions/present.ts` 与 `terminal.showImages` 默认配置

## 1. 架构与模块所有权

遵循仓库“顶层薄入口 + 子目录实现与测试”约定（`package.json` 声明 `"extensions": ["extensions/*.ts"]`）：

| 路径 | 职责 |
| --- | --- |
| `pi-preset.json` | 在 `settings` 中新增 `"terminal": { "showImages": false }` |
| `extensions/present.ts` | 薄扩展入口，调用 `registerPresentExtension(pi)` |
| `extensions/present/index.ts` | 注册 `present_file` 工具及扩展生命周期管理（`session_shutdown` 清理激活态） |
| `extensions/present/schema.ts` | TypeBox closed schema、参数解析与组合校验、默认/硬上限常量 |
| `extensions/present/inspect.ts` | `execute()` 阶段的轻量文件检查（路径解析、存在性/文件类型检查、图片 MIME 与尺寸嗅探、二进制嗅探、有界元信息统计） |
| `extensions/present/loader.ts` | 展开态按需异步文件加载（有界读取文本/代码/Markdown 行区间；读取/缩放图片与 Kitty PNG 适配） |
| `extensions/present/renderer.ts` | 基于 `extensions/beautify/tool-card.ts` 的 `createToolCardRenderers` 构建合作式工具卡片与展开态懒加载 `Component` |
| `extensions/present/__tests__/*.test.ts` | 参数校验、文件检查、加载上限、渲染（折叠/展开/异步重绘/缺失文件/Beautify 协作/宽度安全）与宿主注册测试 |

## 2. 工具接口与校验契约

### 2.1 工具定义
- `name`: `"present_file"`
- `label`: `"present_file"`
- `description`: 简短明确——将本地文件（图片、Markdown、代码或文本）以默认折叠卡片展示给用户，不把文件内容载入模型上下文。
- `promptSnippet`: `"Display a local image, Markdown, code, or text file to the user in a collapsible card"`
- `promptGuidelines`: 单独一组 `Present_file usage:` 规则，明确：
  - 仅用于向用户展示已存在的本地文件（图表、截图、代码片段、文档等）；不要用它替代正常文字回复；
  - 文件内容不会进入模型上下文（需要模型读取内容请用 `read`）；
  - `offset`/`limit` 仅适用于文本、代码和 Markdown 文件，不可用于图片；
  - 给出简洁示例。

### 2.2 参数 Schema（Closed）
```ts
const PresentFileSchema = Type.Object(
  {
    path: Type.String({ minLength: 1, description: "Path to the local file to display (relative to cwd, absolute, or ~/...)." }),
    title: Type.Optional(Type.String({ description: "Optional short display title shown in the card header." })),
    caption: Type.Optional(Type.String({ description: "Optional brief note shown to the user alongside the file." })),
    offset: Type.Optional(Type.Number({ multipleOf: 1, minimum: 1, description: "1-indexed start line for text/code/markdown files." })),
    limit: Type.Optional(Type.Number({ multipleOf: 1, minimum: 1, description: "Maximum number of lines to display for text/code/markdown files." })),
  },
  { additionalProperties: false },
);
```
运行时 `parsePresentFileArguments(input)` 复检：
- 拒绝未知字段；
- `path` 去除首尾空白后必须非空；
- `title` / `caption` 若提供则需为字符串（纯空白视作未提供）；
- `offset` / `limit` 必须为 `Number.isSafeInteger(v) && v >= 1`（防止 `Type.Number` 绕过直接调用或小数截断）；
- 图片文件传入 `offset` 或 `limit` 时拒绝并提示明确错误。

### 2.3 上限与保护常量
| 常量 | 值 | 说明 |
| --- | --- | --- |
| `DEFAULT_TEXT_LINES` | `200` | 未指定 `limit` 时的默认展示行数上限 |
| `MAX_TEXT_LINES` | `1000` | 单次展示的硬行数上限（超出时钳制到 1000 并在展开态底部提示剩余行数） |
| `MAX_TEXT_BYTES` | `128 * 1024` (128 KiB) | 展开态单次读取的文本字节上限，防止超长单行（如 minified JSON/JS）阻塞 TUI |
| `MAX_LINE_COUNT_SCAN_BYTES` | `2 * 1024 * 1024` (2 MiB) | `execute()` 阶段扫描总行数的文件体积阈值；超过时跳过全文件行数统计，仅记录字节大小 |
| `MAX_IMAGE_BYTES` | `20 * 1024 * 1024` (20 MiB) | 允许展示的图片体积上限，超过在 `execute()` 阶段拒绝 |
| `MAX_IMAGE_WIDTH_CELLS` | `60` | 展开态图片默认最大终端列宽（点击图片可切换至 `Fit` 贴合当前终端宽度） |
| `MAX_IMAGE_HEIGHT_CELLS` | `30` | 展开态图片默认最大终端行高（`Fit` 模式下按终端宽度等比放宽，上限 `60` 行） |
| `FIT_IMAGE_HEIGHT_CELLS` | `60` | `Fit` 模式下图片最大终端行高，避免超长竖图无限撑屏 |
| `IMAGE_RESIZE_MAX_PX` | `1600` | 展开态图片若像素超过该值或体积较大，在 worker 中通过公开 `resizeImage` 缩放后再渲染 |

## 3. 结果结构与 Session 轻量化

### 3.1 返回给 LLM 的 `content`
仅返回 1 个简短 `text` block（绝不含 `image` block 或文件内容）：
- 图片：`Presented image to user: <displayPath> (<width>x<height>, <size>).`
- 文本类：`Presented <kind> to user: <displayPath> (<range or line count>, <size>).`

### 3.2 持久化到 Session JSONL 的 `details`
```ts
export type PresentFileKind = "image" | "markdown" | "code" | "text";

export interface PresentFileDetails {
  version: 1;
  path: string;            // 展示路径（相对 cwd 或原始规范路径）
  resolvedPath: string;    // 绝对路径（展开态按需读取来源）
  kind: PresentFileKind;
  title?: string;
  caption?: string;
  mimeType?: string;       // image/*
  widthPx?: number;
  heightPx?: number;
  language?: string;       // code 语言标识
  fileBytes: number;
  totalLines?: number;     // 仅文本类且 <= 2 MiB 时记录
  offset?: number;
  limit?: number;
}
```
所有字段均为轻量标量，单条 tool result 体积 < 1 KiB。

## 4. Beautify 合作式卡片集成与按需渲染

### 4.1 复用 `createToolCardRenderers`
从 `extensions/beautify/tool-card.ts` 导入 `createToolCardRenderers`，挂到 `pi.registerTool({ name: "present_file", ...cardRenderers, ... })`：
- 自动获得 `renderShell: "self"`、全卡片左键点击展开/折叠、与 Beautify 一致的背景色/内边距/标题排版；
- Beautify 加载时会通过 `withToolCardTiming` 自动识别 `TOOL_CARD_TIMING_ADAPTER` 注入耗时统计；未加载 Beautify 时也能独立正常工作。

### 4.2 卡片头部设计（`describe` 回调）
- `identity`: `"present_file"`
- `summary`: 优先 `title`（若有），否则用 `middlePath(displayPath, availableWidth, lineSuffix)` 适配宽度；若既有 `title` 又有路径，折叠态显示 `title`，展开态在正文顶部附完整路径。
- `statistics`:
  - 图片：`{ label: "image", tone: "muted" }`、`{ label: "1200×800", tone: "muted" }`（若有尺寸）、`{ label: formatBytes(fileBytes), tone: "muted" }`
  - Markdown / Code / Text：类型/语言标签 + 行范围或行数统计（如 `lines 1–200` / `48 lines`）+ 文件大小
  - 折叠态若存在 `caption`，在 `body` 或次要区域展示单行截断提示；否则折叠态 `body` 为 `undefined`（最紧凑单行卡片）。

### 4.3 展开态异步懒加载状态机（无同步渲染 I/O）
遵循 `.trellis/spec/development/index.md`（渲染函数无文件 I/O，按内容与宽度缓存）：

1. 在 `context.state` 中保存每个工具卡片实例的轻量 `PresentBodyComponent`（类似 `beautify/tools/read.ts` 的 `ReadDrawing`）：
   - `state`: `"idle" | "loading" | "ready" | "error"`
   - `revision`: 递增版本号，用于作废过期异步回调
   - `cachedLines` / `cachedWidth` / `cachedThemeName`: 渲染行缓存
2. **折叠态 (`expanded === false`)**：
   - 若此前处于 `loading` 或 `ready`，递增 `revision` 并释放已加载的图片/文本缓存，回归 `"idle"`；
   - 仅返回空数组（或单行 `caption`），**零磁盘读取**。
3. **展开态 (`expanded === true`)**：
   - 若为 `"idle"`：切换为 `"loading"`，捕获当前 `revision` 和激活态检查函数 `isActive()`，发起异步 `loadPreview(details)`，本次 `render(width)` 立即返回 `Loading preview…`；
   - 异步完成时：校验 `isActive()`、当前仍处于 `expanded === true` 且 `revision` 未变；写入预览数据，状态切为 `"ready"`（或 `"error"`），调用 `context.invalidate()` 触发重绘；
   - `"ready"` 渲染策略：
     - **图片**：
       - 仅当终端支持图形协议（`getCapabilities().images`）且已有可渲染数据时实例化 `pi-tui` 的 `Image`，支持两种宽度模式：默认 `compact`（`maxWidthCells: Math.min(width - 2, 60)`、`maxHeightCells: 30`）与 `fit`（`maxWidthCells: Math.max(1, width - 2)`、`maxHeightCells: 60`）；
       - 图片组件外包 `MouseRegion`，左键单击图片本身返回 `{ handled: true }` 并在 `compact (60 cols)` ↔ `fit` 间切换，不触发外层卡片收起；点击标题、元信息、路径说明或卡片内边距则正常冒泡切换折叠/展开；为此在 `extensions/beautify/tool-card.ts` 的 `cardComponent` 中透传 `handleMouse` 至内部 `Box`（不处理鼠标的普通 `body` 返回 `undefined`，零副作用）；
       - 针对 Kitty 协议下的非 PNG 图片：若 `resizeImage` 输出或原图不是 PNG，且当前环境无已注册 PNG transcoder，则通过 `pi-tui` `Image` 自动退化为 `imageFallback` 文本占位，并始终在下方展示 `Path: <displayPath>` 与 `caption`（避免依赖非公开 SDK 内部路径 `image-convert.js`）；
       - 若文件体积或像素较大，在异步加载阶段用公开 `resizeImage` 缩放以减轻终端传输负载；
     - **Markdown**：使用 `pi-tui` `Markdown` 组件 + 基于注入 `theme` 构建的 `MarkdownTheme`（不依赖全局未初始化 theme）；
     - **Code**：使用 `pi-coding-agent` 公开的 `highlightCode(content, language)` + 行号渲染（带 `wrap` 与 `strip` 安全处理）；
     - **Text**：带行号 + `wrap` 渲染；
     - 若因 `DEFAULT_TEXT_LINES` / `MAX_TEXT_LINES` / `MAX_TEXT_BYTES` 发生截断，底部显示明确的 `muted` 提示（例如 `… (showing lines 1–200 of 1250; pass offset/limit to view another range)`）。
   - `"error"` 渲染策略：以 `warning`/`error` 语气显示简洁可读的失败原因（例如文件已被删除、无权限、超过大小上限），并附带原路径。

## 5. 失败处理与生命周期安全

- **无全局可变单例**：激活态（`active` 标志）绑定到 `registerPresentExtension(pi)` 单次激活，在 `session_shutdown` 时置为 `false`，阻止任何已结束会话的延迟异步加载回调触发 `invalidate()`。
- **扩展独立性**：`extensions/present.ts` 只导入 `@earendil-works/pi-coding-agent`、`@earendil-works/pi-tui`、`typebox` 公开 API 以及 `extensions/beautify/tool-card.ts` / `extensions/beautify/layout.ts` / `extensions/beautify/tools/shared.ts` 中的纯渲染工具，不启动后台进程、不持持久文件句柄、不注册全局定时器。
- **回滚友好**：若后续不需要该功能，移除 `extensions/present.ts`、`extensions/present/` 与 `pi-preset.json` 中 `terminal.showImages` 即可完全回滚，不影响其他扩展或历史会话回放。
