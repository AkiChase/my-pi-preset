# 检出目录本地工作树执行

每个 Git 检出目录（主工作区或关联 worktree）都是一个独立、完整的 Trellis 项目。任务、workflow、spec、角色 JSONL 和运行时记录都属于当前检出目录；不存在中心材料目录、跨目录 binding 或把主工作区材料派发到另一个执行目录的模式。

命令从**当前项目根目录**执行固定入口 `python3 .trellis/scripts/worktree.py`。精确选项以各子命令 `--help` 为准。创建和删除默认只预览；确认后使用 `--confirm`，且必须处于已有用户授权内。

## 检出目录自持材料

- `task.py`、`get_context.py`、启动概览和 `trellis_dispatch` 都以当前 `git rev-parse --show-toplevel` 为项目根。
- 任务、`.trellis/workflow.md`、`.trellis/spec/`、角色 manifest 和产品代码都在当前检出目录读取或修改。
- 派发保留固定四行 header：`Active task`、`Trellis context id`、`Trellis agent`、`Trellis authority`。authority JSON 仍含 `sourceRoot`、`executionRoot`、`requirementsFingerprint`，但三个路径事实统一指向当前检出目录；它们用于校验身份，不表示双根材料模型。
- 子角色先完整读取当前目录的 PRD、可选 design/implement、workflow，再读取本角色 JSONL 及全部选中引用。research 不要求 implement/check manifest。相对路径从当前项目根解析，单次 read 截断必须分页补齐；路径和 hash 不是正文或完整读取证明。
- `.trellis/.runtime/` 按检出目录本地保存，不跨工作树共享，也不会复制到新工作树。

## 工作树生命周期

```bash
python3 .trellis/scripts/worktree.py create --branch feat/example
python3 .trellis/scripts/worktree.py create --branch feat/example --confirm
python3 .trellis/scripts/worktree.py create --branch feat/login --task "Login redesign" --slug login --confirm
python3 .trellis/scripts/worktree.py init --path .worktree/feat-example --confirm
python3 .trellis/scripts/worktree.py list
python3 .trellis/scripts/worktree.py list --json
python3 .trellis/scripts/worktree.py remove --path .worktree/feat-example
python3 .trellis/scripts/worktree.py remove --branch feat/example --delete-branch --confirm
python3 .trellis/scripts/worktree.py cleanup-legacy
python3 .trellis/scripts/worktree.py cleanup-legacy --confirm
```

- `create` 不要求已有任务，默认以 `origin/<主干>` 为基点，创建 `--no-track` 功能分支。默认目录由 `worktree.dir` 决定；分支名中的 `/` 在默认目录名里替换为 `-`。可选 `--task` 在新工作树内创建任务，任务的 `base_branch` 取远端主干。
- `worktree.post_create` 是按序执行的 shell 命令列表。每条命令都会收到 `WORKTREE_PATH`、`MAIN_WORKTREE_PATH`、`BRANCH`、`BASE_REF`。依赖安装、复制环境文件等初始化动作都在这里声明；CLI 不硬编码依赖命令。
- `init` 用于手动 `git worktree add` 建出或创建失败的工作树，补做 upstream 修正并执行 `post_create`。`post_create` 失败时保留目录和分支，修复后重跑 `init`。
- `list` 展示所有工作树的路径、分支、干净状态、相对远端主干领先/落后提交数、是否已合并，以及目录内活跃任务。
- `remove` 要求工作树干净、HEAD 已合入 `--integrated-into`（默认远端主干），且不是当前所在目录或主工作区。`--delete-branch` 使用安全删除，拒绝删除未合并分支；不提供 force。
- `cleanup-legacy` 只预览并清理 `.trellis/.runtime/` 下已失效的旧版 binding、execution、marker 记录；确认后也不会删除 Git 工作树或分支。启动概览和 `/trellis-init` Check 发现这些记录时会给出诊断。

## 原地切换会话目录

用户可在空闲会话中使用 `/cd <dir>` 原地切换到主工作区或任意关联工作树。切换会保留当前会话文件、`sessionId` 和 `TRELLIS_CONTEXT_ID`，并保留可复用的 Prompt Cache 前缀；切换后的文件工具、bash 和 Trellis CLI 都以新目录为项目根。

切换前会检查当前会话是否空闲，以及是否仍有子 agent、workflow、后台 bash 或 monitor 在运行。存在活跃任务、目标目录无效、会话头与磁盘不一致或切换取消时会拒绝或回滚，不能靠 `/cd` 绕过运行中任务。

agent 需要创建工作树并继续当前会话时，使用 `trellis_worktree_enter`。它校验活跃任务和目标目录，必要时调用 `worktree.py create`，登记待切目标并结束当前轮；`agent_settled` 通过 `session-cd` 的 `requestSessionCd` 执行原地切换，再以非阻塞消息继续工作。该工具不授予额外实施、提交、安装或生命周期权限。

## 单目录并发派发

主会话只向当前检出目录派发角色：

- `trellis_dispatch` 使用当前目录作为 `cwd` 和 `isolation: off`，不创建临时 worktree，不把材料复制到另一目录。
- 同一任务可同时派发任意角色；派发结果会列出同目录其他运行中执行的角色与 agent ID，主会话据此协调重叠文件范围。
- 每条派发在 `.trellis/.runtime/pi-trellis/source-executions/` 下有本地占用记录，执行结束即删除。`stop` 请求停止该任务全部运行中执行，终态证据才释放记录；单独停止 agent 使用 `agent_manage stop`。
- 会话关闭或 reload 时释放自身记录；owner 已退出的过期记录会被清理。运行中记录阻止 `worktree.py remove`，避免删除仍在执行的目录。
- 子角色默认只读当前任务材料；产品代码和测试只可在获批范围内修改。research 仅在明确路径授权下写当前任务的 `research/*.md`，implement/check 仅在明确授权下写 `evidence/`；返回结果不等于任意目录写授权。
- 角色不得递归派发、运行 start/hooks、提交、安装或归档。主会话负责材料维护、阶段推进和生命周期。

工作树和角色规则不是 OS 沙箱。工具不会自动批准实施、推进阶段、提交、合并、推送或归档。
