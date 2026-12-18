# 同步范围与受管理配置

同步只管理用户级包和 agent 目录中的受管内容，不修改项目 `.pi/`。

安装器可分别同步 Packages、Settings、Keybindings、Config files 和 Extensions。默认模式只对齐清单中声明的内容，保留其他本机设置；只有在清理范围中明确勾选后，才会删除该范围内未声明的内容。清理前应先查看 dry-run 计划。

当前清单会管理以下配置：

- `settings.json` 中的 `retry.maxRetries: 5`；
- `keybindings.json` 中的 `tui.editor.jumpForward: []`；
- `cost-display.json` 中的 `currency: "CNY"`、`rate: 7`：将状态栏、Task Panel 与 Agent 任务展示中的费用按 1 USD = 7 CNY 换算为 `¥` 显示（底层 `models.json` 仍保持 USD）；
- `pi-input-history.json` 中的 `searchShortcut: "alt+r"`；
- `request-tailor.json` 中的 `rules`：为所有 provider 下模型 ID 以 `claude-` 开头的 adaptive thinking 请求补充 thinking block binding。
- `response-trace.json` 中的 `rules`：为所有 provider 和模型记录响应头 `x-trace-id`、`x-mp-label`（Google SDK 成功流式响应从 `provider_event` 的 `sdkHttpResponse.headers` 补采），并从 provider 事件中记录最后一次出现的 `modelVersion`。
- `web-search.json`：配置非 LLM 搜索回退链（`exa` → `parallel-mcp` → `keenable` → `degoog` → `anysearch`）及允许列表，设置默认 `workflow: "none"`、`summaryModel` / `queryRewriteModel` 为 `"current"`，将 `fetch` 限制为 `readable` / `raw` 并开启 `fetchRouting.allowRemoteHostedProviders`（启用免 Key 的 Jina Reader 抓取兜底），关闭 `youtube`、`video` 与 `google-account` 命令；本机 `exaApiKey` 通过 `preserve.files` 保留不同步。

其他插件配置按各自文档维护。agent 目录默认为 `~/.pi/agent`，可用 `PI_CODING_AGENT_DIR` 改写。
