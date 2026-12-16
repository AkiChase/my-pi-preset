# Design：Memory 插件 V2（Bridgebot 分层纯文件系统架构）

## 1. 架构总览与目录布局

沿用现有项目存储根目录 `~/.pi/agent/memory/projects/<project-id>/`（由 `extensions/memory/identity.ts` 计算），内部采用 Bridgebot 通用纯文件系统结构（剥离飞书 `groups/` 与 `shared/`）：

```text
~/.pi/agent/memory/projects/<project-id>/
├── .memory-lock                         # 单写者进程文件锁（沿用 lock.ts）
├── MEMORY.md                            # L0 全局单行事实索引（≤ 10,000 chars）
└── memory/
    ├── INDEX.md                         # L1 完整主题树导航索引（自动派生）
    ├── topics/                          # L2 多级主题文件（最深 4 层，单文件 ≤ 10,000 chars）
    │   ├── general.md
    │   └── <a/b/...>/
    │       ├── INDEX.md                 # 子目录自动派生索引
    │       └── <name>.md
    └── archive/                         # 冷归档（滚存/压缩历史，只追加不主动占 L0 预算）
        └── topics/
            └── <a/b/...>-YYYY-MM.md
```

### 文件格式约定
- **L0 `MEMORY.md`**：
  ```markdown
  # Memory

  <!-- One concise durable fact per line; full details live under memory/topics/. -->

  - [mem_a1b2c3d4] (build/pnpm) [pinned] Use pnpm with autoInstallPeers=false (see memory/topics/build/pnpm.md)
  ```
- **L2 `memory/topics/<topic>.md`**：
  ```markdown
  ---
  topic: build/pnpm
  updated_at: 2026-12-16T10:00:00.000Z
  compact_pending: true
  archive: memory/archive/topics/build/pnpm-2026-12.md
  ---

  # build/pnpm

  > Archived history: `memory/archive/topics/build/pnpm-2026-12.md`

  ## mem_a1b2c3d4 (2026-12-16) [pinned]
  Use pnpm with autoInstallPeers=false

  Detailed explanation of why and how to apply.
  ```

## 2. 模块划分与文件所有权

保持 `extensions/memory.ts` 为薄入口，内部模块按职责清晰解耦（叶子模块无循环依赖）：

| 模块 | 职责 | 变更方式 |
| --- | --- | --- |
| `extensions/memory/identity.ts` | Git / 非 Git 项目 ID 计算 | **保留不变** |
| `extensions/memory/config.ts` | `~/.pi/agent/memory.json` `enabled` 开关读写 | **保留不变** |
| `extensions/memory/lock.ts` | `.memory-lock` 进程文件锁 + 死锁清理 | **保留不变** |
| `extensions/memory/paths.ts` | `safeDirectory`、`safeFile`、`openRead`、`boundedRead`、`utf8`、`atomicReplace`（拒绝 symlink/hardlink 逃逸） | **小幅扩展**：增加 `assertInsideRoot`（词法 + 无 symlink 约束），`atomicReplace` 兼容 `"topic" \| "index" \| "archive" \| "config"` |
| `extensions/memory/layout.ts` | **新增（移植自 bridgebot `memory-layout.ts`）**：常量（`MAX_FILE_CHARS=10_000`、`COMPACT_TRIGGER_CHARS=8_500`、`MAX_TOPIC_DEPTH=4`）、`normalizeTopic`、`topicMatchesPrefix`、`topicToRelativeFile`、`topicToArchiveRelativeFile`、`parseTopicFileMarkdown`、`renderTopicFileMarkdown`、`parseMemoryIndex`、`formatIndexLine`、`fitTopicDocToBudget`、`fitMemoryIndexToBudget`、`MemoryError` 与 `checkSecrets`（统一保留现有严格密钥规则 + Bridgebot 额外 token 规则） | **新建，取代原 `policy.ts`**（或保留 `policy.ts` 仅导出错误/密钥工具，避免破坏过多引用；推荐直接用 `layout.ts` + 精简 `policy.ts`） |
| `extensions/memory/search.ts` | **新增（移植自 bridgebot `memory-search.ts`）**：零依赖 `tokenizeHybridText`、`parseHybridSearchQuery`、`scoreMemoryDocsBm25` | **新建** |
| `extensions/memory/store.ts` | **重写核心实现**：`MemoryStore` 类，提供 `initialize`、`add`、`update`、`forget`、`tree`、`get`、`search`、`compact`、`reconcile`、`readIndex`（均复用 `withFileMutationQueue` + `withLock` + `atomicReplace` + `safeDirectory`/`safeFile` 安全原语） | **重写** |
| `extensions/memory/tools.ts` | **重写工具注册**：注册 6 个零歧义工具，全部通过 `extensions/shared/tool-arguments.ts` 校验闭合 schema 与 `"null"`/`"default"` 哨兵 | **重写** |
| `extensions/memory/prompt.ts` | **升级 Prompt 构建**：保留 `MEMORY_SECTION`、`MEMORY_STARTUP`、`MEMORY_RULES`（保持 `"Use project memory"` 供 `system-inheritance` 识别），实现 `selectMemoryBodyForPrompt`（pinned 优先 + 最新优先，默认预算 6,000 chars）与 `buildTopicTreeOverview`（默认预算 1,600 chars） | **重写** |
| `extensions/memory/preview.ts` | **升级预览与诊断**：`displayText`、`commandDiagnostic`、`readTopicDetailPreview`（对超限外部手工修改文件做有界安全预览） | **更新** |
| `extensions/memory/panel.ts` | **升级只读 TUI 面板**：列表页展示 Topic 树（topic 路径、条目数、字符数/上限、`[compact]`/`[archive]` 标记、最新一条摘要），支持 `/` 过滤、`a` 切换是否显示归档、`Enter` 查看主题详情、`r` 刷新；详情页渲染完整主题 Markdown + 关联归档列表 | **更新** |
| `extensions/memory/command.ts` | **升级 `/memory` 命令**：无参打开 TUI 面板（非 TUI 输出状态摘要）；新增 `/memory tree [prefix]`、`/memory search <query>`、`/memory compact [topic]`、`/memory reconcile`；保留 `/memory on`、`/memory off`、`/memory help` | **更新** |
| `extensions/memory.ts` | 保持 `session_start` / `before_agent_start` / `session_shutdown` 生命周期、`epoch` 隔离与单次启动快照逻辑；调整 `hasStartup` 旧格式检测以兼容新 `MEMORY.md` 标记 | **小幅更新** |

## 3. 6 个工具的精确接口契约

所有工具 schema 均使用 `additionalProperties: false`、所有字段必填、**零 JSON `null`**、数值型整数参数遵循 `extensions/shared/tool-arguments.ts` 或 `Type.Number({ multipleOf: 1 })` + 运行时安全整数校验。

| 工具名 | 参数 Schema | 校验与行为 |
| --- | --- | --- |
| `memory_tree` | `prefix`: `sentinelString`（`"null"` 为全部，或主题前缀如 `"build"`）<br>`includeArchive`: `Type.Boolean()` | 返回 JSON：`{ total, nodes: [{ path, kind, topic, entryCount, charCount, maxChars?, compactPending?, updatedAt?, preview? }] }`（按需受 16 KiB 响应预算保护或截断提示）。 |
| `memory_get` | `topic`: `Type.String({ minLength: 1, maxLength: 200 })`（规范 topic 如 `"build/pnpm"` 或归档路径 `"archive/topics/..."`）<br>`includeArchive`: `Type.Boolean()` | 读取完整主题元数据、条目与 Markdown 正文；`includeArchive=true` 时附带关联月度归档文件路径列表。不存在时返回 `isError: true`。 |
| `memory_search` | `query`: `Type.String({ minLength: 1, maxLength: 200 })`<br>`topicPrefix`: `sentinelString`（`"null"` 为全部）<br>`includeArchive`: `Type.Boolean()`<br>`limit`: `integerString(["default"], ...)`（默认 `20`，范围 `1..50`） | 执行 CJK bigram + ASCII 子段 BM25 条目级检索，按 `score` 降序去重，返回 `{ total, hits: [{ path, kind, topic, entryId?, line, snippet, score }] }`。 |
| `memory_add` | `fact`: `Type.String({ minLength: 1, maxLength: 300 })`（单行规范化）<br>`topic`: `sentinelString`（`"default"` → `"general"`，或 1–4 级路径）<br>`detail`: `sentinelString`（`"null"` 表示无详情，否则 ≤ 3,000 字符）<br>`pinned`: `Type.Boolean()` | 校验敏感信息与路径安全后加锁写入：追加 `mem_<8hex>` 到主题文件，超 10,000 字符自动滚存最老非 pinned 条目到月度归档，同步更新 `MEMORY.md` 与 `INDEX.md`。返回新条目 ID、路径、`archivedCount`、`compactPending`。 |
| `memory_update` | `id`: `Type.String({ pattern: "^mem_[a-f0-9]{8}$" })`<br>`fact`: `sentinelString`（`"null"` 保持不变）<br>`detail`: `sentinelString`（`"null"` 保持不变；`""` 不允许，清空由传新值或后续扩展，保持最小面）<br>`pinned`: `nullableEnum(["true", "false"])`（`"null"` 保持不变） | 至少需修改一项（三者全 `"null"` 时返回 `isError: true`）；定位对应主题文件局部更新条目、重新执行预算滚存与索引同步。找不到 ID 返回 `isError: true`。 |
| `memory_forget` | `target`: `Type.String({ minLength: 1, maxLength: 200 })`（精确 `mem_<8hex>` 或关键词） | 精确 ID 直接删除；关键词仅唯一命中时删除，多命中时返回 `isError: true` 并列出候选 ID 和摘要（`ambiguous`），未命中返回 `isError: true`。同步从主题文件、`MEMORY.md` 与 `INDEX.md` 移除。 |

> **安全边界**：所有写入/删除/压缩/自愈操作均先检查 `readEnabled(agentDir)`（关闭记忆时读/搜仍可用，写/删/压缩/自愈被拒绝），并在 `withFileMutationQueue` + `withLock` 下执行；任何异常通过固定安全的 `MemoryError` 诊断返回，不泄露原始 OS 路径或密钥明文。

## 4. Prompt 启动注入与跨模块兼容性

1. **启动快照内容**（`buildMemoryPrompt(store)`）：
   - 仅读磁盘，不触发写操作；若项目尚无记忆，输出简洁空态提示。
   - 组成：
     1. 头部说明（单次快照、非实时目录，需最新内容时调用 `memory_tree` / `memory_get` / `memory_search`）。
     2. **L0 索引摘录**（上限 6,000 chars）：按 **pinned 优先 + 最新优先（从尾部倒序选取）** 裁剪 `MEMORY.md`，超预算时头部注明省略条数。
     3. **L1 Topic 树概览**（上限 1,600 chars）：按最近更新时间/条数排序列出活跃主题与条数，提示渐进查询工具。
2. **跨模块兼容影响点**：
   - `extensions/agent-tasks/src/system-inheritance.ts`：导入 `MEMORY_RULES` 并检查 `sections.project_memory`。保持 `MEMORY_RULES` 导出名称、以 `# Project memory\nUse project memory ...` 开头，以及 `MEMORY_SECTION = "project_memory"`、`MEMORY_STARTUP = "project-memory-startup"` 不变，确保子 Agent 继承与脱敏逻辑继续通过。
   - `extensions/shared/model-context/__tests__/prefix-sdk.test.ts`：更新 fixture 调用从 `store.write(input(...))` / `memory_list` 切换为 `store.add(...)` / `memory_tree`，保持 prefix-cache 断言强度不变。
   - `extensions/__tests__/tool-schema-sentinels.test.ts`：将必检工具名中的 `memory_write` 更新为新的 6 个 memory 工具名。

## 5. 失败处理与回滚策略

- **单文件写入原子性**：沿用 `atomicReplace`（同目录临时文件 + `fsync` + `rename` + 目录 `fsync`），`PublishedError` 明确上报持久化确认失败而非吞错。
- **部分写入中断自愈**：如果写完 L2 主题文件后更新 `MEMORY.md` 失败，工具返回明确提示，用户或后续维护可通过 `/memory reconcile` 从 L2 主题文件一键重建 `MEMORY.md` 与 `INDEX.md`。
- **外部损坏/超大文件**：TUI 面板读取外部手工改大的主题文件时，按有界预算截断预览并显示只读警告，绝不崩溃或覆写用户文件。
- **回滚**：每阶段独立提交到本地 Git，若某阶段验证失败可直接回退对应提交而不影响已完成阶段。
