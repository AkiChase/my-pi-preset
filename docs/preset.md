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

- `settings.json` 中的 `retry.maxRetries: 5`；
- `keybindings.json` 中的 `tui.editor.jumpForward: []`；
- `cost-display.json` 中的 `currency: "CNY"`、`rate: 7`：将状态栏、Task Panel 与 Agent 任务展示中的费用按 1 USD = 7 CNY 换算为 `¥` 显示（底层 `models.json` 仍保持 USD）；
- `pi-input-history.json` 中的 `searchShortcut: "alt+r"`；
- `request-tailor.json` 中的 `rules`：为所有 provider 下模型 ID 以 `claude-` 开头的 adaptive thinking 请求补充 thinking block binding。
- `response-trace.json` 中的 `rules`：为所有 provider 和模型记录响应头 `x-trace-id`、`x-mp-label`（Google SDK 成功流式响应从 `provider_event` 的 `sdkHttpResponse.headers` 补采），并从 provider 事件中记录最后一次出现的 `modelVersion`。
- `web-search.json`：配置非 LLM 搜索回退链（`exa` → `parallel-mcp` → `keenable` → `degoog` → `anysearch`）及允许列表，设置默认 `workflow: "none"`、`summaryModel` / `queryRewriteModel` 为 `"current"`，将 `fetch` 限制为 `readable` / `raw` 并开启 `fetchRouting.allowRemoteHostedProviders`（启用免 Key 的 Jina Reader 抓取兜底），关闭 `youtube`、`video` 与 `google-account` 命令；本机 `exaApiKey` 通过 `preserve.files` 保留不同步。

其他插件配置按各自文档维护。agent 目录默认为 `~/.pi/agent`，可用 `PI_CODING_AGENT_DIR` 改写。
