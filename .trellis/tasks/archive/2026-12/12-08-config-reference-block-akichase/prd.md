# 清理无效配置并在 config.yaml 维护配置参考区块

## 目标

Pi Trellis 只服务 Pi，但运行时从上游多平台 Trellis 搬来，带着在 Pi 中无效的配置项；同时已有项目的 `.trellis/config.yaml` 属于用户文档，preset 新增配置项后老项目看不到。
本任务分两步：先删掉 Pi 中无效的配置读取，再在 `config.yaml` 末尾维护一个 Trellis 托管、只含注释的配置参考区块，只列 Pi 中生效的配置项，`Update resources` 时刷新。

## 背景事实

- `config.yaml` 是模板资源（`extensions/trellis/resources/templates/config.yaml`，哈希在 `resources/template-baseline.json`）。`resources.ts` 模板循环（约 62-69 行）只在文件与上次部署的包模板一致时安全更新；改过的或 `preserved-project`（Adopt 接管）的文件一律保留。`Apply template` 只处理 workflow/spec。
- 已有托管区块机制 `lib/initialization/root-blocks.ts` `ROOT_BLOCKS`（`AGENTS.md`、`.gitignore`）：`Update resources` 整文件备份后只替换标记之间内容，标记损坏时保留并报冲突；`Check project`（`diagnostics.ts` 约 270 行）和 `/trellis-init` 菜单状态（`command.ts` 约 144 行）使用同一比较。初始化（`engine.ts` 约 484/575 行）和 Adopt（`adoption.ts` 约 56 行）各自硬编码根区块列表，不经过 `ROOT_BLOCKS`。
- Pi 中无效的配置（`runtime/common/config.py` 等）：
  - `context_injection`：上游用于平台 hook 把 JSONL 引用文件内联进子 Agent 首条提示时的字节上限。Pi 派发只传路径和指纹，子 Agent 自行分页读取，不注入、不截断。现仅剩 `task.py validate` 的一条错误警告（`task_context.py` 约 302、376-390 行，"injection will truncate it"）、`runtime/diagnostics.py` 的校验与 `limits` 输出，以及 `diagnostic-runtime.ts` 对 `limits` 的解析和 `ts-context-limits` 跳过项。包模板还把它写成生效配置。
  - `codex.dispatch_mode`：Codex 专用；读取点 `config.get_codex_dispatch_mode`、`task_store._has_subagent_platform`、`workflow_phase.py` 的 codex 标签分支。
  - `prompt_injection.skip_keyword`：`get_prompt_injection_config` 无调用方。
  - `task_store._has_subagent_platform` 探测 `.claude`、`.codex`、`.pi` 等十几个平台目录决定建任务时是否创建 JSONL；Pi 项目必有 `.pi`，判断恒为真。
- Pi 中生效的配置：`session_commit_message`、`max_journal_lines`、`session_auto_commit`、`protect_default_branch`、`protected_branches`、`hooks`（`after_create`/`after_start`/`after_deactivate`/`after_archive`）、`packages`、`default_package`、`session.spec_scope`。
- 本仓库 `.trellis/config.yaml` 是上游旧版，包含 Codex、`context_injection` 等无效说明，没有分支保护说明。

## 需求

### 阶段一：清理无效配置

- R1：运行时删除 `context_injection`、`codex`、`prompt_injection` 的读取函数、默认值和调用点；`task.py validate` 不再输出截断警告。
- R2：`_has_subagent_platform` 及平台目录列表删除，`task.py create` 始终创建空的 `implement.jsonl` / `check.jsonl`。
- R3：`workflow_phase.py` 的 codex 标签不再读取配置（固定为原默认 `codex-sub-agent`）。
- R4：`runtime/diagnostics.py` 不再校验和输出 `limits`；`diagnostic-runtime.ts` 同步删除 `limits` 字段要求、说明文本和 `ts-context-limits` 项。
- R5：已有项目 config 中残留的这些键按未知字段处理：静默忽略、不报错、不警告。
- R6：包模板删除 `context_injection`；运行时与模板基线哈希、`releaseId` 同步更新。

### 阶段二：配置参考区块

- R7：`config.yaml` 末尾有标记界定的托管区块（`# pi-trellis:config-reference:start` / `# pi-trellis:config-reference:end`），区块内只有 YAML 注释，只列上面"生效"的配置项及运行时默认值、一句作用说明，并提示"在区块外设置，区块由 Update resources 刷新"。
- R8：`.trellis/config.yaml` 加入 `ROOT_BLOCKS`：`Update resources` 对过期/缺失区块先整文件备份再替换/追加，区块外内容逐字不变；标记损坏时保留并报冲突。`Check project` 和菜单状态同样报告。
- R9：包模板本身包含当前区块，新初始化项目区块即为当前；包默认 config 由模板循环更新时，区块步骤不再对同一文件产生第二次变更，也不会导致它下次被判为用户文档。
- R10：Adopt 不写入 config 区块（保持"config 原样保留"的承诺）；接管后由 `Update resources` 补上。
- R11：`docs/extensions/trellis/initialization.md` 说明 config 末尾区块由 Trellis 管理、更新时刷新、配置写在区块外；规范 `.trellis/spec/development/index.md` 的 Built-in Trellis 小节同步更新根区块与配置说明。

### 阶段三：本仓库部署

- R12：在本仓库通过 `Update resources` 同一代码路径（`resourcePlan`/`applyResourcePlan`）部署新运行时、模板和区块；手工删除本仓库 config 中上游遗留的无效说明（Codex、`context_injection`），保留现有生效值。

## 验收标准

- [ ] `rg` 在 `extensions/trellis/runtime` 和 `lib` 中找不到 `context_injection`、`codex.dispatch_mode`/`get_codex_dispatch_mode`、`prompt_injection`、`_SUBAGENT_CONFIG_DIRS`。
- [ ] 带有 `context_injection`/`codex`/`prompt_injection` 的 config：`task.py validate`、`Check project` 均无相关警告或错误。
- [ ] 在没有 `.pi` 等平台目录的项目里 `task.py create` 仍创建两个 JSONL。
- [ ] 老项目（用户改过的 config、无区块）执行 `Update resources`：预览显示追加区块，确认后备份存在，原内容逐字保留，区块在末尾。
- [ ] 区块已是当前版本时无写入；标记重复/不完整时 Update 阻塞报冲突，`Check project` 报错误级问题。
- [ ] 新初始化项目 config 含区块且无 `context_injection`，`Check project` 无区块问题；包默认 config 经旧模板 → 新模板更新后一次完成、下次仍为 "Current template"。
- [ ] Adopt 后 config 字节不变。
- [ ] Python 读取带区块的 config 与不带区块结果相同。
- [ ] `node --test extensions/trellis/__tests__/*.test.mjs extensions/shared/scroll-panel/__tests__/*.test.ts` 与 `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` 通过。

## 不做

- 不改写、合并或迁移用户已有的配置值；不对残留无效键给出提示。
- 不扩展 `Apply template` 覆盖 config；不另写独立配置参考文档。
- 不清理配置以外的多平台遗留（`workflow_phase.py` 平台标记过滤、`active_task.py` 平台列表等），另开任务处理。
