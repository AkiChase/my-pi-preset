# 设计

## 阶段一：清理无效配置

| 位置 | 改动 |
| --- | --- |
| `runtime/common/config.py` | 删除 `DEFAULT_CODEX_DISPATCH_MODE`、`DEFAULT_CONTEXT_INJECTION_*`、`DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD`、`get_codex_dispatch_mode`、`get_context_injection_limits`、`get_prompt_injection_config` |
| `runtime/common/task_context.py` | 删除 `max_file_bytes` 读取与截断警告分支 |
| `runtime/common/task_store.py` | 删除 `_SUBAGENT_CONFIG_DIRS`、`_CODEX_CONFIG_DIR`、`_has_subagent_platform`；`create` 无条件创建空 JSONL，并清理相关注释 |
| `runtime/common/workflow_phase.py` | codex 分支不读 config，直接返回 `codex-sub-agent`；如 `config` 参数因此无用，保持签名不变以免牵动调用方 |
| `runtime/diagnostics.py` | 删除 `limits` 计算、`context_injection` 校验、输出中的 `limits` 字段 |
| `lib/initialization/diagnostic-runtime.ts` | `exact(v.configuration, …)` 去掉 `limits`，删除 limits 校验、说明文本中的 "Python context limits"，删除 `ts-context-limits` 项 |
| `resources/templates/config.yaml` | 删除 `context_injection` |
| `resources/runtime-baseline.json` | 更新改动文件 `sha256`（`modified: true`）与 `releaseId`（`pi-trellis-runtime-v1-` + digest(`{files, schemaVersion:1}`)，见 `engine.ts` 约 104 行），不改上游 `sourceSha256` |
| `resources/template-baseline.json` | 更新 `config.yaml` 哈希 |

残留键：`parse_simple_yaml` 对未知顶层键不报错，诊断"unknown fields are benign"，删除读取后自然静默（R5）。

测试：`diagnostic-runtime.test.mjs`（fixture 中 `context_injection` 改为断言不报问题）、`python/test_diagnostics.py`（删除 limits 相关）、`initialization.test.mjs` 第 31 行附近模板断言、新增 Python 测试：无平台目录时 create 生成 JSONL、validate 对大文件不再警告。

## 阶段二：配置参考区块

### 区块模板

新增 `resources/templates/config-reference-block.yaml`（登记到 `template-baseline.json`），英文注释，只列生效配置：

```yaml
# pi-trellis:config-reference:start
# Supported options (reference only). Managed by Trellis and refreshed by
# /trellis-init -> Update resources; set options above this block.
#
# session_commit_message: "chore: record journal"  # journal/archive auto-commit message
# max_journal_lines: 2000      # rotate journal-N.md after this many lines
# session_auto_commit: true    # false: write journal/archive files without git add/commit
# protect_default_branch: false  # true: no Trellis auto-commit on the local origin/HEAD branch
# protected_branches:          # extra branch names or fnmatch patterns
#   - release/*
# hooks:                       # shell commands after task events; TASK_JSON_PATH is set
#   after_create: []           # also after_start, after_deactivate, after_archive
# packages:                    # monorepo packages; path, optional type: submodule, git: true
#   frontend:
#     path: packages/frontend
# default_package: frontend
# session:
#   spec_scope: active_task    # or a list of package names
# pi-trellis:config-reference:end
```

`resources/templates/config.yaml` = 生效默认值 + 空行 + 上述区块（字节与 `replaceBlock(undefined→append)` 结果一致，保证新项目为 "Current block"）。

### 接入 `ROOT_BLOCKS`

`root-blocks.ts` 增加 `{ path: ".trellis/config.yaml", source: "config-reference-block.yaml", start, end }`。`reviewRootBlocks` 不变；文件缺失时 `replaceBlock(undefined)` 会产出仅含区块的文件——对 config 不应如此：缺失 config 由模板循环负责恢复。

### 与模板循环的协调（`resources.ts` `resourcePlan`）

模板循环先运行。对 `.trellis/config.yaml`：

- 模板循环已产生变更（安全更新/恢复）：新模板自带当前区块，区块步骤跳过该路径，报告行沿用模板行。
- 模板为 `package-default` 且当前（"Current template"）：区块必然当前，跳过。
- 模板为用户文档（preserved）：执行区块步骤（备份 + 替换/追加）。`next.templates[path]` 已是 `preserved-project`，其 `sha256` 快照更新为写入后的哈希，保持 manifest 与磁盘一致。
- `repair` 模式只报告。

实现上在区块循环前收集模板循环已处理/当前的路径集合并跳过，避免同一路径两个 change。`command.ts` 菜单状态与 `diagnostics.ts` Check 使用 `reviewRootBlocks`：对 config 需同样只在其为用户文档时报告区块问题——提供一个共享判定（例如 `reviewRootBlocks` 接收"跳过路径"参数，由调用方依据 manifest 模板状态传入），保证 Update/Check/菜单三处一致。

初始化 `engine.ts` 与 Adopt `adoption.ts` 的硬编码列表不加 config：初始化通过模板写入区块，Adopt 不碰 config（R10）。

### 文档与规范

- `docs/extensions/trellis/initialization.md`「更新项目资源」节补一段 config 区块说明。
- `.trellis/spec/development/index.md` Built-in Trellis：根区块条目加入 config 区块及与模板循环的协调规则；分支保护条目不变。

## 阶段三：本仓库部署

用 node 调用 `resourcePlan(root,'update')` → 检查报告 → `applyResourcePlan`，与菜单 `Update resources` 同一路径；不手改 `.trellis/scripts` 或 `.trellis/.pi-trellis.json`。随后手工删除本仓库 `.trellis/config.yaml` 中 Codex、`context_injection` 的上游说明。

## 风险与回滚

- 运行时哈希/`releaseId` 不一致会使所有项目运行时校验失败：阶段一以 `runtime-contracts`、`manifest-provenance` 测试兜底。
- 每阶段独立提交，可单独回滚。
