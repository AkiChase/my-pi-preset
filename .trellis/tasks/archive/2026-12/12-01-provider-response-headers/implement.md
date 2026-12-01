# 实现计划

执行者：主会话直接实现，主会话自检（规模小、上下文已就绪），因此不使用派发清单，以 `--allow-empty-context` 启动。

## 阶段 1：捕获与持久化（提交点 1）

- `config.ts`、`capture.ts`、`records.ts`（类型/校验/收集）、`index.ts` 事件部分、入口文件。
- 测试 `extensions/response-trace/__tests__/`：大小写匹配、无命中、配置缺失/非法/自定义、条目格式、多响应、激活关闭后不写入；用真实 SDK `AgentSession` + 离线脚本 provider 验证 `turn_end` 下条目位置与 `targetEntryId`，并验证错误响应场景。
- 校验：`pnpm typecheck`；`node --test extensions/response-trace/__tests__/*.test.ts scripts/pi-manifest.test.mjs`（隔离 agent 目录，自然退出）。

## 阶段 2：`/trace` 多选与复制（提交点 2）

- `records.ts` 预览与 JSONL 序列化、`picker.ts`、`/trace` 命令。
- 测试：预览（文本/工具调用/缺失）、JSONL 行格式与顺序、组件按键（移动/Space/a/Enter/Esc）、窄宽度渲染、空列表、非 TUI、复制失败、注入 copy。
- 校验：同上命令。

## 阶段 3：文档（提交点 3）

- `docs/extensions/response-trace.md`、`docs/index.md`、README 插件列表。
- 校验：链接与锚点、`git diff --check`。

## 最终

- `pnpm check`（隔离 agent 目录）。
- 记录命令、退出码与未运行项于本文件。
- 不推送、不归档，除非另行授权。

## 执行记录

## 选择键简化

- 移除 `n`；`a` 在未全选时全选，已全选时全部取消。提示行与文档同步为 `a all/none`。
- `pnpm typecheck`：PASS；聚焦测试 23/23；完整 `pnpm check`：PASS，2020/2020，退出码 0（原始输出 `/tmp/response-trace-toggle-full-check.log`）。

## 单行布局修正

- 按验收反馈将记录恢复为单行：`[x] 时间 状态 响应头 | 回复/工具预览`，不再显示第二行。
- 响应头预算不超过可用宽度的一半，并在窄宽度下进一步压缩，为工具参数保留空间；工具项仍按完整项显示。
- `pnpm typecheck`：PASS；聚焦测试 23/23；隔离 agent 目录与显式已安装 `PI_SDK_DIR` 后 `pnpm check`：PASS，2020/2020，退出码 0（原始输出 `/tmp/response-trace-single-full-check.log`）。
- 已在 100/80/55 列下渲染检查单行布局。

## 验收反馈修正

- 选中标记由 `○/●` 改为 `[ ]/[x]`，光标行使用 `selectedBg` 背景高亮，与 Memory/Task UI 的选择方式一致。
- 每条记录改为两行：首行显示勾选框、时间、状态和响应头，次行显示回复或工具参数。工具预览格式为 `工具名 + JSON 参数`，每项最多 48 个字符，按宽度显示尽可能多的完整项。
- 新增 `Shift + ↑/↓` 连续范围选择、`a` 全选、`n` 清空；提示行显示全部批量操作。
- 外部文本先通过 SDK `stripTerminalSequences` 清理，再折叠控制字符和空白。
- `pnpm typecheck`：PASS；隔离 agent 目录与显式已安装 `PI_SDK_DIR` 后 `pnpm check`：PASS，2020/2020，退出码 0（原始输出 `/tmp/response-trace-ux-full-check.log`）；聚焦测试 23/23。
- 仍待用户真实 provider 与物理终端验收。

## 最终审查

- PRD AC1–AC8 均有对应实现与自动化证据；物理终端外观和真实 provider 在线行为未验收，限制已记录。
- 规范评估：无需新增或修改 spec；公开 SDK 使用方式与现有扩展一致，未产生新的跨插件契约。
- 最终分支 `feat/response-trace`，基线 `main`；归档前工作树干净，未推送。
- `implement.jsonl` 与 `check.jsonl` 保持为空：主会话直接实现并自检，未派发角色；启动时显式使用 `--allow-empty-context`，不将空清单验证描述为完整上下文验证。
- 用户已确认界面与交互验收通过并授权收尾；任务归档。最终自动化结果为类型检查通过、完整测试 2020/2020。
- 保留限制：未执行真实 provider 在线查询；WebSocket、连接失败和流内错误可能不产生响应头记录。

### 阶段 3

- 状态：完成，已自检。
- 新增 `docs/extensions/response-trace.md`，更新 `docs/index.md` 与 README 插件列表。
- 文档相对链接检查：PASS；`git diff --check`：PASS。
- `PI_SDK_DIR=/Users/jyxc-dz-0101322/.pi/agent/install/releases/1.7.0/node_modules`、隔离 `PI_CODING_AGENT_DIR` 后 `pnpm check`：PASS，退出码 0；TypeScript 通过，完整测试 2017/2017（`/tmp/response-trace-run.Yz2fuq/pnpm-check-rerun.log`）。
- 首次完整检查失败：隔离 agent 目录内无 SDK，`link-sdk` 无法发现安装；显式传入已安装 `PI_SDK_DIR` 后通过，未下载依赖。
- 未执行物理终端/TUI 外观验收、真实 provider 在线查询或个人安装/同步。

### 阶段 2

- 状态：完成，已自检。
- `pnpm typecheck`：PASS，退出码 0（`/tmp/response-trace-run.Yz2fuq/typecheck-stage2-rerun.log`）。
- 隔离 `PI_CODING_AGENT_DIR` 后 `node --test extensions/response-trace/__tests__/*.test.ts scripts/pi-manifest.test.mjs`：PASS，31/31，退出码 0，自然退出（`/tmp/response-trace-run.Yz2fuq/tests-stage2-final.log`）。
- 覆盖列表收集顺序、文本/工具预览、缺失目标、JSONL 字段与顺序、多选/全选/取消/单条复制、滚动与窄宽度、非 TUI、空列表、复制失败。
- 首次检查失败：扩展编辑误删 `ENTRY_TYPE`，`Theme`/`ReadonlySessionManager` 导入不符合公开导出；修复后通过。控制字符测试最初把 SDK `truncateToWidth` 的正常重置码误判为污染，改为断言外部颜色码不存在。未做物理终端/TUI 外观验收。

### 阶段 1

- 状态：完成，已自检。
- `pnpm typecheck`：PASS，退出码 0（最终重跑日志 `/tmp/response-trace-run.Yz2fuq/typecheck-stage1-final.log`）。
- 隔离 `PI_CODING_AGENT_DIR` 后 `node --test extensions/response-trace/__tests__/*.test.ts scripts/pi-manifest.test.mjs`：PASS，22/22，退出码 0，自然退出（日志 `/tmp/response-trace-run.Yz2fuq/tests-stage1-final.log`）。
- 真实 SDK `AgentSession` + 持久化 `SessionManager` 验证了 JSONL 落盘、`parentId`/`targetEntryId`、同一轮 429→200 两条记录、最终 500 错误仍保存、自定义名单。
- 首次类型检查失败：入口缺少默认导出、配置模块缺少 `ExtensionAPI` 类型导入；修复后通过。首次 SDK 测试失败：无匹配 fixture 误带 `X-TRACE-ID`；修正 fixture 后通过。产品行为未因该测试失败而改变。
