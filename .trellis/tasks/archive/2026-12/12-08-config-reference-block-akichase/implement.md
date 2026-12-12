# 实施计划

执行方式（用户要求）：阶段一、二通过 `trellis_dispatch` 派发 `trellis-implement`（共享源目录，未绑定 worktree，模型 mp-chat/step-5-working），随后派发 `trellis-check`（mp-chat/step-5-working）独立审查并可自修，主会话核对 check 结论与实际 diff 后提交；阶段三由主会话执行。`implement.jsonl`/`check.jsonl` 已 curated 3 条 spec。命令在仓库外临时 `PI_CODING_AGENT_DIR` 隔离下运行，原始输出放 `mktemp -d` 目录。

## 阶段一：清理无效配置（完成）

- [x] 按 design.md 修改 `config.py`、`task_context.py`、`task_store.py`、`workflow_phase.py`、`diagnostics.py`、`diagnostic-runtime.ts`、模板 `config.yaml`
- [x] 更新 `runtime-baseline.json`（文件哈希 + `releaseId`）、`template-baseline.json`
- [x] 更新/新增测试（diagnostic-runtime、test_diagnostics、initialization、create/validate Python 测试）
- [x] 验证：
  - `rg -n "context_injection|get_codex_dispatch_mode|dispatch_mode|prompt_injection|_SUBAGENT_CONFIG_DIRS" extensions/trellis/runtime extensions/trellis/lib`
  - `node --test extensions/trellis/__tests__/*.test.mjs`
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'`
- [x] 提交：`refactor(trellis): drop config options unused by Pi`

## 阶段二：配置参考区块（完成）

- [x] 新增 `config-reference-block.yaml`，重写模板 `config.yaml`，登记 baseline
- [x] `root-blocks.ts` 接入；`resources.ts`、`diagnostics.ts`、`command.ts` 共享跳过判定
- [x] 测试（`root-block-update.test.mjs` 扩展）：老项目追加+备份+逐字保留；当前无写入；标记损坏冲突；新项目当前；包默认旧模板一次更新且下次 Current template；Adopt 后 config 不变；Python 解析带区块等价
- [x] 文档 `initialization.md`、规范 `development/index.md`
- [x] 验证：上述 node/python 套件 + `node --test extensions/shared/scroll-panel/__tests__/*.test.ts` + `git diff --check`
- [x] 提交：`feat(trellis): maintain config reference block in config.yaml`

## 阶段三：本仓库部署

- [x] node 调用 `resourcePlan`/`applyResourcePlan` 部署；核对报告行与备份
- [x] 手工清理本仓库 `.trellis/config.yaml` 上游遗留说明
- [x] （安装 preset 更新并 /reload 后补做）验证：`python3 ./.trellis/scripts/task.py validate <task>`、Check project（`collectDiagnostics`）无区块/配置问题
- [x] 提交：`chore(trellis): refresh deployed runtime and config`（`8976b93`；补做验证记录 `a23e8ec`）

## 执行记录

### 阶段一

- 实施：`trellis-implement`（agent_trellis_implement_0_82d74f02）。中途 3 次测试编写错误（Python 三引号、mock 目标、JS 转义）修正后重跑通过。
- 审查：`trellis-check`（agent_trellis_check_1_b8e9cf99），PASS with fixes：修正 `runtime/task.py` 两处过时的"仅子 Agent 平台创建 JSONL"说明，新增对应回归测试，重算 `task.py` 哈希与 `releaseId`（`pi-trellis-runtime-v1-ad3d7857…`）；独立重算 34 个运行时哈希全部一致，上游 `sourceSha256` 未变。
- 最终验证（隔离 `PI_CODING_AGENT_DIR`）：
  - `node --test extensions/trellis/__tests__/*.test.mjs` → exit 0，485 通过
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → exit 0，46 通过
  - `git diff --check` → exit 0
  - 主会话 `rg -n "context_injection|dispatch_mode|prompt_injection|SUBAGENT_CONFIG|subagent_platform|ts-context-limits" extensions/trellis/runtime extensions/trellis/lib` → exit 1（无匹配）

### 阶段二

- 实施：`trellis-implement`（agent_trellis_implement_2_c869f495）。偏离设计一处：`engine.ts` 的 `appendBlock`/`replaceBlock` 未知标记检测加入 `pi-trellis:config-reference:`，使误放到 `AGENTS.md`/`.gitignore` 的 config 标记成为冲突而非静默接受。中途 focused 测试与全量 node 各有失败（测试脚手架、模板/区块协调缺陷、旧正则匹配注释示例、诊断读取预算），修正后重跑通过。
- 审查：`trellis-check`（agent_trellis_check_3_3bac0e29），PASS with fixes：修正区块中 `session.spec_scope`/`default_package` 未设置时的默认说明与 package `path` 回退说明并重算哈希；`skipRootBlockForTemplate` 接受 `undefined`（tsc 报错）；补充区块内容清单、默认值、模板字节等于 `appendBlock` 结果、误放标记冲突等测试。确认 `engine.ts` 改动必要；14 个模板基线哈希独立核对一致。
- 最终验证（隔离 `PI_CODING_AGENT_DIR`）：
  - `node --test extensions/trellis/__tests__/*.test.mjs extensions/shared/scroll-panel/__tests__/*.test.ts` → exit 0，503 通过
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → exit 0，47 通过
  - `git diff --check` → exit 0；`node node_modules/typescript/bin/tsc -p tsconfig.json` → exit 0

### 阶段三

- 主会话手工删除本仓库 `.trellis/config.yaml` 中上游 `Codex (dispatch behavior)` 与 `Sub-agent context injection limits` 两节（之后 grep `codex|context_injection` 为 0）。
- 首次部署：`resourcePlan(root,'update')` 预览 6 个运行时 Safe update + config "Missing block — backup and restore"，无冲突；`applyResourcePlan` 备份 `.trellis/.runtime/resource-backups/b48e6181-…`；第二次计划 0 变更，config 为 "Current block"。
- 发现老 config 追加区块时与上方内容之间没有空行（`appendBlock` 只补换行符）。经用户同意单独修正：`root-blocks.ts` 对 config 追加时保证区块前恰好一个空行（保留 CRLF），新增测试；提交 `36bc6b6 fix(trellis): separate appended config block with a blank line`。验证（隔离 `PI_CODING_AGENT_DIR`）：focused `root-block-update.test.mjs` 19/19；`node --test extensions/trellis/__tests__/*.test.mjs extensions/shared/scroll-panel/__tests__/*.test.ts` exit 0，504 通过；Python 47 通过；`tsc -p tsconfig.json` exit 0；`git diff --check` exit 0。
- 从首次备份恢复清理后的 config 并重新部署：仅 config 一项变更，备份 `68e54011-…`；第二次计划 0 变更、无冲突；manifest 中 config 为 `preserved-project`，快照 sha256 与磁盘一致；区块前有空行。
- 限制（NOT_RUN）：当前 Pi 会话加载的安装版 preset（`~/.pi/agent/git/github.com/AkiChase/my-pi-preset`，a142293）不认新 `releaseId`，`task.py validate` 被拦截（"Unsupported project runtime release"）。需用户 push、更新安装版 preset 并 /reload 后补跑 `task.py validate` 与 Check project。
- 补做验证（用户 push、安装版 preset 更新到 8976b93 并 /reload 后）：
  - `python3 ./.trellis/scripts/task.py validate .trellis/tasks/12-08-config-reference-block-akichase` → exit 0，implement/check 各 3 条，全部通过
  - Check project（`runDiagnostics({cwd})`，含 Python runtime probe）→ 22 项，非 pass 0；`inventory:root-block`、`effective-config`、`runtime-probe` 均 pass
