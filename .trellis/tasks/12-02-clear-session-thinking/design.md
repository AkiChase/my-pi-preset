# 技术设计：Clear Thinking（插件 2）

## 1. 结论与边界

本设计只覆盖 [PRD](prd.md) 的手动永久清理与签名错误指令提示。SSE／errorMessage 标准化归 [插件 1](../12-03-provider-error-normalize/prd.md)，两者独立；插件 2 不修改失败消息、重试规则、fetch 或供应商 payload。

不再需要原请求续行 API、失败请求 snapshots、恢复额度或 automatic/config 模块。错误提示可用公开 `message_end`、`agent_settled`、`appendEntry`、`registerEntryRenderer` 实现。手动清理可通过原子重写与同路径 `switchSession` 刷新磁盘／内存，但以下安全条件须在隔离宿主测试中确认后才能启用：

| 条件 | 源码风险 | 要求 |
| --- | --- | --- |
| H1：原活动分支保留 | 文件 open 默认取最后物理 entry；导航到 user/custom_message 选 parent | 保存原 branch anchor，用公开导航或正常附加 checkpoint 将新 runtime 定位到原分支，覆盖各 leaf 类型；不只比较分支数量 |
| H2：替换期记录与上下文一致 | switchSession 先 open 后 shutdown，旧扩展可能追加记录；新 start 也可能追加／注册工具 | 验证磁盘／新 manager 未丢记录、没有旧 thinking 复活，模型／thinking 与原分支一致；无法安全支持时在删除前拒绝 |

这些是破坏性实现的测试／能力门禁，不是要求修改 Pi 或增加恢复接口。若公共方案无法满足，提出具体限制或受控兼容方案再获授权，不能直接修改只读 manager 或已安装 SDK。

## 2. 宿主依据

Pi 路径相对于本机 `.../releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`，升级后重新检查实际行为：

- `dist/core/session-manager.d.ts:199` 附近：扩展获得 ReadonlySessionManager；`getEntries` 的浅复制不授权修改嵌套对象。
- `dist/core/session-manager.js:679–696,747–755`：从文件读入，索引选择最后物理记录作为 leaf；branch 仅是内存指针。
- `dist/core/agent-session-runtime.js:147–163`：same-path switch 无 no-op；目标先 open，再 teardown、createRuntime、fresh withSession。
- `dist/core/agent-session.js:3104–3147`：reload 只重载资源，不重新打开 SessionManager，不能用来刷新已改写文件。
- `dist/core/agent-session.js:3473–3516`：user/custom_message 导航选择 parent；刷新消息／工具，不自动恢复模型和 thinking。
- `dist/core/agent-session.js:1522–1547,1598–1663`：内置 retry、compaction、queued continuation 完成后才 settled；提示不能在每次失败都立即追加。
- `docs/extensions.md:1845`：appendEntry + registerEntryRenderer 可持久显示 custom entry，不进入模型上下文。
- `dist/core/extensions/runner.js:878–913` 的 message_end replacement 是插件 1 的候选，不在插件 2 使用。

此前研究确认 command ctx 缺 retry/continue，但新范围完全不需要此能力，因此不再作为本任务阻塞。

## 3. 文件与所有者

预计产品文件（尚未创建）：

| 文件 | 职责 |
| --- | --- |
| `extensions/clear-thinking.ts` | 薄入口，由现有 extensions/*.ts 声明加载一次 |
| `extensions/clear-thinking/index.ts` | 手动命令和观察事件注册、来源身份、操作协调 |
| `extensions/clear-thinking/scrub.ts` | 严格 JSONL 索引、目标结构变换、预览与数量 |
| `extensions/clear-thinking/store.ts` | file snapshot/hash、临时文件、原子提交与结果状态 |
| `extensions/clear-thinking/session.ts` | 公开同路径重载、原分支 checkpoint／模型设置校验与 fresh ctx 协调 |
| `extensions/clear-thinking/matcher.ts` | 对 errorMessage 只读匹配，返回分类／规则 |
| `extensions/clear-thinking/notices.ts` | 警告与完成 entry、去重、英文 renderer |
| `extensions/clear-thinking/__tests__/*.test.ts` | 纯逻辑、事务、交互、提示与真实宿主测试 |
| `scripts/pi-manifest.test.mjs` | 单入口、不独立载入 helpers、无 config 同步 |
| `README.md`、`docs/extensions/clear-thinking.md` | 用户功能、命令、不可逆与兼容限制 |

复用 `extensions/shared/interaction/dialog.ts` 的 createDialogOwner；单步确认也受同一来源／取消机制保护。不改 Session Name 或共享 dialog 实现，不创建 config.ts、recovery.ts、clear-thinking.json，不引入新依赖，不覆盖 Widget/Footer/fetch。

## 4. 纯清理与统计

### 目标

1. `message` + assistant：定位 message.content 数组。
2. `context_edit` + targetId 指向 assistant：定位非 null replacement.content。
3. 在两处删除 `type: thinking` 数组元素，redacted payload 和 thinkingSignature 随块删除。
4. 对 `type: toolCall` 元素删除自身 thoughtSignature，不修改其他属性。

不递归扫 arguments、custom.data、toolResult、用户消息、未知扩展记录或 compaction.details。保留 textSignature，因为既可能是 OpenAI 文本引用也可能是 Gemini 文本 part 元数据；不声称清除了所有协议签名。不能把用户正文中引用的思考当结构化块删除。

不删除原消息 entry，即使 content 变空也保留树节点。供应商转换器可能省略空助手输入，但不能为此删掉整个历史节点。保留 header、顺序、ID/parentId、标题、标签、usage、错误、模型/思考记录和未知字段。

严格逐行验证，不容错吞掉坏行再覆写；损坏行、重复 ID、无法定位的 context_edit、版本／形状不支持时拒绝。对于修改行里的未知大整数／工具参数，采用保真处理或明确拒绝，不能让 JSON.parse/stringify 静默舍入；未修改的行保留原始 bytes。stage 1 测试确定具体保真实现，不先建通用 JSON 编辑框架。

### 预览

绑定 `{sessionId, sessionFile, managerIdentity, leafId, fileIdentity, sha256}`，统计 thinkingBlocks、其子集 redactedBlocks、toolCallSignatures、affectedEntries 与分支 terminal leaf 数。只有工具签名也可清理；没有两类目标才 no-op。字节量若展示须区分结构载荷删除量与文件实际缩小，不夸大。

同一 preview 用于确认与提交。确认后 source/file/leaf/hash 变化立即拒绝，不能静默重算扩大范围。新增本插件 checkpoint 不属于未确认的外部变化，须单独验证它正是本次操作、parent 是原 anchor，并将其纳入事务的预期状态。

## 5. 手动事务与公开重载候选

```text
command -> source/capability preflight -> idle -> preview -> confirm
        -> revalidate -> checkpoint/commit -> same-path switch -> verify -> result
```

- 命令仅接受空参数；config、force、任意 internal 参数拒绝，无 LLM 工具。
- 在预检阶段确认当前已存在 regular file、可读和 schema 支持，拒绝 symlink。保存来源对象/session/path/leaf；waitForIdle 后、confirm 后及每次 await 后检查 identity。
- 新命令替换旧 dialog；tree/fork/switch/shutdown、回复开始等取消旧操作。before_switch 可被取消，不等于当前 activation 永久退出。
- 首选研究公开 checkpoint：在用户确认后，通过 pi.appendEntry 追加只含 operation ID、anchor 和数量的 custom entry，使其成为原活动 leaf 的后代和最新物理记录。该记录无思考正文、不进入模型输入。若其他事件同步重入追加或 changed source，不能猜测仍拥有最后 leaf。
- 对包含本插件受控 checkpoint 的最新快照清理，写同目录 owned 临时文件（exclusive create、限制权限、只有清理后内容），flush/close、final check 后同步 rename。原文不写备份。checkpoint 追加后提交失败可能留下无删除的操作记录，必须准确报错，不能称为取消零副作用或删除成功。
- checkpoint 方案需验证 H1/H2；若无需 checkpoint 且安全公开 navigation 能恢复，优先较小实现。不为凑所有 leaf 支持访问私有方法。
- same-path switch 使用原 session path；后续动作只用 fresh withSession ctx，不能调用捕获的旧 pi/ctx/manager。原实例只携带无敏感数据的操作描述。
- 新 session_start 实例恢复 operation ID 的 owner，比较磁盘与 manager 的记录集合、原 branch anchor、清理范围、模型与 thinking。shutdown/start 增加的未知数据不得被回写掉；不支持的情况明确拒绝或报告 post-commit failure。
- 结果 entry 沿原 branch 后代追加。手动操作整个流程不发模型请求，原错误消息保留，不自动继续对话。

本进程 lock 仅约束本插件。hash/inode 检查可发现竞争，但不能保证任意跨进程 writer 在最后检查和 rename 间不写，故明确不支持多进程同时写同一 session。临时清理只删本次 owned 路径。

### 失败状态

| 状态 | 行为 |
| --- | --- |
| 不支持／无文件／no-op／确认取消 | 不追加 checkpoint、不替换、不发模型请求 |
| stale preview | 原文不删除，要求重新执行 |
| checkpoint 后、rename 前失败 | 原思考仍在；仅可能留下 owned 操作记录，报告 failed-before-commit |
| rename 成功、switch 被取消／失败 | 磁盘已清理、运行时可能旧，英文明确说明，提示重新打开，绝不恢复原文 |
| replacement 后分支／记录校验失败 | 报告清理已完成但 refresh 不完整，不误报全成功 |
| 提示 renderer／append 失败 | 错误保留，fallback notify；不触发清理或新请求 |

不要承诺安全擦除任意扩展缓存／外部副本，不通过 reload() 伪装 runtime refresh。

## 6. 只读错误匹配与提示

PRD R4 是白名单：思考签名无效、明确字段缺失／类型错误、Gemini thought signature invalid/corrupted、encrypted content verification/decrypt failure、thinking/redacted_thinking cannot be modified。

- 原 errorMessage 不修改，纯字符串归一化；先识别明确标识，再处理驼峰／下划线，不能把标识归一化丢掉。
- 不要求整串 JSON.parse，兼容 SDK 前缀和错误信封；归一化 JSON 转义、反引号和空白。
- 失败词与签名／密文对象须在同片段、最多 256 个归一化字符范围内直接关联；invalid_request_error 不是签名失败词。
- auth 排除限定与对应 signature 相关，避免另一个无关字段误排真实错误；泛 signature、缺 reasoning_content、passback、单独空内容／顺序错误不匹配。
- 不采用 sub2api 泛 signature 匹配，不增加用户正则／配置，不以 HTTP 状态码 gate。

提示流程：

```text
message_end(error) -> candidate(sourceEntryId, session/path/branch)
后续成功 / abort / 新来源 / 切换 -> cancel
agent_settled(最终仍匹配) -> append one hint -> done
```

message_end 只有 observer，不返回 message replacement。由于此时消息可能尚未持久化，sourceEntryId 的最终定位在同步后的 branch 中完成，优先可用的官方 entry identity，不凭错误文本猜测多条相同响应。候选保留引用仅到 settled；不长期缓存完整消息。

在 settled 同步核实最后失败消息、session/path/branch 和来源仍一致；内置 retry 成功或 queued 新输入已覆盖旧错误时不提示。无需发 command handoff，无 continue:true，无恢复 quota。

`preset.clear-thinking.hint.v1` custom entry 存 `{sourceEntryId, kind}`；当前分支相同 sourceEntryId 已有 hint 则不重复。session_start 只恢复去重状态、不主动扫描历史错误产生新提示；换会话清候选。entryRenderer 生成英文指令和说明，不保存原始错误／signature／thinking。

提示可在没有清理目标时生成，不额外读完整文件；错误可能来自未存储的协议元数据，用户执行命令后可得到 Nothing to clear。只提醒“可尝试”，不保证恢复。无法 append／显示时 fallback notify，不发请求、不改错误。不引入 reminder switch。

## 7. 证据与独立性

- LiteLLM revision `a04c548dfca2541434373fa394324f66d65ea52a`：`litellm/llms/anthropic/common_utils.py:2250,2361` 与 `base_llm/anthropic_messages/transformation.py:250`；Gemini `rejected_thought_signature_retry.py:22,62,82`、`factory.py:1398`、对应测试 `:144`。匹配可参考，删除／重试和占位符流程不照搬。https://github.com/BerriAI/litellm/tree/a04c548dfca2541434373fa394324f66d65ea52a
- Sub2API revision `667902572f6d8a064dd29cbdd05609acc549f7d6`：`backend/internal/service/thinking_protocol.go`、`gateway_upstream_response.go:110,172`、`gateway_request.go:842`、`openai_gateway_passthrough.go:849`、`openai_gateway_forward.go:1158`、`gemini_native_signature_cleaner.go`、`openai_gateway_gemini_thought_signature.go:39`、`gemini_same_account_retries_test.go:53`。其 thinking 转 text、宽松 signature、协议前缀和降级／重发均不在本插件范围。https://github.com/Wei-Shaw/sub2api/tree/667902572f6d8a064dd29cbdd05609acc549f7d6
- 思考块不可修改报错：https://github.com/anthropics/claude-code/issues/69926 ，同类 #10199、#63335；官方仓库的用户报告，不是固定格式保证。
- DeepSeek：https://api-docs.deepseek.com/guides/thinking_mode ，可能要求历史 reasoning_content 回传。Google：https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures ，当前 turn 工具签名可能必需；Pi `pi-ai/dist/api/google-shared.js:271` 缺签名直接省略。用户接受全部清理、无占位符、无真实接口验证，不保证续聊成功。
- Pi `pi-ai/dist/api/openai-completions.js:985`、`utils/error-body.js:17,139` 将部分 SDK 错误正文格式化入 errorMessage；插件 2 只读这些结果，格式适配归插件 1。后续插件是否安装不影响本插件基本功能。

既有临时 clone `/tmp/clear-thinking-litellm.tq5imj/{litellm,sub2api}` 不作为永久依赖。此前 search／旧官方 URL 有失败，采用成功读到的源码和现行文档；这些只读来源不是产品运行验证。

## 8. 收敛与检查

产品范围已明确，无自动清理、重发或 config 待决项。用户已批准开工；先验证 H1/H2，再实现公开手动事务。主会话实施、独立 trellis-check 审查破坏性操作；当前实际进展与命令记录见 [implement.md](implement.md)。
