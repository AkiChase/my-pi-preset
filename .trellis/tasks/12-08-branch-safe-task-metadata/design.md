# 设计

## 归属与边界

- Python runtime（`extensions/trellis/runtime/`）是父子关系、目录名、保护分支的唯一实现方；TS 侧（footer、启动概览、task viewer）只消费派生结果，不另写一套关系存储规则。
- 每个 runtime 字节变化同阶段更新 `extensions/trellis/resources/runtime-baseline.json` 当前 `sha256` 与 `releaseId`（推导见 `__tests__/runtime-contracts.test.mjs`），`upstream`/`sourceSha256` 不变。

## R1 children 派生

### 数据契约

- 写：`parent` 是唯一关系字段。`task_skeleton` 不再输出 `children`；初始化 `reusedTask` 校验（`lib/initialization/engine.ts:428`）不再要求 `children` 为数组（字段缺失或旧数组均接受）。
- 读：`derived_children(task, index) = {t.dir_name | t in active ∪ archive, t.parent == task.dir_name}`，按名称稳定排序，上限沿用 `MAX_CHILDREN`。存储的 `children` 不参与；`children_field` 删除或改为只服务派生。
- 已归档任务的 `parent` 从 archive 下 `task.json` 读取（有界、复用 `read_task_record` 的安全读取与 projection）。

### 实现要点

- `common/tasks.py`：新增一次性构建的 parent 索引（活跃 + archive 月目录），`iter_active_tasks`/`load_task` 的 `TaskInfo.children` 使用派生值；`children_progress` 语义不变（不在活跃状态表中的视为完成）。
- `task_store.py`：`cmd_create --parent` 与 `cmd_add_subtask` 去掉父任务写入，保留父任务存在与可读校验（父任务不可读仍拒绝）；`add-subtask` 对“子任务已有 parent”拒绝规则不变。`cmd_remove_subtask` 只写子任务（仍校验父任务存在且子任务 `parent` 确实指向它）。`_ensure_children_list` 删除。
- archive：在任何写入前计算派生子集合；存在活跃（未归档）子任务则拒绝并列出，不改 status、不移动。删除清除子任务 `parent` 的循环，`modified_children` 恒为空（保留参数以减少改动或一并清理）。子任务归档不依赖父任务 `children`。
- `session_context.py` 与 `task.py current --json`/`list --json`：输出 `children` 为派生列表（字段名不变，TS 消费者无需改格式）。
- TS footer `readActiveTaskFromDisk`（`index.ts:356`）：直接读 `task.json` 的路径改为调用小的有界 helper 扫描 `.trellis/tasks` 活跃与 archive 中 `parent` 等于当前任务的数量；复用 viewer reader 的路径包含/安全读取。读取失败回退 0，不影响 footer 其余字段。
- task viewer：`projectTree` 只按 `parent` 建树，删除 `children` 声明与“冲突 parent/children / child ownership”诊断；Metadata 的 `Children:` 改用树派生出的子任务列表。

### 兼容

- 历史 `children` 字段保留在文件中但不读取。只有 `children`、没有对应 `parent` 的关系不再显示（仅来自旧版归档父任务时的清空，父任务已归档）。

## R2 目录名后缀

- `assignee_slug(value)`：小写、非 `[a-z0-9]` 折叠为 `-`、去首尾 `-`（与 `_slugify` 一致，ASCII）。空结果 → 不追加 + stderr 警告。
- `dir_name = f"{date}-{slug}"`，若 `assignee_slug` 非空且 `slug` 不以 `-{assignee_slug}` 结尾（也不等于它）则追加 `-{assignee_slug}`。`task_skeleton` 的 `id/name` 使用含后缀的最终名（当前 `id/name = slug`，即不含日期；保持“不含日期、含后缀”的同构）。
- 日期前缀防重逻辑、已存在/已归档检测在最终名上进行。
- `find_task_by_name`：exact → `-<name>` 后缀 → `-<name>-<developer slug>` 后缀（developer 来自 `.trellis/.developer`，缺失时跳过此步）；每一步多匹配即报歧义并停止。

## R3 保护分支

- `config.py`：`get_protect_default_branch(...) -> bool`（复用 `coerce_config_bool`，默认 False）；`get_protected_branches(repo_root, snapshot) -> list[str]`；非列表或元素非字符串 → `[]` + `[WARN]`。`is_protected_branch(branch, patterns)` 用 `fnmatch.fnmatchcase`；空分支返回 False。
- `common/git.py`：新增只读本地 `symbolic-ref refs/remotes/origin/HEAD` 的主分支解析（不调用 `resolve_default_branch` 的 `git remote show origin` 网络回退）；`current_branch_protection(repo_root) -> str | None`（命中时返回分支名）。开关打开但本地无 origin/HEAD 时返回 None 并打印一次提示。
- 接入点：
  - `cmd_create`：创建后 stderr 警告（不改变退出码与 stdout 路径输出，脚本链式调用不受影响）。
  - `task.py start` 分支记录：命中时跳过写 `branch` 并警告，不触发 base_branch 冲突警告。
  - `_auto_commit_archive` 与 `add_session.py` 提交函数：在 `session_auto_commit` 检查之后、`git add` 之前判断，命中则打印 `[OK] protected branch '<b>' — skipping git stage/commit; files are written.` 并返回成功。
- `diagnostics.py`：与 `session_auto_commit` 同样报告被忽略的非法 `protect_default_branch` / `protected_branches`。
- 模板 `resources/templates/config.yaml` 加注释示例；模板 hash 同步 `template-baseline.json` 当前值。

## 失败与回滚

- 每阶段独立提交，可单独 revert；不产生数据迁移，回滚后旧代码仍能读新数据（新任务无 `children`，旧代码按缺失处理为空，旧代码会看不到其子任务的计数——仅显示退化，无数据损坏）。

## 排除

- 不改 worktree binding、dispatch、materials；不部署到本项目 `.trellis/scripts`。
