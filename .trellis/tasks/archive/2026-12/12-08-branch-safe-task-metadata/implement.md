# 实施计划

## 授权

用户审阅最终规划（含“只按 parent、不兼容官方混用”与方案 A 默认关闭）后回复“开工吧”，批准按阶段连续实施、验证并作 scoped 本地提交；不授权 push、安装/依赖获取、部署项目 `.trellis/scripts`、archive/journal。

启动记录：`task.py start --allow-empty-context`（implement.jsonl 有意为空，主会话直接实施；check.jsonl 已 curated 3 条 spec）。CLI 提示 `branch == base_branch == main`，本仓库单人在 main 开发，归档时另行处理。

## 执行与审查

主会话直接实施三个阶段（范围清楚、上下文已在主会话）；最终由 `trellis-check` 独立审查一次跨阶段一致性（派发前准备 `check.jsonl`）。各阶段先主会话自查与 focused 测试再提交。所有命令在仓库外临时 `PI_CODING_AGENT_DIR` 隔离下运行，使用现有 SDK。

## 阶段 1：children 派生（R1）

- [x] 读完 `task_store.py` create/add/remove-subtask/archive、`tasks.py`、`task_records.py`、`session_context.py`、`runtime/task.py` list/current、`index.ts` footer/概览、`lib/task-browser/{reader,component}.ts` 及现有测试。
- [x] Python：parent 索引与派生 children；写路径不再改父任务；remove-subtask 只写子任务；读取忽略存储的 children，新 skeleton 不含 children（同步初始化 reusedTask 校验）；父任务有未归档子任务时 archive 拒绝，删除清除子任务 parent 的跨任务写入。
- [x] TS：footer 有界派生计数；viewer 只按 parent 建树、删除 children 相关诊断，Metadata 用派生子任务。
- [x] 回归：AC1–AC4（含 AC2b 父任务归档拒绝、真实 git 两分支合并无冲突）；存储 children 被忽略；进度计数含归档子任务。
- [x] 更新 runtime baseline 当前 sha256/releaseId。
- [x] 提交 `feat(trellis): derive task children from parent links`。

### 阶段 1 记录

- 实施：主会话直接修改。Python `tasks.build_child_index`（活跃 + `archive/YYYY-MM`）作为唯一派生来源；`task_projection` 不再读存储 `children`；create/add-subtask/remove-subtask 只写子任务（remove-subtask 对非当前父任务拒绝）；archive 对有未归档子任务的父任务在任何写入前拒绝，删除跨任务清空与 `modified_children` 提交范围；skeleton 不再含 `children`。TS viewer 只按 `parent` 建树（删除 Conflicting 诊断），Metadata 用派生子任务；footer 用 `countChildTasks`；初始化 `reusedTask` 不再要求 `children`。
- 测试调整：viewer fixture 改为 parent 链接并新增“存储 children 被忽略/countChildTasks”用例；runtime-contracts 新增 parent-only、父任务归档拒绝、双分支 merge 无冲突用例，归档提交用例改为不含子任务；init-review 恶意字段改用 `subtasks:'bad'`；initialization 字段数 24→23 并断言无 `children`。
- 首次 focused（runtime 字节已改、baseline 未更新）exit 1：init/model-context 大量失败系 releaseId 不一致级联，viewer 旧 children fixture 失败为预期契约变更；更新 baseline（`safe_commit/task_store/tasks/task/task_records` 当前 sha256 + releaseId，历史 source hash 不变）并改 fixture 后复跑。
- 最终：`node --test extensions/trellis/__tests__/*.test.mjs` 首轮 480/481（initialization 字段计数），修正后 initialization 单文件 exit 0；Python discover 42 tests OK；`pnpm typecheck` exit 0。Node 自然退出，仓库外 `PI_CODING_AGENT_DIR` 隔离，现有 SDK。
- 本仓库 `.trellis/.pi-trellis.json` 仍记录旧 releaseId（未部署，范围外）。

## 阶段 2：目录名 assignee 后缀（R2）

- [x] `cmd_create` 最终目录名与 `id/name`；规范化、去重后缀、空结果警告；`find_task_by_name` 增加 `-<name>-<developer>` 后缀匹配。
- [x] 回归 AC5；检查依赖 `MM-DD-slug` 固定格式的既有测试/fixture 并按新契约更新（不放宽无关断言）。
- [x] 更新 baseline；提交 `feat(trellis): suffix task directories with assignee`。

### 阶段 2 记录

- 实施：`_with_assignee_suffix`（`_slugify` 规范化，已带后缀不重复，空结果警告不追加），在日期前缀防重之后、父任务解析与同名检测之前应用，`id/name` 随之含后缀。`find_task_by_name`：完整名 → `-<name>` → `-<name>-<developer>`，每步多匹配即报歧义并停止。brainstorm skill 源说明前后缀均自动添加（skill baseline sha256 同步，未改部署副本）。
- 测试：新增后缀/查找用例（`--assignee` 含空格、已带后缀、标题派生 slug、中文 assignee 警告、同名拒绝、`start login-fix` 命中、`active dup` 歧义）；lifecycle 用例目录名断言改为 `-lifecycle-dev`。首轮全 Trellis 480/481（该断言，预期契约变化）及自写用例两处断言错误（歧义样例不成立、无效标题写法）修正后复跑。
- 最终：全 Trellis 482/482 exit 0，Python 42 OK，`git diff --check` exit 0；runtime baseline（task_store、task_utils）已更新。

## 阶段 3：保护分支（R3）+ 文档/spec

- [x] config 读取（开关 + 列表，本地 origin/HEAD 不联网）与诊断；create/start/archive/add_session 接入；模板注释示例与 template baseline。
- [x] 回归 AC6/AC7（未配置不变、命中、glob、非法配置、detached HEAD）。
- [x] `docs/extensions/trellis/tasks.md`（中文）：目录名、父子关系、父任务归档前置条件、`protect_default_branch` / `protected_branches`；`.trellis/spec/development/index.md` Built-in Trellis 段补充契约（英文）。
- [x] 更新 baseline；提交 `feat(trellis): skip task commits on protected branches`。

### 阶段 3 记录

- 实施：`config.get_protect_default_branch`（`coerce_config_bool`，默认 false）、`get_protected_branches`（列表校验，非法警告忽略）、`current_protected_branch`（未配置不调用 git；detached 不命中；开关开启但无本地 origin/HEAD 时打印 NOTE 不保护）；`git.local_default_branch` 只读 `symbolic-ref refs/remotes/origin/HEAD`。接入 create 警告、start 跳过记录 branch、`_auto_commit_archive` 与 `_auto_commit_workspace` 跳过提交并按成功返回；diagnostics 在 ignored 中报告非法值（不回显值）。模板 `config.yaml` 加注释示例，template baseline 同步。
- 文档：`docs/extensions/trellis/tasks.md` 补充目录名、按名查找、父任务归档前置条件、子任务关系存储、多人分支开发与分支保护配置；spec `development/index.md` Built-in Trellis 段补充三项契约。
- 测试：runtime-contracts 新增保护分支端到端用例（未配置不变、默认分支命中、archive/journal 不产生提交且文件写入、glob、非法配置、无 origin/HEAD、detached）；diagnostic-runtime 新增非法保护配置报告用例。
- 过程问题：我在 runtime 目录用未加 `-B` 的 `python3 -c` 探测 YAML 解析，生成了 `runtime/common/__pycache__`，被 fixture 复制导致全 Trellis 首轮 482/484（bytecode 与资源闭包两项）；删除该自建目录后复跑 484/484 exit 0。
- 最终：全 Trellis 484/484 exit 0、Python 42 OK、`pnpm check` exit 0（2188/2188，含 typecheck；forced-exit 全量）、`git diff --check` exit 0；Node v24、现有 SDK、仓库外 `PI_CODING_AGENT_DIR` 隔离。

## 集成验证

```sh
node --test extensions/trellis/__tests__/*.test.mjs
python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
pnpm check
git diff --check
```

然后 `trellis-check` 独立审查，修复后复跑受影响检查。

### 独立审查记录

- `trellis-check`（agent_trellis_check_0_044789c1，review base `6167b85`）：无高/中问题；R1–R3、AC1–AC9 满足，baseline 重算一致。其日志：全 Trellis 484/484 exit 0（修复前后）、Python 42 OK、`pnpm typecheck` exit 0、`git diff --check` exit 0；未跑 `pnpm check`。审查读取说明：design.md 后半段未经直接分页读取。
- 审查自修（低）：`countChildTasks` 计入 `parent` 指向自身的任务，与 Python 不一致；改为跳过自身并加断言（`reader.ts`、`task-browser-reader.test.mjs`）。
- 主会话处理审查遗留两项低风险：`rename` 的 `_plan_backrefs` 不再改写其他任务的旧 `children`（仅保留 legacy `subtasks`），新增“改名子任务不改旧父任务字节”回归；父任务归档拒绝改用不截断的 `build_child_index(..., limit=None)`，避免超过 512 子任务时漏判。runtime baseline（task_store、tasks）同步。
- 复跑：全 Trellis 484/484 exit 0、Python 42 OK、`pnpm typecheck` exit 0、`git diff --check` exit 0，无 `__pycache__`。修复提交 `fix(trellis): keep legacy children untouched on rename`。

## 验收与收尾

- 用户验收三项实现后明确回复“收尾吧”，授权归档、会话记录与 wrap-up 本地提交；不授权 push 或部署 `.trellis/scripts`。
- 本任务在单分支 main 上完成，`branch == base_branch == main`，归档使用 `--skip-branch-validation`；这是单分支开发的非 PR 场景，不改变既有归档校验规则。
- 产品代码、测试、spec、docs 与 runtime baseline 均已提交，审查前产品范围 `git status` 干净。仓库外本次拥有的临时目录已核验并清理。
- 未部署项目 `.trellis/scripts`：用户需另行执行 `/trellis-init` → Update resources。

## 风险点

- `tasks.py` 派生需扫描 archive：保持有界读取与失败容忍（单个坏 task.json 只警告）。
- 依赖固定目录名格式的测试 fixture 可能较多（阶段 2）。
- baseline releaseId 每阶段变化，需与字节同提交。
