# Branch-safe task metadata

## 目标

让 Trellis task 文档在“单 master + feature 分支 + MR 合并”的多人分支模型下，不由 Trellis 自身制造合并冲突，也不误把 task 文档或自动提交落到保护分支。本任务只处理三个低耦合改动，为后续 worktree / task viewer 的分支归属改造打基础。

## 背景与已确认事实

- 采用官方 Trellis 的前提：task 文档跟随所在分支提交，随 MR 合并（官方 FAQ：spec/tasks 像普通代码一样走 PR review）。
- 父子关系当前双向存储：`task.py create --parent` 与 `add-subtask` 同时写子任务 `parent` 和父任务 `children`（`extensions/trellis/runtime/common/task_store.py:574`、`:1632` 附近），`remove-subtask` 也会改写父任务。多个子分支各自创建子任务时，父任务 `task.json` 的同一字段必然冲突。
- 读取侧：task viewer 已能仅凭 `parent` 构建树（`lib/task-browser/reader.ts` `projectTree`）；Python `children_field`（`runtime/common/task_records.py:95`）、`children_progress`（`runtime/common/tasks.py:106`）、`task.py list`、`session_context`，以及 footer 计数（`extensions/trellis/index.ts:356`、`:412`）和启动概览（`index.ts:606`）读取存储的 `children`。
- 已归档子任务当前保留在父任务 `children` 中，进度计数把不在活跃集合中的子任务视为完成。
- 现有写入路径总是双向同时写；本仓库全部 task（含归档）中 2 条 `children` 链接均有对应的子任务 `parent`。唯一只剩 `children` 的情况来自旧版“归档父任务时清空子任务 `parent`”，此时父任务已归档，子任务在活跃列表里本就显示为顶层。
- task 目录名当前为 `MM-DD-<slug>`（`task_store.py` `cmd_create`），不同开发者同日同名会在合并时撞目录。官方文档描述的格式为 `MM-DD-slug-assignee`。
- 初始化固定任务 `00-bootstrap-guidelines` / `00-join-<user>` 不经过 `cmd_create`，不受目录名规则影响。
- 自动提交点：`task.py archive`（`_auto_commit_archive`）与 `add_session.py`，均受 `session_auto_commit` 控制；`task.py start` 在 `branch` 为空时记录当前分支（`runtime/task.py:122`）。
- `.trellis/config.yaml` 是团队共享、Git 跟踪的项目配置，由 `runtime/common/config.py` 读取。
- runtime 是本仓库自有 fork：改 `extensions/trellis/runtime/` 源码，同阶段更新 `resources/runtime-baseline.json` 的当前 sha256 与 releaseId，不改历史 source hash，不手改项目部署副本 `.trellis/scripts`。

## 需求

### R1 children 改为派生

1. `parent` 是父子关系的唯一来源。新写入路径（`create --parent`、`add-subtask`）只写子任务的 `parent`，不再修改父任务 `task.json`。
2. `remove-subtask` 只清除子任务 `parent`，不再改写父任务。
3. 父任务的子任务集合 = 活跃与已归档任务中 `parent` 指向它的任务。存储的 `children` 字段读取时一律忽略。所有读取方（`task.py list`、`get_context`/`session_context` JSON 与文本、`task.py current --json`、footer 计数、启动概览、task viewer 树与 Metadata）使用派生结果。
4. 进度计数保持现语义：已归档子任务计为完成，子任务归档后父任务进度不倒退。
5. 新建任务的 `task.json` 不再包含 `children` 字段；历史 task 中的 `children` 不迁移、不删除，只是不再读取。
6. 父任务归档前要求所有派生子任务已归档：存在未归档子任务时 `task.py archive` 拒绝并列出这些子任务（解决方式：先归档子任务，或 `remove-subtask` 解除关系），父任务保持不变。移除现有“归档父任务时清除活跃子任务 `parent`”的跨任务写入。

### R2 目录名加 assignee 后缀

1. `task.py create` 生成目录名 `MM-DD-<slug>-<assignee-slug>`；assignee 取 `--assignee`，否则当前开发者。`id`/`name` 与目录名一致的现有约定保持。
2. assignee 规范化为小写 ASCII 字母数字加 `-`；若 slug 已以 `-<assignee-slug>` 结尾则不重复追加；规范化结果为空时不追加并给出警告。
3. 显式 `--slug` 也追加后缀。已存在的任务目录不改名。
4. 已存在/已归档同名检测基于最终目录名。
5. 按名称查找任务（`find_task_by_name`）在现有“完整目录名 → `-<name>` 后缀”之后，追加尝试 `-<name>-<当前开发者 slug>` 后缀，使 `task.py start login-fix` 仍能找到自己的 `MM-DD-login-fix-<me>`；多个匹配仍报歧义。

### R3 保护分支检查

1. `.trellis/config.yaml` 新增两个可选项：
   - `protect_default_branch`：布尔开关，**默认 `false`**。为 `true` 时保护仓库主分支；主分支只从本地 `refs/remotes/origin/HEAD` 识别，不访问网络；识别不到时不保护并在命中检查点给出一次提示。布尔值接受与 `session_auto_commit` 相同的写法。
   - `protected_branches`：额外保护的分支，字符串列表，支持 glob（`fnmatch`）。
   - 两项都未配置或关闭时行为与现在完全一致。值非法时忽略并警告，`diagnostics` 报告该项被忽略。
2. 当前分支命中保护分支时：
   - `task.py create`：照常创建，stderr 警告并建议先建 feature 分支或使用 `worktree create`。
   - `task.py start`：不把该保护分支记录为 `task.branch`，给出警告；其他 start 行为不变。
   - `task.py archive` 与 `add_session.py` 自动提交：文件照常写盘，跳过 git stage/commit，输出说明；视为成功（与 `session_auto_commit: false` 一致），不是失败。
3. detached HEAD / 非 Git 仓库不视为命中。
4. 模板 `resources/templates/config.yaml` 增加注释示例；本仓库 `.trellis/config.yaml` 不启用。

## 验收标准

- [ ] AC1：父任务 `task.json` 在 `create --parent`、`add-subtask` 后字节不变；子任务记录 `parent`。
- [ ] AC2：只有 `parent` 关系的父任务在 `task.py list`、`get_context --json`、`task.py current --json`、footer、启动概览、task viewer 中显示正确的子任务与进度；子任务归档后进度计为完成。
- [ ] AC2b：父任务存在未归档子任务时 archive 拒绝、列出子任务、父任务与子任务文件均不变；子任务全部归档后父任务可归档。
- [ ] AC3：仅存储 `children`、子任务无 `parent` 的数据不再产生父子关系；存储 `children` 与 `parent` 不一致时以 `parent` 为准、不再报“冲突 parent/children”诊断；`remove-subtask` 不改父任务；新建 task.json 无 `children` 字段。
- [ ] AC4：两个分支各自为同一父任务创建子任务后 `git merge` 无冲突（回归测试用真实 git 仓库验证）。
- [ ] AC5：`create` 生成 `MM-DD-<slug>-<assignee>`；`--assignee`、已带后缀 slug、非 ASCII assignee、显式 `--slug` 与同名冲突均有测试；`task.py start <slug>` 能找到当前开发者的带后缀任务。
- [ ] AC6：未配置保护分支项时 create/start/archive/add_session 输出与提交行为不变（既有测试通过）。
- [ ] AC7：配置命中时（`protect_default_branch: true` + 本地 origin/HEAD，或 `protected_branches` 匹配）create 警告、start 不记录保护分支、archive/add_session 不产生提交且文件已写入、退出码为成功；无 origin/HEAD 时不保护且不触发网络访问；glob 与非法配置有测试。
- [ ] AC8：runtime baseline 测试通过（当前 sha256/releaseId 更新，历史 source hash 不变）；`pnpm check` 与 Python 测试通过。
- [ ] AC9：`docs/extensions/trellis/tasks.md` 说明目录名格式、父子关系存储方式与 `protect_default_branch` / `protected_branches` 配置；相关 spec 更新契约。

## 兼容性

| 场景 | 处理 |
| --- | --- |
| 旧数据：父任务已存 `children` | 字段保留但不再读取；本仓库现有链接都有对应 `parent`，结果不变 |
| 旧版 runtime 读新数据 | 新建父任务在旧版 `list` 中看不到子任务和进度（仅显示退化，数据不损坏）。不考虑与官方 Trellis 混用 |
| 旧版 Pi 扩展（footer/viewer）读新数据 | viewer 已按 `parent` 建树；footer 子任务计数可能显示 0，仅外观 |
| runtime release 门禁 | runtime 字节变化会改变 releaseId；升级预设后，已部署旧 runtime 的项目（含本仓库）需显式运行 Update resources，与以往 runtime 变更一致。文档提示团队成员预设版本与仓库部署 runtime 需一致 |
| 父任务归档新增前置条件 | 行为变更：原来可直接归档并解除子任务，现在拒绝；错误信息给出两种解决方式 |
| 目录名格式变化 | 仅影响新建任务；`create` stdout 仍输出路径，`TASK_DIR=$(task.py create ...)` 不受影响；初始化固定任务不变；按名查找新增开发者后缀规则；brainstorm skill 中“自动加 `MM-DD-` 前缀”的说法仍成立 |
| 新配置项与旧 runtime | 旧 runtime 忽略未知键（配置解析无未知键校验）；默认关闭，升级后行为不变 |
| 回滚到旧代码 | 新建父任务的子任务计数在旧代码中不显示；旧代码归档这类父任务时不会拦截，子任务 `parent` 留作已归档引用（viewer 已支持） |
| 性能 | 派生需扫描 archive（本仓库约 90 个 task.json）；一次调用内只建一次索引，有界读取，单个坏文件只警告 |

## 范围外

- managed worktree 分支归属改造、task viewer 跨 worktree 聚合、合并前检查（merge-check）、远端分支浏览：后续独立任务。
- 历史 task 数据迁移或改名；`workspace/*/index.md` 取消跟踪；部署到本项目 `.trellis/scripts`（需另行通过 Update resources）。
- 主会话/agent 手动 `git commit` 的保护分支拦截（只覆盖 Trellis 脚本自动提交）。
- `task.py archive` 对 `branch == base_branch` 的既有拒绝规则。

