# Clear Thinking：手动清理会话思考

> 清理采用官方 `waitForIdle()`；Pi 1.7.0／1.8.0 极少的异步输入预检状态可能未被 idle 报告，这是已接受的兼容限制，详见下文。

`/clear-thinking` 经确认后，永久删除当前 Pi session **全部分支**的结构化思考块与工具调用签名。遇到相关最终失败时，插件只提醒你可以尝试该命令，不会自动删除或重发。

## 命令与确认

```text
/clear-thinking
```

不接受参数，没有 config、force、自动清理开关或模型可调用的工具。

命令用官方 `waitForIdle()` 等待并复核 SDK 的 idle／队列状态，核对磁盘与内存，再展示 session 身份、文件路径、全部分支范围，以及实际思考块数、redacted 标记块数、工具调用签名数和受影响记录数。确认还会说明：不可逆、不留备份，重开会话时若其他扩展追加记录，可能出现删除成功但刷新不完整的情况。

取消确认不写文件、不重载；没有目标内容时显示 `Nothing to clear`，也不会写文件或重载。等待、确认期间切换会话／分支、开始新回复或压缩，会使旧操作失效。文件、模型或分支发生变化时，不会悄悄扩大已确认的删除范围，请重新执行命令。

## 删除与保留

清理扫描整个 JSONL 文件，包含当前分支之外、压缩前的历史：

- 删除助手消息内容数组里的全部 `thinking` 块，块内的 `thinkingSignature` 和隐藏／加密载荷随之删除。
- 删除结构化 `toolCall` 自身的 `thoughtSignature`。
- 同样处理指向本分支助手祖先记录的 `context_edit.replacement.content`。

保留正文、图片、用户消息、工具名称／参数／调用 ID／结果、usage、原始错误、标题、标签、压缩摘要、记录 ID／父子关系、顺序和未知字段。即使清理后助手 content 为空，也不删除原记录或树节点。不把思考转换成正文，不递归清理工具参数或扩展数据中的同名字段，也不删除 `textSignature`。

思考块总数包含隐藏／加密块；`redacted` 子计数只统计明确带 `redacted: true` 的块，不尝试解析不透明签名来推断加密数量。

确认后会沿原活动分支追加一个不含正文的 cleanup checkpoint，再通过同目录、只含清理后数据的临时文件原子替换原 session，保留权限和所有者。checkpoint 只表示申请清理的范围，**不是成功证明**；写入前失败也可能留下它。

磁盘提交后、切换会话前，还会沿 checkpoint 后代持久显示 `Cleanup committed on disk`，并说明刷新失败时运行时可能过期、需要重新打开。这条记录不含思考正文，不进入模型上下文；它只证明磁盘已提交，**不证明运行时刷新成功**。只有磁盘／新内存、checkpoint 祖先链、模型／thinking level 都验证通过，才显示 `Session reloaded` 成功通知。

## 签名错误提醒

仅观察失败助手消息，并等 Pi 完成内置重试、压缩或排队续行后的最终状态。最终错误匹配以下类型时，在对话区持久显示：

```text
Signature-related error detected. Try /clear-thinking (confirmation required).
```

覆盖思考签名无效／缺失／类型错误、Gemini thought signature 损坏、加密思考无法验证／解密／解析，以及 thinking／redacted_thinking 不可修改。普通鉴权签名、缺少 `reasoning_content`、要求原样回传 thinking、网络／限流等错误本身不会触发。

同一失败记录最多提醒一次；中间失败后恢复成功、abort、后续新输入覆盖或切换来源，不提醒。重载不追溯历史错误。提示是 custom entry，不进入模型请求，也不修改原 `errorMessage`、触发清理、重跑工具或自动继续对话。错误可能来自没有保存在 session 中的协议数据，所以有提醒但实际 `Nothing to clear` 是正常情况。

## 宿主与失败边界

永久清理已在 **Pi 1.7.0 和 1.8.0** 验证；其他版本在写入前拒绝，需重新验证其持久化／刷新行为。仅使用官方 `waitForIdle()`、`isIdle()` 与 `hasPendingMessages()`，不读取私有 preflight 计数、不加固定等待，也不修改已安装 SDK。这两个版本都可能把“已提交、仍在异步 input handler 中准备”的输入报告为空闲；此少见情况下重开会话可能中断该输入，不保证覆盖所有输入准备并发场景。需要可确认的 TUI／RPC UI、已有 regular session 文件及 fresh `switchSession` 能力。不支持内存会话、symlink／hard link、BOM、损坏或不支持的 JSONL、缺少末尾换行，或磁盘／内存不一致的 session。

不是用 `/reload` 刷新已改写的文件：它不重新打开 SessionManager。插件通过同路径切换重开原 session，并保持原活动分支。宿主若在 shutdown 时追加一次记录，会最多再重开一次吸收它；持续追加、出现新的 thinking／签名、模型变化、切换取消或失败，则明确报告：

```text
Cleanup committed on disk, but post-commit refresh is incomplete.
```

这表示原范围的磁盘删除已经完成，**不要直接继续使用可能过期的运行时**；请重新打开会话。可预期的刷新校验失败会通过有效的新 UI 上下文报告，不会让原生 TUI 把该校验异常当作致命切换错误。

如果宿主在新上下文建立前就发生真正的会话切换／runtime 创建错误，Pi 的原生 TUI 仍可能终止。插件不修改这一策略；但切换前的 `Cleanup committed on disk` 记录已显示并保存，重新打开后仍可查到。不要把原生的 `Failed to resume session` 理解为磁盘未删除。

插件不恢复已删除原文，也不再清理刷新期间新增的 thinking／未知记录。若失败发生在原子替换之前，原思考不会被删除，但确认后尝试追加的 checkpoint 可能保留，即使 append 最终抛错也不能假定它没写入。

不支持多个进程同时写同一 session。hash／inode 检查能发现已发生的竞争，但不能提供跨进程锁。清理也不等于介质安全擦除，不能保证其他插件缓存、外部备份／导出副本或供应商留存同步删除。

## 兼容性与其他插件

清理过程和提醒本身不发模型请求，不改重试设置、不包装 SSE／fetch、不修改请求 payload，也不创建个人配置文件。错误格式标准化是另一项独立功能；未安装它时本插件仍可直接匹配最终 `errorMessage`。

DeepSeek 等供应商可能要求历史思考回传，Gemini 当前 turn 的工具调用可能要求签名。这里仍按确认范围删除，不补占位符、不自动换模型，也不保证清理后续聊兼容。已做本地隔离 Pi 宿主验证，但未用真实 DeepSeek／Gemini 接口验证续聊。
