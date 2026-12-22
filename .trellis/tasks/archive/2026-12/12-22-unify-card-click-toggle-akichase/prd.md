# 统一卡片点击展开折叠区域

## 目标

Beautify 工具卡与通知卡中，有背景色的整块区域（标题、正文、上下留白、左右边距）点击任意位置都能切换展开／折叠，展开后点击正文也会收起。

## 范围

- bash / read / grep / find、process_manage / agent_manage / monitor、subagent / workflow 与通用工具卡：整块可点。
- 进程、Monitor、子 Agent、Trellis 诊断通知卡及子 Agent 消息卡：新增点击切换；`app.tools.expand` 仍控制全部卡片。
- 折叠提示统一显示实际按键（例如 `ctrl+o to expand`）。

## 不改

- 卡片之间的空行、卡片下方图片不可点。
- 宿主控制的行为：没有输出的运行中工具、`!` 命令、write / edit / skill / compaction。

## 设计

- 只响应左键 `click`。宿主仅在抬起、未拖动且与按下位置同格时派发 `click`；卡片不得消费 `press` / `drag` / `release`，以保留拖选复制与链接点击。
- 原本使用宿主 default shell 的 renderer 由通用适配器包成 self shell，自持 Box；内部 renderer 不变。宿主 MouseRegion 负责切换。
- 通知卡在组件内保存单卡展开状态；宿主重建组件时（全局切换、主题变化）回到全局状态。

## 验收

- [x] 上述卡片在边距、留白、标题、正文点击均可双向切换；空行不可点。
- [x] `press` / `drag` / `release` 及非左键不被卡片消费，也不切换。
- [x] 背景色、内边距、图片归属与改动前一致。
- [x] 类型检查与完整测试通过；更新用户文档和测试规范。

## 授权

用户已同意上述范围并批准实施，主会话直接实现；单阶段，验证后本地提交，不推送。

## 验证记录

- 隔离 `PI_CODING_AGENT_DIR`、指定现有 `PI_SDK_DIR`（Pi 1.10.0）执行 `pnpm check`：退出码 0，1949 项全部通过；`host-loading-smoke.mjs` 通过。
- 首次 `pnpm check` 因隔离目录后未设置 `PI_SDK_DIR` 而找不到 SDK，补上后正常。
- 首次全量测试有 1 项失败：`diagnostic-report.test.mjs` 依赖正文在创建时生成；正文改为渲染时生成后，测试改为实际渲染并验证点击切换。
- 新增 `card-click.test.ts` 逐行验证卡片左右边缘与正文点击。
- 在独立 `tmux`（120×55，fullscreen，dark 主题，离线隔离目录，`pi` 1.10.0 显式加载本仓库 `extensions/beautify.ts` 与 `extensions/task-composition.ts`）中通过注入 SGR 鼠标序列验证 14/14 通过：bash、通用工具卡与 process 通知卡的上下留白/左边缘/正文均可展开收起，空行不触发，拖动选择不收起，`Ctrl+O` 全局切换正常，`Ctrl+C` 正常退出并已清理 tmux server 与临时目录。注意：SGR 鼠标序列属于模拟输入，不是物理鼠标端到端验证。
- 独立 tmux server 实测真实 `pi 1.10.0`（fullscreen、`dark` 主题、`100x48`、隔离 HOME/`PI_CODING_AGENT_DIR`/cwd、`--offline -ne -ns -np -nc --no-mcp`、显式 `-e extensions/beautify.ts -e extensions/task-composition.ts`，加载预构造 v3 session，通过 SGR 鼠标序列模拟点击与拖选）：14/14 PASS。覆盖 bash 卡（上留白展开、空行不触发、展开正文拖选不收起、左边距收起）、通用工具卡（左边距展开、拖选不收起、右边距收起）、进程通知卡（上留白展开、拖选不收起、正文收起、单卡点击后 `Ctrl+O` 全局同步）及正常 `/quit` 退出与清理。注：SGR 字节注入属于模拟鼠标输入，不等同物理鼠标实测。
