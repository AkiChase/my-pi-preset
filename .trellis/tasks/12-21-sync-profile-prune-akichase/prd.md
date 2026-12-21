# 同步改为纯清理模式，并支持 profile 叠加

## 目标

让一台机器能用"预设 + 一份自己的 profile"完整描述最终状态，同步后不留多余内容。典型场景：

- flock 在 `docker build` 中安装预设，但去掉不适合 Bot 的插件，并写入自己的 `models.json`；
- 个人多台机器同步私有配置（模型、密钥），这些内容不进公开仓库。

## 背景（现状）

- `scripts/sync.mjs` 有合并（merge）和清理（prune）两种模式，`--prune` 按范围选择；`conflicts` 用来在合并模式下强制移除被内置插件取代的旧包。
- `install.sh` 拒绝任何参数且强制需要终端；安装向导第 2 页让用户选择清理范围。
- 没有办法在不复制整份 `pi-preset.json` 的情况下关掉某个插件或补充私有配置。
- `files` 永远不碰 `auth.json`、`trust.json`、`models-store.json`、`settings.json`、`keybindings.json`、`models.json`（见 `scripts/sync.mjs` 中 `UNMANAGEABLE_FILES`）；清单没写到的文件，同步不会读、写或删除。

## 需求

### R1 只保留清理模式

- 删除合并模式。被选中同步的范围一律按"预设 + profile 就是全部"对齐，没声明的内容删除，`preserve` 列出的项保留。
- 删除 `--prune` 参数；`--sync` 仍可选择范围，未选中的范围完全不碰。
- 删除 `conflicts` 字段及其处理逻辑：清理模式下未声明的包本来就会被移除。清单或 profile 中再出现 `conflicts` 时报错并说明原因。
- 安装向导去掉"选择清理范围"这一页，复核页直接说明被选中的范围会清理未声明内容。

### R2 profile 叠加

新增 `--profile <路径>`。profile 使用 `pi-preset.json` 的同一套格式，所有字段可选（包括 `packages`）。先把预设和 profile 合成一份清单，再按 R1 同步。合成规则：

| 字段 | 合成方式 |
| --- | --- |
| `packages` | 按包身份（忽略版本与大小写）逐个替换。`"<来源>": "<版本>"` 新增或改版本；`false` 表示不要这个包，同步时移除；预设自身可写 `{ "version": "latest", "disable": [...] }`（`version` 可省略，沿用预设），见 R3 |
| `settings` | 按键路径逐项合并：profile 写到的叶子替换预设的同一项，其余预设项保留；数组整体替换；`null` 表示删除这一项（预设的声明也随之取消） |
| `keybindings` | 按动作逐个替换，`null` 表示删除 |
| `files` | 按文件名处理。对象：与预设同一文件按键路径合并（规则同 `settings`）；字符串：从该路径读取 JSON（相对 profile 所在目录），再按对象处理；`false`：不管理该文件，并删除本机已有的这个文件 |
| `preserve` | 与预设的列表取并集。某项被 profile 明确写了值时以 profile 为准，不再受保护；被 profile 列入 `preserve` 时，预设对它的声明取消 |

- 出现未知字段时报错退出。
- profile 中不存在于预设的包、设置、文件都可以新增。

### R3 关掉预设自带的插件

- `disable` 中写内置插件名，即 `extensions/<name>.ts` 的 `<name>`。
- 同步时把 `settings.json` 中预设这一条包记录写成 Pi 原生的筛选形式：`{ "source": "...", "extensions": ["!extensions/memory.ts", ...] }`；`disable` 为空时写回字符串形式。`--dev` 下的本地路径记录同样适用。
- 只改预设自身这一条记录的 `extensions` 字段，其他包记录仍由 `pi install` / `pi remove` 管理。
- 名字在预设中不存在：输出警告，不中断同步。

### R4 允许同步 `models.json`

- `models.json` 可以写在 `files` 中，不再被禁止。
- 没有任何地方声明某个文件时，不读、不写、不删除它。
- `auth.json`、`trust.json`、`models-store.json` 仍然禁止管理。

### R5 敏感值不进日志

计划、dry-run 和执行输出（包括 `preserve` 行）中，`models.json` 的值、通过字符串路径引用的文件的值，以及键名像密钥的值（`key`、`token`、`secret`、`password`、`authorization`），一律显示为 `***`。现状下 `preserve` 行会打印 `web-search.json:exaApiKey` 的明文，属于本项要修复的问题。

### R6 非交互安装

- `install.sh` 不带参数：保持现有交互向导。
- 带参数：不检查终端，下载 `sync.mjs` 和 `pi-preset.json` 后，把参数原样交给 `sync.mjs` 执行，例如 `curl ... | sh -s -- --profile ./bot.json`。
- 不加确认步骤，与直接运行 `sync.mjs` 一致；需要预览时用 `--dry-run`。
- 失败时返回非零退出码。

### R7 `pi-preset.json` 与受保护设置的调整

- 删除 `conflicts` 字段。
- `preserve.extensions` 加入 Orca.app 写入的 `orca-agent-status.ts`、`orca-prefill.ts`、`orca-titlebar-spinner.ts`，避免每次同步删除。其他机器上没有这些文件，保护项不起作用。
- 不设默认 profile 位置，只认显式传入的 `--profile`。
- `settings.json` 中的 `extensionChangelogVersions` 是 Pi 记录插件更新日志版本的状态，与 `packages`、`lastChangelogVersion` 一样由同步脚本固定保护，不放进预设。

### R8 结束摘要

同步成功后输出一段稳定、可逐行比较的摘要：已安装的包及版本或提交号、预设自身的提交号、启用的内置插件、写入的配置文件。

## 验收标准

- [ ] `--prune` 参数被拒绝；选中的范围总是清理未声明内容，`preserve` 中的项保留。
- [ ] 本机手动安装、未声明的用户级包在同步 `packages` 后被移除；项目级包不受影响。
- [ ] 清单或 profile 含 `conflicts` 时报错，退出码非 0。
- [ ] 安装向导只剩来源、同步范围、复核三步。
- [ ] profile 中 `"npm:pi-btw": false` 使该包不被安装，已安装的被移除。
- [ ] profile 中 `{ "disable": ["memory"] }` 使 `settings.json` 中预设记录变为带 `!extensions/memory.ts` 的对象形式；去掉后恢复字符串形式；`pi list` 中预设那一条显示 `(filtered)`。
- [ ] profile 的 `settings` / `keybindings` / `files` 覆盖预设同名项；`preserve` 合并生效。
- [ ] `files` 中 `"models.json": "./models.json"` 能写入 `models.json`；未声明 `models.json` 时文件保持原样。
- [ ] profile 中 `"pi-input-history.json": false` 时该文件不被写入，本机已有的被删除。
- [ ] 同步不再删除 `settings.json` 中的 `extensionChangelogVersions` 和 Orca 写入的三个扩展。
- [ ] dry-run 和执行输出中不出现 `models.json` 与引用文件中的明文值。
- [ ] profile 含未知字段时报错；`disable` 中不存在的插件名只警告，退出码为 0。
- [ ] `install.sh --dry-run --profile <文件>` 在无终端环境下运行并返回 0；无参数时行为不变。
- [ ] 同步结束输出摘要。
- [ ] `README.md`、`docs/preset.md` 与相关 spec 更新为新行为。
- [ ] `pnpm run check` 通过。

## 不做

- `--json` 机器可读输出（以后再加）。
- 多个 profile 叠加。
- 安装向导中选择 profile 或勾选单个插件。
- 管理 `~/.pi/agent/` 之外的配置（如 `~/.config/...`）。
- `auth.json`、`trust.json`、`models-store.json`。
- 自动删除未声明的配置文件（如遗留的 `pi-pretty.json`）；需要删除时在清单或 profile 中写 `false`。
