# Request Tailor：通用请求参数修改插件

## Goal

提供一个 Pi 扩展，让用户通过有序操作、条件匹配和 JSON 路径，在请求发送前修改 provider 请求体与请求头。首个验证场景是为 Anthropic Claude 补充 preserved thinking 的 `thinking.block_binding.prefix_mismatch_behavior` 和对应 beta header。

## Background

- Pi 1.7.0 提供 `before_provider_request` 和 `before_provider_headers` 扩展事件，分别修改已序列化的 provider 请求体和请求头。
- New API 的参数覆盖语法采用 `operations` 有序数组，每个操作可带条件，并支持 JSON 路径。本任务参考这一交互模型，但不追求兼容其全部操作。
- 当前仓库没有通用请求改写扩展；顶层 `extensions/*.ts` 会被自动注册，配置和用户文档需要同步补充。

## Requirements

- R1：规则按声明顺序执行，后续条件可以读取前面操作的结果。
- R2：规则支持 provider/model 正则匹配，以及 body/headers 字段条件；provider 使用 Pi 配置名称，而非底层 API 协议名称。
- R3：条件至少支持精确值、前缀、后缀、包含、正则、存在和不存在，并支持多条件 AND/OR。
- R4：操作至少支持设置、删除、对象合并、追加/移除、字符串替换和仅缺失时设置；追加操作同时支持数组、字符串和请求头列表。
- R5：请求头按大小写不敏感处理；追加操作不产生重复值，并保留其他 beta 值。
- R6：未命中规则时保持请求不变；无配置时默认不修改任何请求。
- R7：非法配置必须被定位并明确报告，不能发送被错误规则部分改写的请求。
- R8：提供中文用户文档，包含完整可用示例和语法说明。
- R9：随预设同步默认 `request-tailor.json`，规则不限制 provider，仅匹配 `^claude-` 模型；同步声明与随附文件保持一致。

## Acceptance Criteria

- [x] AC1：Claude 示例仅在 `ctx.model.provider` 匹配 `^mp-messages$`、请求 model 匹配 `^claude-` 且 `thinking.type=adaptive` 时写入 `thinking.block_binding.prefix_mismatch_behavior=drop_block`。
- [x] AC2：同一示例向中间请求体 `betas` 追加 `thinking-binding-controls-2026-08-01`；真实 SDK 离线测试证明最终 HTTP header 为 `anthropic-beta: thinking-binding-controls-2026-08-01`，保留已有 beta 且重复加载不重复追加。通用请求头追加另有测试。
- [x] AC3：provider 或 model 正则不匹配、或 thinking 不是 adaptive 的请求不被示例规则修改。
- [x] AC4：有序操作、条件组合、JSON 路径、各类首版操作和请求头大小写行为有自动化测试。
- [x] AC5：非法配置在加载阶段失败并报告具体规则/操作；运行中无论执行成功或失败，都不发布部分修改。
- [x] AC6：类型检查、相关测试与 manifest 测试通过；文档链接和语法示例经过核对。
- [x] AC7：`pi-preset.json` 管理 `request-tailor.json.rules`，随附配置与同步声明一致，默认 provider 不限且 model 为 `^claude-`。

## Out of Scope

- 不实现 New API 的全部操作、通配符路径、响应改写、请求阻断或远程规则管理。
- 不提供可视化规则编辑器。
- 不修改 Pi SDK 或 provider 实现。
- 不自动修改用户个人配置、不安装依赖、不执行线上 Claude 请求作为必要验收条件。

## Technical Notes

- 配置固定为 Agent 全局 `~/.pi/agent/request-tailor.json`，可用 Pi 的 `PI_CODING_AGENT_DIR` 改变根目录；不读取项目配置。文件使用 `{ "rules": [...] }` 结构，以便预设同步管理 `rules` 数组。
- 修改请求体使用 `before_provider_request`；修改请求头使用 `before_provider_headers`。
- provider 取 `ctx.model.provider`，对应 Pi `models.json` 中的名称（例如 `mp-messages`），不是底层 Anthropic/OpenAI 协议；规则中的 provider/model 均使用正则。
- Pi 当前 Anthropic 序列化器已为 managed-effort adaptive thinking 自动添加 block binding 和 beta；`forceAdaptiveThinking` 路径仍缺少这些字段，作为示例和集成测试场景。
- Anthropic beta 在 Pi hook 层表现为请求体 `betas` 数组，Anthropic SDK 随后将其转换为最终 HTTP header `anthropic-beta` 并从 body 移除；文档示例使用该路径，避免手工覆盖 provider 组装的 header。
