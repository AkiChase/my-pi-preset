# 设计

## 改动范围

| 文件 | 改动 |
| --- | --- |
| `scripts/sync.mjs` | 去掉合并模式和 `conflicts`；新增 profile 合成、文件 `false`、预设内置插件筛选、敏感值打码、结束摘要 |
| `scripts/install.mjs` | 去掉清理范围页和 `--prune` 参数 |
| `install.sh` | 带参数时走非交互路径 |
| `pi-preset.json` | 删除 `conflicts`；`preserve.extensions` 加入 Orca 的三个文件 |
| `scripts/*.test.mjs` | 按新行为更新和补充 |
| `README.md`、`docs/preset.md` | 用户文档 |
| `.trellis/spec/development/index.md`、`direct-user-extensions.md` | 同步行为约定 |

## 1. 清单读取与合成

`readManifest(path)` 拆为三步：

1. `loadJson(path)`：读取并解析 JSON。
2. `composeManifest(preset, profile, profileDir)`：在原始 JSON 层面合成，只在传入 `--profile` 时调用。
3. `validateManifest(raw, label)`：沿用现有的校验逻辑，作用于合成结果。

顶层字段只允许 `packages`、`settings`、`keybindings`、`files`、`preserve`，预设和 profile 都适用。出现 `conflicts` 时单独报错："已删除，未声明的包会被同步移除"。

合成规则（PRD R2）：

- **packages**：先按 `identityOf` 删掉预设中的同一个包，再写入 profile 的值。
  - `false`：直接删掉，不写入。
  - 对象 `{ version?, disable }`：只允许用于预设自身（`SELF_IDENTITY`），否则报错。`version` 缺省时沿用预设的版本；`disable` 另存为 `selfDisable`。
- **settings / files 对象**：递归合并。两边都是普通对象时继续往下合并，否则以 profile 为准。`null` 原样保留，交给现有的 null 删除逻辑处理。
- **keybindings**：按动作替换。
- **files 字符串**：相对 `profileDir` 读取 JSON 文件，内容必须是对象，再按对象合并；同时把这个文件标记为"敏感来源"。
- **files `false`**：从声明中删掉这个文件，也删掉它的 `preserve.files` 项，并记入 `deleteFiles`。
- **preserve**：取并集。之后两边各自让步：被 profile 写了值的路径从 `preserve` 中去掉；被 profile 的 `preserve` 覆盖的预设声明删掉。这样合成结果能通过现有的"既声明又保留"冲突校验。

`files` 的字符串和 `false` 写法只允许出现在 profile 里，预设中出现时报错。

## 2. 只保留清理模式

- `buildPackagePlan(desired, installed, selfMode)`：去掉 `prune` 和 `conflicts` 参数，未声明的用户级包一律生成 `remove`。来源切换的逻辑保持不变。
- `buildConfigPlan`、`buildExtensionPlan`：去掉 `prune` 参数，始终按清理处理。
- `PI_OWNED_SETTINGS` 加入 `extensionChangelogVersions`。
- `UNMANAGEABLE_FILES` 去掉 `models.json`。`auth.json` 保留在禁止列表里。
- 命令行出现 `--prune` 时报错退出，提示这个参数已经删除。

## 3. 文件 `false`

计划阶段，`deleteFiles` 里的文件如果存在，生成 `{ domain: "files", action: "delete", target: name }`，不存在则跳过。执行阶段放在配置写入之后，用 `rmSync` 删除。只在选中 `files` 范围时生效。

## 4. 预设内置插件筛选（PRD R3）

- **生效条件**：选中 `packages` 范围，并且清单里有预设自身这个包。
- **期望值**：`selfDisable` 为空时写字符串形式；否则写 `{ source, extensions: selfDisable.map(n => "!extensions/" + n + ".ts") }`。其中 `source` 取 `settings.json` 中现有记录的值（`--dev` 下是本地路径）。
- **计划**：读取当前 `settings.json` 中预设自身那条记录（按 `identityOf` 匹配字符串或对象的 `source`），与期望值比较，不一致时生成 `{ domain: "packages", action: "filter", target: 预设来源 }`。
- **执行**：放在所有 `pi install`、`update`、`remove` 之后，持有 `settings.json` 的锁，重新读取文件，只替换 `packages` 数组中这一条。
  - 已确认 Pi 1.10.0 的 `addSourceToSettings` 在来源变化时会保留对象形式，只改 `source`，所以后续执行 `pi install` 或 `pi update` 不会丢掉筛选。
  - 预设整体由同步脚本管理，这条记录上通过 `pi config` 添加的其他筛选字段会被重置。
- **校验**：插件名必须符合 `DIRECT_EXTENSION_NAME`。是否真实存在，要看预设安装目录下有没有 `extensions/<name>.ts`：`--dev` 时看本地仓库，否则看 `pi list` 给出的安装路径。不存在时输出警告。dry-run 时如果预设还没安装，提示"安装后再校验"。

## 5. 敏感值打码（PRD R5）

`buildConfigPlan` 新增 `sensitive(path)` 回调。生成 `reason` 时，回调返回真就把值显示为 `***`。满足以下任一条件即为真：

- 所在文件是 `models.json`；
- 文件内容来自 profile 的字符串路径；
- 路径中任一段匹配 `/key|token|secret|password|authorization/i`。

`preserve`、`keep`、`set`、`unset` 各行都套用这个规则。

## 6. 结束摘要（PRD R8）

执行成功或"已是最新"时，在 stderr 末尾输出：

```text
Summary
  preset    <source> <commit>
  package   <source> <version|commit>
  builtin   <name>            (enabled)
  builtin   <name>            (disabled)
  file      <name>
```

- 只在选中 `packages` 范围时重新运行一次 `pi list` 获取安装路径。
- npm 包的版本读取安装目录下的 `package.json`；git 包和预设自身用 `git -C <path> rev-parse --short HEAD` 获取提交号，取不到时显示 `unknown`。
- 每类按字母排序。
- `file` 列出本次合成清单中声明的配置文件，不论这次是否实际改动。

## 7. 交互向导

- `DOMAINS` 不变。
- `createState` 去掉 `cleanup`。
- 页面流程改为来源 → 同步范围 → 复核，步骤编号改成 `01 / 02`、`02 / 02`。
- `syncArgs` 输出 `--manifest <m> --sync <domains> [--dev]`。
- 复核页把选中的范围标成 `Prune`，未选中的标成 `Skip`，并提示"会删除未声明的内容"。

## 8. `install.sh`

- `$# -eq 0`：行为不变。
- `$# -gt 0`：跳过终端检查，准备 `sync.mjs` 和 `pi-preset.json`（本地仓库直接用，否则下载），然后运行 `node "$sync" --manifest "$manifest" "$@"`，保留退出码，并执行临时目录清理。
- 用户自己传的 `--manifest` 放在后面，以用户的为准。
- profile 的相对路径按调用者当前目录解析，`sync.mjs` 在 `resolve` 时就是这样处理的。

## 兼容性

- 这是一次不兼容改动：`--prune`、`conflicts` 和合并模式都被删除。预设只有本人使用，按需求接受。
- 不带 profile 运行时，结果等于"只用预设"的清理模式。

## 风险

- 清理模式下，本机未声明的用户级包、设置和快捷键都会被删除。计划输出会逐项列出，可以先用 `--dry-run` 查看。
- 用 `/cache-optimizer fix` 写进 `models.json` 的修改，在 profile 声明了 `models.json` 之后，会被下一次同步覆盖。这一点写进用户文档。
