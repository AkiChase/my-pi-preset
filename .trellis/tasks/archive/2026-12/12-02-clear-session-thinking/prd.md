# Clear Thinking：手动思考清理与签名错误提示

## 目标、任务关系与授权

插件 2 提供 `/clear-thinking`，经用户确认后永久清理当前 Pi session 的全部分支思考块与工具调用 `thoughtSignature`；遇到签名相关的最终失败时，只在对话区提示用户可执行该命令。

用户已认可拆为两个插件，并决定先完善本任务。插件 1 的 SSE／错误消息标准化已另建 [Provider Error Normalize](../../../12-03-provider-error-normalize/prd.md)，留待后续，两插件不强依赖。

用户已明确批准本任务开工。实施与本地隔离验证、独立审查和分阶段 scoped local commits 均限于当前插件 2 范围；不包含插件 1 实现、个人 session 清理、安装、修改已安装 Pi、push 或归档。技术设计见 [design.md](design.md)，阶段与验证见 [implement.md](implement.md)。

用户后续明确要求直接使用官方 `waitForIdle()`，接受 Pi 1.7.0 对极少的异步输入预检状态报告不完整这一兼容限制；不继续额外探测私有状态、不修改 SDK，也不把这个已接受限制作为验收阻塞。其余文件、分支、确认与提交后校验要求保持不变。

用户后续确认可以收尾并要求继续，现授权本任务 archive／绑定清除／journal 与这些收尾材料的本地提交；不授权 push、历史重写、部署或修改个人 session／SDK。

## 已确定范围

### R1：仅手动执行永久清理

- 注册 `/clear-thinking`；不提供 `/clear-thinking config`、自动清理开关、公开 force 参数、LLM 清理工具或自动重发。
- 手动命令先预检当前文件、宿主能力和空闲状态，再展示范围确认。确认包含 session 身份、all branches、思考块数、工具调用签名数、受影响记录数及不可逆说明；数量来自实际预览。
- 默认取消；拒绝或关闭确认时不修改 session。没有目标数据时直接提示，不重写、不重载、不请求模型。
- 所有运行时文案为英文，正文、工具调用／结果保留，不留备份，Pi 内无法撤销。

### R2：结构化删除与保留

- 扫描当前 session 文件全部分支，包括压缩前历史和不在当前模型上下文的记录。
- 删除助手消息内容数组中的全部 `thinking` 块，包括工具调用期间的思考、`redacted: true` 的隐藏／加密思考及块内 `thinkingSignature`。
- 删除结构化 `toolCall` 自身的 `thoughtSignature`，保留工具名称、参数、调用 ID、调用结果。
- 同样处理指向助手消息的 `context_edit.replacement.content`，不递归清理任意工具参数／扩展数据。
- 保留用户消息、正文、图片、usage、错误信息、模型／thinking level、标题、标签、压缩摘要、关联、未知字段和非目标记录。不把思考转换成正文，不删消息／分支节点，不做全文件字符串替换。
- `textSignature` 不无差别删除：Pi 对不同供应商用它保存不同协议元数据。本任务不是删除一切名称含 signature 的字段，具体限制见设计。

### R3：文件、内存与活动分支一致

- 只操作当前已持久化、可验证的 session 文件。无文件、不支持的格式／宿主、symlink 或非 regular 文件明确拒绝，不悄悄降级成仅内存清理或新建会话。
- 使用官方 `ctx.waitForIdle()` 等待，并复核 `isIdle()` / `hasPendingMessages()`；按 SDK 报告的状态排除回复、工具、压缩、切换／导航及其他清理。来源身份在等待和确认期间保持有效；会话切换不能使旧命令清理新会话。
- 已接受的兼容限制：Pi 1.7.0 的公开 idle 不覆盖已提交、但仍在异步 input handler 中准备的输入。此少见状态可能仍被允许确认／清理并因重开中断该输入；不声称具备完整输入预检的原子空闲保证，交由官方后续修复。
- 确认后写前核对 session、分支、文件身份和内容 hash；变化时拒绝过期预览，不自动扩大删除范围。
- 用同目录、只含清理后内容的 owned 临时文件原子替换，保持权限，不创建旧数据备份。
- 清理后真正重新读取磁盘，保持 session ID/path 和原活动分支 anchor。新增提示／完成记录只沿原分支追加；不要求 leaf 永远不前进。
- 写前失败保留原文件；替换后重载失败明确说明磁盘已清理、运行时可能旧，不撤销原文、不误报全部成功。插件不得继续使用旧对象，提示用户重新打开会话。
- 不保证外部备份、已导出副本、供应商留存、介质安全擦除或其他插件缓存也被删除；不支持多进程同时写同一 session。

### R4：实际失败错误匹配

只观察失败助手消息 `stopReason === "error"` 且 `errorMessage` 非空；插件 2 不返回替换消息、不改原始错误、不包装 fetch、不决定 Pi 是否重试。

直接匹配归一化后的 `errorMessage`，不依赖 HTTP 状态码、固定 JSON 信封或供应商前缀。归一化只用于本地判断：小写、空白、JSON 转义、反引号；统一 thoughtSignature／thought_signature／thought signature、encrypted_content／encrypted content，保留 thinking.signature 路径。多个词必须关联于同一错误片段，不用 error 信封的 invalid_request_error 偶然拼出签名无效。

| 分类 | 内容与失败关键词组合 | 示例 |
| --- | --- | --- |
| 思考签名无效 | thinking 或 reasoning + signature + invalid / malformed / corrupted / verification failed / could not be verified / signature mismatch | `Invalid signature in thinking block`；`Reasoning signature is malformed` |
| 思考签名缺失／类型错误 | thinking.signature 路径或 thought signature + missing / field required / required field / input should be a valid string / expected a string | `thinking.signature.str: Input should be a valid string`；`Function call is missing a thought_signature in functionCall parts.` |
| Gemini 签名损坏 | invalid thought signature 或 corrupted thought signature | `Corrupted thought signature.` |
| 加密推理内容失效 | 明确标识 invalid_encrypted_content / thinking_signature_invalid，或 encrypted content + could not be verified / could not be decrypted / could not be parsed / could not decrypt / failed to decrypt | `The encrypted content abc could not be verified.` |
| 思考块不可修改 | thinking 或 redacted_thinking + cannot be modified | `thinking or redacted_thinking blocks in the latest assistant message cannot be modified` |

排除普通 Invalid signature、JWT／API request／token 鉴权签名、Missing reasoning_content、必须原样回传 thinking、单独空内容／Expected thinking but found text、网络／限流／超时，以及正文／用户／工具输出中的引用。已有真实样本与拟兼容变体在测试中分别标注，不保证所有错误都能靠清理修复。

### R5：只追加英文指令提示

- 每次新失败由 message_end 记录候选；Pi 完成本轮内置重试／压缩／排队后，在 `agent_settled` 判断最终仍为匹配错误时显示提示。
- 内置恢复成功的中间错误不提示；abort、后续成功、新输入覆盖、分支／会话变化取消过期候选。
- 同一失败 sourceEntryId 最多提示一次，重载不重放历史错误；正常的新失败可以产生新提示。
- 采用 `appendEntry` + `registerEntryRenderer`，在对话区持久显示但不进入模型上下文、不触发新回复。原失败消息保留，提示不复制完整载荷／签名／思考内容。
- 提示只引导用户，不宣称已删除数据、保证恢复成功或自动执行命令。示例：

```text
Signature-related error detected. Try /clear-thinking (confirmation required).
```

- 指令提示可以在无可清理内容时出现，因为错误可能来自未存储的协议数据；用户实际执行命令时显示 no-op。提示不为检测错误额外全文件扫描。
- 无可显示／持久化提示能力时明确降级通知，不改错误或执行清理；sink 失败不能导致额外模型请求。

## 验收标准

| 编号 | 可观察结果 | 对应需求 |
| --- | --- | --- |
| AC1 | 单次注册 `/clear-thinking`，其他参数拒绝；确认展示真实范围和数量，取消零写入，无目标内容 no-op | R1 |
| AC2 | 全部分支、压缩前记录和助手 context_edit 的 thinking／toolCall 签名被实际删除；非目标数据、关联和正文／工具结果保留 | R2 |
| AC3 | 相同 session/path，原活动分支 anchor 保留；重新载入后的 manager、模型上下文和界面不再使用已删除块，无原文备份 | R3 |
| AC4 | 无文件、损坏、SDK 报告的并发状态、stale preview、写前与替换后失败正确处理；已接受的输入预检限制单独记录，不误报全面保证，owned temp 清理 | R3 |
| AC5 | 所有正负匹配案例与变体正确，原始 errorMessage／stopReason 未被改写，插件 1 缺席仍能提示 | R4 |
| AC6 | 只对最终匹配失败追加一次英文提示；成功恢复／abort／历史错误／换会话不重复提示，提示显示且不进入模型输入 | R5 |
| AC7 | 手动命令和自动提示均不会发模型请求、重跑工具、改重试设置、包装 SSE 或注入占位符 | R1、R4、R5 |
| AC8 | 不注册 config、不创建 clear-thinking.json、不写个人配置；本地隔离测试／宿主 loading 与自然退出检查完成 | 全部 |

## 排除与限制

- 自动清理、自动重发／继续、配置面板和提醒开关、SSE／消息标准化、接管 Pi 重试、Gemini 占位符、修改 SDK 均不在插件 2 范围。错误适配归后续插件 1。
- DeepSeek 等可能要求历史思考回传，Gemini 当前 turn 工具调用可能要求签名。用户接受直接清理、不补占位符、不验证真实接口，不保证清理后续聊兼容。未来 Pi 是否自行补占位符未知。
- 不需要原请求 retry/continue API；旧自动恢复阻塞已经从本任务移除。手动磁盘刷新、分支保留和 shutdown/start 的一致性仍须按设计验证，不把读源码当作测试通过。
- 用户已批准当前计划实施；先用隔离 fixture 验证手动事务边界。若需要超出公开 API 的兼容边界，先给出具体方案与授权，不暗中绕行。
