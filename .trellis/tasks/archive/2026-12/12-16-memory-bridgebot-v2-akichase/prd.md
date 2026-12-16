# PRD：Memory 插件升级（采用 Bridgebot 分层纯文件系统架构）

## 1. 背景与目标

现有项目记忆插件（`extensions/memory.ts` + `extensions/memory/`）采用“单条记忆一个平铺 `.md` 文件 + 强约束 4 分类 + 64 位 SHA256 `expectedRevision` + 仅按 name/description 字面子串过滤”的模型，日常使用存在以下痛点：
- 记一条小事实必须构思全局唯一 slug、description、type 和正文，摩擦偏大；
- 无法对正文内容做全文检索，尤其是中文连续词召回差；
- 更新/删除强依赖先读取完整文件拿到 64 位 revision 再整篇覆写，无法局部修改或置顶；
- 启动快照按文件名字母序截断，既无置顶保护也无最新优先；
- 文件或目录超限时直接报错拒写，缺少冷归档滚存与去重压缩能力。

本次参考 `local/bridgebot` 的纯文件系统 Memory 架构，将 `extensions/memory` 升级为 **L0/L1/L2 + Archive 渐进式分层存储 + 零依赖 CJK/ASCII BM25 全文检索 + 低摩擦条目 CRUD + 自动滚存/压缩/索引自愈** 的完整实现。

## 2. 范围（Scope）

### In Scope
1. **核心存储与分层布局**（复用 `~/.pi/agent/memory/projects/<project-id>/`，沿用现有 `identity.ts` 项目识别与 `memory.json` 开关）：
   - L0：`MEMORY.md`（全局单行事实索引，硬上限 10,000 字符，支持 `[pinned]`）。
   - L1：`memory/INDEX.md` 及多级子目录 `memory/topics/<dir>/INDEX.md`（自动派生导航索引）。
   - L2：`memory/topics/<a/b/...>.md`（最多 4 级主题路径，单文件硬上限 10,000 字符，85% 软阈值标记 `compact_pending`；YAML frontmatter + 多条 `## mem_<hex> (YYYY-MM-DD) [pinned]` 条目，含单行 `fact` 和可选 `detail`）。
   - 冷归档：`memory/archive/topics/<a/b/...>-YYYY-MM.md`（超限时自动滚存最老非 pinned 条目，并保留归档指针）。
   - 保留现有安全基线：单写者文件锁（`.memory-lock`）、原子替换、symlink 逃逸拒绝、UTF-8 校验、常见密钥/私钥拦截。
2. **零依赖中英混合全文检索**：
   - 移植 Bridgebot 的 CJK bigram + ASCII/标识符子段混合分词与 BM25 条目级聚合打分（精确短语加分、标题行加分、活跃/归档类型权重、时间衰减 tie-break、同条目去重）。
3. **6 个零歧义 Agent 工具**（严格遵循 `extensions/shared/tool-arguments.ts` 无 JSON `null` 哨兵规范）：
   - `memory_tree`（L1 浏览主题树）
   - `memory_get`（L2 读取单个主题或归档文件）
   - `memory_search`（L2/L3 BM25 全文检索）
   - `memory_add`（追加单条记忆，自动分配 `mem_<8hex>`）
   - `memory_update`（按短 ID 局部修改 `fact` / `detail` / `pinned`）
   - `memory_forget`（按短 ID 或唯一关键词删除单条，多命中时返回候选列表拒绝误删）
4. **Prompt 启动注入升级**：
   - 保留 Pi 单次启动快照机制（`MEMORY_STARTUP` / `MEMORY_SECTION`，不破坏 prompt cache）。
   - 快照内容升级为：**pinned 优先 + 最新优先的 L0 事实摘录** + **L1 Topic 树概览**。
5. **命令与只读 TUI 面板升级**：
   - `/memory` 打开升级后的只读 TUI 面板，浏览 Topic 树（支持 `/` 过滤、切换归档显示、`r` 刷新）与主题条目详情（渲染 Markdown、展示 pinned/日期/归档指针）。
   - `/memory tree [prefix]`、`/memory search <query>`、`/memory compact [topic]`、`/memory reconcile`、`/memory on`、`/memory off`、`/memory help`。
6. **测试与用户文档同步更新**：
   - 重写/补齐 `extensions/memory/__tests__/` 全套测试（含 schema 校验、BM25 检索、滚存归档、去重压缩、索引自愈、TUI 面板、Prompt 注入、安全/并发边界）。
   - 同步更新跨模块受影响测试（`tool-schema-sentinels.test.ts`、`prefix-sdk.test.ts`、`system-inheritance` 兼容性）。
   - 更新 `docs/extensions/memory.md`（遵循 `agent-only-tool-usage` 与 `no-migration-user-docs` 约束：不写 Agent 参数教学、不写迁移历史）。

### Out of Scope（明确排除）
- 不编写旧版扁平 `.md` 记忆格式的运行时自动兼容或自动迁移代码（用户后续自行清理或手动迁移，可借助 `/memory reconcile` 重建索引）。
- 不移植 Bridgebot 的飞书群聊（`groups/<chat_id>`、解散归档、`memory-group-sync`）、`SOUL.md`/`AGENTS.md` 生成、`shared/` 资产同步、`Orca` 路径守卫或后台 LLM 自动提取/自动语义压缩。
- 不新增外部 npm 依赖，不修改 `package.json` 依赖声明或 lockfile。
- 不将 `/memory` TUI 面板改为可编辑 UI（仍保持只读浏览）。

## 3. 验收标准（Acceptance Criteria）

1. **存储与检索**：
   - 支持最多 4 级主题路径读写、短 ID 生成、单文件 ≤ 10,000 字符硬上限自动滚存到 `memory/archive/`、`[pinned]` 置顶保护、确定性去重压缩（`compact`）及从 L2 重建 L0/L1 索引（`reconcile`）。
   - 中文连续词（如“网关下划线请求头”）与英文/连字符标识符均能通过 `memory_search` 正确召回并按 BM25 排序去重。
2. **工具协议与安全**：
   - 6 个工具均通过 `tool-schema-sentinels.test.ts`（零 JSON `null`）与 Pi 实际 `validateToolArguments` 校验；所有未知字段、非法哨兵、非法路径遍历、symlink 与常见密钥均在落盘前拒绝。
3. **Prompt 与缓存**：
   - `before_agent_start` 保持一次注入与固定 `MEMORY_RULES` section，`prefix-sdk.test.ts` 和 `agent-tasks` 继承测试全部通过。
4. **命令与 TUI**：
   - `/memory` TUI 面板可无 I/O 渲染 Topic 树和条目详情，支持键盘导航、过滤、归档切换、刷新与滚轮滚动；`/memory compact` 与 `/memory reconcile` 正常工作。
5. **全量验证**：
   - 在隔离 `PI_CODING_AGENT_DIR` 下，聚焦自然退出测试、`pnpm typecheck` 与 `pnpm check` 全部通过。

## 4. 授权边界

- 当前处于 **Phase 1（Plan）**，仅编写规划文档，不修改产品代码。
- 经用户显式批准规划并执行 `task.py start` 后，方可按 `implement.md` 分阶段实现、验证并做本地阶段提交；不包含 push、重排历史、依赖安装或个人环境同步。
