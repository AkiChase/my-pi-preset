# 同步范围与受管理配置

同步只管理用户级包和 agent 目录中的受管内容，不修改项目 `.pi/`。

安装器可分别同步 Packages、Settings、Keybindings、Config files 和 Extensions。被选中的范围会与清单完全一致，清单未声明的内容会被删除；未选中的范围不会改动。应用前请先查看 dry-run 计划。

各范围的清理边界：

- Packages：移除未声明的用户级包，项目 `.pi/` 中的包不受影响。
- Settings：删除 `settings.json` 中未声明的项。`packages`、`lastChangelogVersion`、`extensionChangelogVersions` 由 Pi 自己维护，始终保留。
- Keybindings：删除 `keybindings.json` 中未声明的快捷键。
- Config files：只处理清单中列出的配置文件，删除这些文件里未声明的项；清单没有提到的文件不会读取、修改或删除。
- Extensions：删除 `~/.pi/agent/extensions/` 下未保留的扩展入口，不会删除其中的 JSON 等普通文件。

清单的 `preserve` 列出清理时保留本机值的项。当前保留的有：`settings.json` 中的 `theme`、`defaultProvider`、`defaultModel`、`defaultThinkingLevel`，`web-search.json` 中的 `exaApiKey`，以及 Orca 写入的 `orca-agent-status.ts`、`orca-prefill.ts`、`orca-titlebar-spinner.ts` 三个扩展。

当前清单会管理以下配置：

- `settings.json` 中的 `retry.maxRetries: 5`、`terminal.showImages: false`（关闭 `read` 等工具结果的自动内联图片渲染以减少终端卡顿，不影响模型看图）；
- `keybindings.json` 中的 `tui.editor.jumpForward: []`；
- `cost-display.json` 中的 `currency: "CNY"`、`rate: 7`：将状态栏、Task Panel 与 Agent 任务展示中的费用按 1 USD = 7 CNY 换算为 `¥` 显示（底层 `models.json` 仍保持 USD）；
- `pi-input-history.json` 中的 `searchShortcut: "alt+r"`；
- `request-tailor.json` 中的 `rules`：为所有 provider 下模型 ID 以 `claude-` 开头的 adaptive thinking 请求补充 thinking block binding。
- `response-trace.json` 中的 `rules`：为所有 provider 和模型记录响应头 `x-trace-id`、`x-mp-label`（Google SDK 成功流式响应从 `provider_event` 的 `sdkHttpResponse.headers` 补采），并从 provider 事件中记录最后一次出现的 `modelVersion`。
- `web-search.json`：配置非 LLM 搜索回退链（`exa` → `parallel-mcp` → `keenable` → `degoog` → `anysearch`）及允许列表，设置默认 `workflow: "none"`、`summaryModel` / `queryRewriteModel` 为 `"current"`，将 `fetch` 限制为 `readable` / `raw` 并开启 `fetchRouting.allowRemoteHostedProviders`（启用免 Key 的 Jina Reader 抓取兜底），关闭 `youtube`、`video` 与 `google-account` 命令；本机 `exaApiKey` 通过 `preserve.files` 保留不同步。

其他插件配置按各自文档维护。agent 目录默认为 `~/.pi/agent`，可用 `PI_CODING_AGENT_DIR` 改写。

## 用 profile 定制

profile 是一份自己维护的本地文件，格式与 `pi-preset.json` 相同，所有字段都可以省略。同步时先把预设和 profile 合成一份清单，再按上面的规则同步。profile 不放进本仓库，适合放私有模型配置、密钥，或者为某台机器去掉部分插件。

```sh
node scripts/sync.mjs --profile ./my-profile.json --dry-run
node scripts/sync.mjs --profile ./my-profile.json
```

示例：

```json
{
  "packages": {
    "npm:@narumitw/pi-btw": false,
    "npm:pi-input-history": false
  },
  "settings": {
    "retry": { "baseDelayMs": 1000 },
    "defaultModel": "my-model"
  },
  "files": {
    "pi-input-history.json": false,
    "web-search.json": { "exaApiKey": "..." },
    "models.json": "./models.json"
  }
}
```

合成规则：

| 字段 | 规则 |
| --- | --- |
| `packages` | 同一个包以 profile 为准，按包名匹配，不区分大小写和 git 地址写法。写版本号表示安装该版本；写 `false` 表示不要这个包，已安装的会被移除。 |
| `settings` | 只替换 profile 写到的项，预设的其他项保留；数组整体替换；`null` 表示删除这一项。 |
| `keybindings` | 按动作替换，`null` 表示删除。 |
| `files` | 写对象时与预设的同一文件合并，规则同 `settings`；写字符串时从该路径读取 JSON 内容，相对路径从 profile 所在目录算起；写 `false` 时不再写入这个文件，并删除本机已有的这个文件。 |
| `preserve` | 与预设的列表合并。profile 给某一项写了值时，以 profile 为准；profile 把某一项列入 `preserve` 时，保留本机的值，不再使用预设的值。 |

### 关掉预设自带的插件

预设本身是一个 Pi 包，里面的插件默认全部启用。要关掉其中几个，在 profile 中把预设这个包写成对象，`disable` 列出插件名，也就是 `extensions/<名字>.ts` 中的名字：

```json
{
  "packages": {
    "npm:@akichase/my-pi-preset": {
      "disable": ["memory", "trellis"]
    }
  }
}
```

- `version` 可选，不写时沿用预设中的版本，例如 `{ "version": "0.2.0", "disable": ["memory"] }`。
- 同步后，`settings.json` 中预设这一条会写成 Pi 的筛选形式，`pi list` 中显示 `(filtered)`。不再写 `disable` 时，这一条恢复为普通字符串。
- 这一条由同步管理，在 `pi config` 中对预设插件做的勾选会在下次同步时被覆盖。
- 插件名在预设中不存在时只输出警告，同步继续进行。
- 对象写法只能用于预设本身，用于其他包会报错。

### 其他说明

- `models.json` 只在预设或 profile 写到它时才会被同步。没有写到时，同步不会读取、修改或删除它。写到之后，`/cache-optimizer fix` 对它做的修改会在下一次同步时被覆盖。
- `auth.json`、`trust.json`、`models-store.json` 不能通过同步管理。
- 计划和执行输出中，`models.json` 的值、从路径读取的文件的值，以及键名像密钥的值（如 `apiKey`、`token`、`Authorization`）都显示为 `***`。
- 出现未知字段时同步直接报错，不会改动本机。
