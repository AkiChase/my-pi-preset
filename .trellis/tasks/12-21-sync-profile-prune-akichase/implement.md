# 实施计划

执行者：主会话直接实现，每个阶段自查后提交。四个阶段全部完成后，派 `trellis-check` 做一次独立复查。

临时输出放在 `mktemp -d` 创建的仓库外目录中，不写进仓库。

## 阶段 1：只保留清理模式

- [ ] `sync.mjs`：去掉 `--prune`（出现时报错）、合并分支和 `conflicts`；顶层字段严格校验；`PI_OWNED_SETTINGS` 加入 `extensionChangelogVersions`。
- [ ] `install.mjs`：去掉清理范围页和 `cleanup` 状态，修改复核页文案。
- [ ] `pi-preset.json`：删除 `conflicts`；`preserve.extensions` 加入 Orca 的三个文件。
- [ ] 测试：`sync.test.mjs`、`install.test.mjs`；把 `pi-manifest.test.mjs` 里检查 `conflicts` 的断言改为"这些包不在 `packages` 中，清单也没有 `conflicts` 字段"。
- [ ] 文档：README（安装、同步范围）、`docs/preset.md`；spec `development/index.md` 同步一节、`direct-user-extensions.md`。
- 验证：`node --test scripts/sync.test.mjs scripts/install.test.mjs scripts/pi-manifest.test.mjs`
- 提交：`feat(sync)!: reconcile every synced domain in prune mode`

## 阶段 2：profile 合成、`models.json`、文件 `false`、敏感值打码

- [ ] 拆分 `loadJson`、`composeManifest`、`validateManifest`；新增 `--profile`。
- [ ] 支持 `files` 的字符串路径和 `false`（含删除步骤）；允许管理 `models.json`。
- [ ] `sensitive(path)` 打码，覆盖 `preserve` 行。
- [ ] 测试：合成规则（packages 的替换和 `false`、settings 深合并与 `null`、keybindings 替换、files 对象/字符串/`false`、preserve 的并集与让步）；未知字段和 `conflicts` 报错；未声明 `models.json` 时不读取；输出中没有明文值。
- [ ] 文档：`docs/preset.md` 增加 profile 一节和示例，说明 `models.json` 与 `/cache-optimizer fix` 的关系。
- 验证：`node --test scripts/sync.test.mjs`
- 提交：`feat(sync): overlay a local profile on the preset`

## 阶段 3：关掉预设自带的插件

- [ ] profile 中预设自身包的 `{ version?, disable }` 写法。
- [ ] 计划中的 `filter` 步骤、加锁写入 `settings.json`、插件名校验与警告；`--dev` 路径记录。
- [ ] 测试：写成对象形式、去掉后恢复字符串形式；其他包记录和字段不变；未知插件名只警告；对其他包使用 `disable` 时报错。
- [ ] 真实 Pi 验证：在临时 `PI_CODING_AGENT_DIR` 中用 `--dev` 安装本地仓库，profile 关掉 `memory`，确认 `settings.json` 中预设记录为对象形式、`pi list` 显示 `(filtered)`；去掉后恢复字符串形式。
- [ ] 文档：`docs/preset.md`。
- 验证：`node --test scripts/sync.test.mjs`
- 提交：`feat(sync): disable bundled extensions through the preset package filter`

## 阶段 4：非交互 `install.sh` 与结束摘要

- [ ] `install.sh` 带参数时直接转交给 `sync.mjs`。
- [ ] `sync.mjs` 结束摘要。
- [ ] 测试：`install.test.mjs` 中"拒绝参数"的用例改为"在无终端环境下用 `--dry-run` 转交"；为摘要补一个假 `pi` 测试。
- [ ] 文档：README 增加非交互安装示例。
- 验证：`node --test scripts/install.test.mjs scripts/sync.test.mjs`
- 提交：`feat(install): run sync non-interactively when arguments are given`

## 收尾

- `pnpm run check`
- 派 `trellis-check` 独立复查，上下文见 `check.jsonl`。
- 记录验证结果：命令、退出码，以及没有执行的项。

## 执行记录

（实施时填写）
