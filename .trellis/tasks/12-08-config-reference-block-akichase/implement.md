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

## 阶段二：配置参考区块

- [ ] 新增 `config-reference-block.yaml`，重写模板 `config.yaml`，登记 baseline
- [ ] `root-blocks.ts` 接入；`resources.ts`、`diagnostics.ts`、`command.ts` 共享跳过判定
- [ ] 测试（`root-block-update.test.mjs` 扩展）：老项目追加+备份+逐字保留；当前无写入；标记损坏冲突；新项目当前；包默认旧模板一次更新且下次 Current template；Adopt 后 config 不变；Python 解析带区块等价
- [ ] 文档 `initialization.md`、规范 `development/index.md`
- [ ] 验证：上述 node/python 套件 + `node --test extensions/shared/scroll-panel/__tests__/*.test.ts` + `git diff --check`
- [ ] 提交：`feat(trellis): maintain config reference block in config.yaml`

## 阶段三：本仓库部署

- [ ] node 调用 `resourcePlan`/`applyResourcePlan` 部署；核对报告行与备份
- [ ] 手工清理本仓库 `.trellis/config.yaml` 上游遗留说明
- [ ] 验证：`python3 ./.trellis/scripts/task.py validate <task>`、Check project（`collectDiagnostics`）无区块/配置问题
- [ ] 提交：`chore(trellis): refresh deployed runtime and config`

## 执行记录

### 阶段一

- 实施：`trellis-implement`（agent_trellis_implement_0_82d74f02）。中途 3 次测试编写错误（Python 三引号、mock 目标、JS 转义）修正后重跑通过。
- 审查：`trellis-check`（agent_trellis_check_1_b8e9cf99），PASS with fixes：修正 `runtime/task.py` 两处过时的"仅子 Agent 平台创建 JSONL"说明，新增对应回归测试，重算 `task.py` 哈希与 `releaseId`（`pi-trellis-runtime-v1-ad3d7857…`）；独立重算 34 个运行时哈希全部一致，上游 `sourceSha256` 未变。
- 最终验证（隔离 `PI_CODING_AGENT_DIR`）：
  - `node --test extensions/trellis/__tests__/*.test.mjs` → exit 0，485 通过
  - `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` → exit 0，46 通过
  - `git diff --check` → exit 0
  - 主会话 `rg -n "context_injection|dispatch_mode|prompt_injection|SUBAGENT_CONFIG|subagent_platform|ts-context-limits" extensions/trellis/runtime extensions/trellis/lib` → exit 1（无匹配）

