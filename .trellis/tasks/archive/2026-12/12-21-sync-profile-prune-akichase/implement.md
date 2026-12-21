# 实施计划

执行者：主会话直接实现，每个阶段自查后提交。四个阶段全部完成后，派 `trellis-check` 做一次独立复查。

临时输出放在 `mktemp -d` 创建的仓库外目录中，不写进仓库。

## 阶段 1：只保留清理模式

- [x] `sync.mjs`：去掉 `--prune`（出现时报错）、合并分支和 `conflicts`；顶层字段严格校验；`PI_OWNED_SETTINGS` 加入 `extensionChangelogVersions`。
- [x] `install.mjs`：去掉清理范围页和 `cleanup` 状态，修改复核页文案。
- [x] `pi-preset.json`：删除 `conflicts`；`preserve.extensions` 加入 Orca 的三个文件。
- [x] 测试：`sync.test.mjs`、`install.test.mjs`；把 `pi-manifest.test.mjs` 里检查 `conflicts` 的断言改为"这些包不在 `packages` 中，清单也没有 `conflicts` 字段"。
- [x] 文档：README（安装、同步范围）、`docs/preset.md`；spec `development/index.md` 同步一节、`direct-user-extensions.md`。
- 验证：`node --test scripts/sync.test.mjs scripts/install.test.mjs scripts/pi-manifest.test.mjs`
- 提交：`feat(sync)!: reconcile every synced domain in prune mode`

## 阶段 2：profile 合成、`models.json`、文件 `false`、敏感值打码

- [x] 拆分 `loadJson`、`composeManifest`、`validateManifest`；新增 `--profile`。
- [x] 支持 `files` 的字符串路径和 `false`（含删除步骤）；允许管理 `models.json`。
- [x] `sensitive(path)` 打码，覆盖 `preserve` 行。
- [x] 测试：合成规则（packages 的替换和 `false`、settings 深合并与 `null`、keybindings 替换、files 对象/字符串/`false`、preserve 的并集与让步）；未知字段和 `conflicts` 报错；未声明 `models.json` 时不读取；输出中没有明文值。
- [x] 文档：`docs/preset.md` 增加 profile 一节和示例，说明 `models.json` 与 `/cache-optimizer fix` 的关系。
- 验证：`node --test scripts/sync.test.mjs`
- 提交：`feat(sync): overlay a local profile on the preset`

## 阶段 3：关掉预设自带的插件

- [x] profile 中预设自身包的 `{ version?, disable }` 写法。
- [x] 计划中的 `filter` 步骤、加锁写入 `settings.json`、插件名校验与警告；`--dev` 路径记录。
- [x] 测试：写成对象形式、去掉后恢复字符串形式；其他包记录和字段不变；未知插件名只警告；对其他包使用 `disable` 时报错。
- [x] 真实 Pi 验证：在临时 `PI_CODING_AGENT_DIR` 中用 `--dev` 安装本地仓库，profile 关掉 `memory`，确认 `settings.json` 中预设记录为对象形式、`pi list` 显示 `(filtered)`；去掉后恢复字符串形式。
- [x] 文档：`docs/preset.md`。
- 验证：`node --test scripts/sync.test.mjs`
- 提交：`feat(sync): disable bundled extensions through the preset package filter`

## 阶段 4：非交互 `install.sh` 与结束摘要

- [x] `install.sh` 带参数时直接转交给 `sync.mjs`。
- [x] `sync.mjs` 结束摘要。
- [x] 测试：`install.test.mjs` 中"拒绝参数"的用例改为"在无终端环境下用 `--dry-run` 转交"；为摘要补一个假 `pi` 测试。
- [x] 文档：README 增加非交互安装示例。
- 验证：`node --test scripts/install.test.mjs scripts/sync.test.mjs`
- 提交：`feat(install): run sync non-interactively when arguments are given`

## 收尾

- `pnpm run check`
- 派 `trellis-check` 独立复查，上下文见 `check.jsonl`。
- 记录验证结果：命令、退出码，以及没有执行的项。

## 执行记录

| 阶段 | 提交 | 验证 |
| --- | --- | --- |
| 1 只保留清理模式 | `3f0e17f` | `node --test scripts/sync.test.mjs scripts/install.test.mjs scripts/pi-manifest.test.mjs`：40 通过，退出码 0 |
| 2 profile 合成 | `b8245b1` | 同上：46 通过；对本机配置做只读 dry-run（`--sync files,extensions --dry-run`），确认 `exaApiKey` 显示为 `***`、Orca 三个扩展为 `preserve` |
| 3 关掉内置插件 | `67ad9f0` | 同上：50 通过。真实 Pi 验证（临时 `PI_CODING_AGENT_DIR`，`PI_OFFLINE=1`，`--dev --sync packages`）：带 `disable: ["memory","herdr-state"]` 时预设记录写成对象形式、`pi list` 显示 `(filtered)`，两次运行退出码均为 0；去掉后恢复字符串形式。临时目录已删除 |
| 4 非交互安装与摘要 | `8d05609` | 同上：53 通过 |
| 复查修复 | `d28ca72` | 同上：57 通过（隔离 `PI_CODING_AGENT_DIR`） |

- 全量检查：在提交 `8d05609` 上，隔离 `PI_CODING_AGENT_DIR` 运行 `pnpm check`，typecheck 通过，2205 个测试全部通过，退出码 0。之后的 `d28ca72` 只改动 `sync.mjs` 的打码与报错、`install.mjs` 复核页的一行文案和文档，只重跑了上面的三组相关测试（包含 PTY 安装器测试），没有再跑全量。
- 真实 Pi 验证中发现：`pi list` 打印的本地包来源是相对 agent 目录的路径，原代码按当前目录解析，换个目录运行时可能误判为未声明而被清理。已在 `67ad9f0` 改为按安装路径识别，并补了回归测试（旧代码下该测试失败）。
- 独立复查（`trellis-check`）找到并修复：被整段替换或删除的值中的嵌套密钥未打码、JSON 报错会引用文件片段、`privateKey` 类键名未识别、profile 无法在自己也声明的文件中保留某个键、复核页缺少删除提示、`input-history.md` 文案过时。主会话补充了数组内密钥打码，并修正 `response-trace.md` 中"预设不会同步此文件"的错误说法。
- 未执行：真实 `curl | sh` 远程安装（无网络授权）；"启动 Pi 后没有 `memory_*` 工具"已按约定改为检查 `settings.json` 与 `pi list`。
