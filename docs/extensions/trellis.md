# Trellis：项目任务与工作流

Trellis 给 Pi 加上一套按任务推进的开发流程。项目规范、每个任务的需求和计划、实施进度都保存在项目的 `.trellis/` 目录里，跟着仓库走，而不是只留在聊天记录里。

使用 Trellis 后，Pi 修改代码前会先建任务、写方案，经你批准再动手；每完成一个阶段先检查再提交；做完由你验收后归档。只读的问题，比如解释代码、查找问题，仍然直接回答，不走这套流程。

默认任务行显示在 Recap 下方、编辑器上方。`status` 模式仍使用底部状态栏。

## 快速开始

1. 在项目根目录启动 Pi，输入 `/trellis-init` 初始化项目，见[初始化](trellis/initialization.md)。
2. 按提示 `/reload` 或开新会话，加载 Trellis 的技能和角色。
3. 直接告诉 Pi 你要做什么。任务怎样从规划走到收尾，见[任务生命周期](trellis/tasks.md)。

## 常用入口

| 入口 | 用途 |
| --- | --- |
| `/trellis-init` | 初始化项目、设置身份、更新资源、检查问题 |
| `/trellis-task-viewer` | 打开只读任务浏览器，查看任务文档、元数据和归档 |
| `/skill:trellis-start` | 开始或恢复会话，让 Pi 了解项目规范和当前任务进度 |
| `/skill:trellis-finish-work` | 验收后归档任务、清除会话任务绑定并清理本次临时输出 |
| `/cd <目录>` | 原地切换当前会话的工作目录，不新建会话 |

日常不需要背命令，用自然语言说清楚意图即可，例如“先只看不改”“按这个计划实施”“这次不要提交”“验收通过，收尾”。

## 项目里保存了什么

| 位置 | 内容 |
| --- | --- |
| `.trellis/workflow.md` | 工作流程规则：什么时候规划、检查、提交，哪些操作要你批准 |
| `.trellis/spec/` | 项目的长期开发规范，Pi 写代码前会读 |
| `.trellis/tasks/` | 每个任务一个目录，包含需求、方案和进度 |
| `.trellis/scripts/` | Trellis 使用的脚本，包括 `worktree.py` |
| `.pi/agents/` | 实现、检查、研究三个角色 |

规范和任务是两回事：规范是长期遵守的规则，比如“配置写入要保留用户的自定义项”；任务是这一次要做的事，比如“给面板加一个筛选”。

## 角色

Trellis 提供三个专门的角色，主会话可以把工作交给它们：

| 角色 | 负责 |
| --- | --- |
| `trellis-implement` | 按批准的方案写代码，完成后自检 |
| `trellis-check` | 审查改动，修复范围内的明显问题，并跑相关检查 |
| `trellis-research` | 只读调研代码、接口和方案，不改产品代码 |

是否派发由 Pi 根据任务判断。范围清楚的小改动，主会话通常直接做；改动较大或需要独立审查时，再交给角色。你也可以直接要求，例如“实现完找一个独立的检查”。

角色做完把结果交回主会话，由主会话核对后提交。角色不会自己提交、归档，也不会再派发别的角色。

默认情况下，角色在当前项目目录里工作。`trellis_dispatch` 只在当前检出目录内派发，多个角色可以并行处理同一任务，主会话负责协调重叠文件。

## 工作树与会话目录切换

每个 Git 检出目录都是一个独立的 Trellis 项目。主工作区和关联 worktree 各自保存任务、workflow、spec、角色配置与 `.trellis/.runtime/`，不会从主工作区复制或集中绑定材料。任务在哪个检出目录创建，就属于那个目录所在的分支，并随分支一起提交和合并。

需要把改动隔离开时，可以让 Pi 创建功能分支和 worktree，再用 `/cd` 原地进入。常用命令：

```sh
python3 .trellis/scripts/worktree.py create --branch feat/login --task "Login redesign" --slug login
python3 .trellis/scripts/worktree.py create --branch feat/login --task "Login redesign" --slug login --confirm
python3 .trellis/scripts/worktree.py init --path .worktree/feat-login --confirm
python3 .trellis/scripts/worktree.py list
python3 .trellis/scripts/worktree.py remove --path .worktree/feat-login --confirm
```

`create` 默认以远端主干为基点，创建不跟踪主干的功能分支；默认目录是 `.worktree/<分支名>`，分支名中的 `/` 会替换为 `-`。不带 `--confirm` 时先预览。`init` 用于手动建立或需要补做初始化的工作树。`remove` 只删除干净且已合入远端主干的工作树，拒绝删除当前所在目录，也不会强制清除改动。

`/cd <目录>` 会保留当前会话文件、`sessionId` 和 `Trellis context id`，文件工具、bash 与 Trellis 命令随后都在新目录执行。切换前必须空闲；仍有子 Agent、workflow、后台命令或 monitor 运行时会被拒绝。Prompt Cache 可复用的首条系统提示前缀会保留，但模型、工具、权限或上下文压缩仍可能改变后续请求。

Pi 也可以调用工作树进入工具完成“创建或选择工作树 → 原地切换 → 继续当前任务”。工具不会代替你批准实施、提交、安装依赖或归档。

### 配置

在项目 `.trellis/config.yaml` 中配置工作树目录和创建后的初始化命令：

```yaml
worktree:
  dir: .worktree
  post_create:
    - pnpm install
    - cp "$MAIN_WORKTREE_PATH/.env" "$WORKTREE_PATH/.env"

archive_auto_commit: true
```

`post_create` 按顺序执行，每条命令都能使用 `WORKTREE_PATH`、`MAIN_WORKTREE_PATH`、`BRANCH` 和 `BASE_REF`。初始化失败时会保留工作树和分支，修复后可运行 `worktree.py init`。Trellis 不会自动复制 `.trellis/.runtime/`，也不会硬编码依赖安装命令。

`archive_auto_commit` 控制归档时是否自动提交，默认关闭。开启 `protect_default_branch` 或配置 `protected_branches` 后，受保护分支只写归档文件、不自动提交。

若 `/trellis-init` 的 Check 报告旧版工作树运行时记录，可先运行 `python3 .trellis/scripts/worktree.py cleanup-legacy` 查看预览，确认后加 `--confirm`。该命令只清理当前检出目录 `.trellis/.runtime/` 下的失效记录，不删除 Git 工作树或分支。

## 会话上下文

首轮会保留项目概览：当前检出目录的任务列表、上下文标识和常用入口。交互模式还保留原有的工作流节选；无界面模式默认使用紧凑内容。主会话的 Git 状态和开发者身份按需读取，不放进启动概览。

概览和工作流是一次性的普通会话上下文，不会因为提交或任务列表变化而自动重写。恢复会话、重新加载、沿已有分支继续或压缩历史后，也不会重复发送。需要最新项目概况时，可以让 Pi 重新查看。

当前绑定的任务、状态、材料路径和阶段提示仍会在变化时追加；读取失败会报告诊断，不会冒充“没有任务”。这些消息不替代实施批准，也不授予角色执行权限。

## 任务显示

初始化后，编辑器上方会显示一行任务状态：

```text
▸ trellis(3) · 10-15-task-panel-filter · in_progress
```

括号里是项目中未完成的任务数，后面是当前会话正在处理的任务和它的状态。显示 `(?)` 表示读取失败，不代表没有任务。

启动 Pi 前可以用环境变量 `TRELLIS_PI_STATUS` 调整显示位置：默认 `widget` 显示在编辑器上方；`status` 放进底部状态栏；`off` 不显示，但不影响其他功能。


## 任务浏览器

输入 `/trellis-task-viewer` 会以全屏只读界面打开任务浏览器。默认列表只显示活跃任务；打开任务后按 **PRD、Design、Implement、Metadata** 的顺序阅读，前三个页面顶部会持续显示任务标题、状态、当前任务标记以及已有的优先级和负责人。

活跃列表底部的 **Browse archive** 是归档入口。按 Enter 后先选择归档月份，再打开该月任务；归档任务与活跃树不会混在一起。归档内容和元数据都可以阅读，但浏览器不能修改、恢复或重新激活任务。在归档月份或月内任务列表按 Esc 返回上一层，回到活跃列表后再按 Esc 关闭浏览器；左右方向键切换详情页面，`r` 刷新当前列表。
