# 实施计划：Clear Thinking（插件 2）

## 1. 当前范围与授权

用户已批准本任务开工。产品范围仅为手动永久清理与最终签名错误提示；自动清理、自动重发、config 面板／开关、SSE 或消息标准化已移出本任务。插件 1 留在 [Provider Error Normalize](../12-03-provider-error-normalize/prd.md) 后续展开。

[PRD](prd.md) 的 R1–R5 与 AC1–AC8、[设计](design.md) 的 H1/H2 对应当前目标。先在隔离临时环境验证 H1/H2，随后按当前批准范围实施和独立审查。没有个人会话清理或已安装 Pi 修改授权。

## 2. Executor 与阶段规则

- 主会话直接实施，implement.jsonl 故意为空；阶段 1 和 2 涉及破坏性数据操作，由 trellis-check 独立审查。check.jsonl 包含 6 条真实规范引用，不用实现角色也不能省略规范读取。
- stage 0 是设计／可行性验证前置；实际 fixture 执行须在实现批准的隔离验证范围内，不在本轮个人 Pi 会话上试验。
- 实现批准后才 start，允许 unused implement manifest 空的 `--allow-empty-context` 不绕过 H1/H2、审查上下文和批准。
- 每阶段实施→检查→独立审查→主会话提交，再进下一阶段。实现批准含项目流程的 scoped local commits，不含 push、历史重写、归档、个人同步／安装。
- 不修改共享 dialog、Session Name、SSE Normalize、Response Trace、Cache Panel 或 SDK；如范围需扩大先重新审阅。
- raw 日志、fixture sessions/config/HOME/cwd 仅在 owned repository-external mktemp 目录；不读取个人凭据／会话，不自动 install 依赖。

## 3. 阶段 0：手动重载方案核实

- [ ] 以原 branch anchor 为核心，验证同路径 switch 真正重读磁盘，公开 checkpoint／导航能覆盖各 leaf 类型而不选错分支。
- [ ] 验证 checkpoint 是正常追加的原分支后代，无模型输入；不改旧节点、不访问只读 manager 私有状态。
- [ ] 验证 switch 的 open→shutdown→start 时序，旧／新扩展追加记录不被丢失，磁盘与新 manager 一致，旧 thinking 不复活。
- [ ] 明确不支持环境的前置拒绝、提交后 replacement 被取消／失败时真实提示，不把 failed refresh 当成功。
- [ ] 固化最小可行公开方案后最终审阅；如需要非公开兼容入口另行授权，不修改已安装 Pi。

## 4. 阶段 1：纯清理、文件事务与错误匹配

预计：scrub.ts、store.ts、matcher.ts、对应测试；暂不创建可执行命令入口。

- [ ] 严格 JSONL／全树索引，定位助手 content 和助手 context_edit，移除 thinking 与 toolCall.thoughtSignature。
- [ ] 思考／工具签名／受影响记录／分支数量统一预览；只有工具签名可清理，没有目标 no-op。
- [ ] 未修改行原 bytes 保留，修改行的未知字段／大整数／工具参数保真或明确拒绝，关联和顺序不变。
- [ ] 当前文件身份/hash 校验、同目录受控临时文件、flush/close、final check/rename、权限与 owned cleanup；明确不可逆分界。
- [ ] R4 每一白名单与排除案例、驼峰／JSON 转义／SDK wrapper、invalid_request_error 不误匹配；只读错误，不返回替换消息。

检查：focused natural-exit、typecheck、独立 review；验证后 checkpoint：`feat(clear-thinking): add safe scrub and signature matching primitives`。

## 5. 阶段 2：手动命令、同会话刷新与提示

预计：薄入口、index.ts、session.ts、notices.ts、command/lifecycle/notice/loading/sdk-runtime 测试、manifest 测试、README 和 docs/extensions/clear-thinking.md。

- [ ] 单次注册 `/clear-thinking`，参数/config/force 拒绝，不注册模型工具，不创建 clear-thinking.json。
- [ ] createDialogOwner 的来源检查和默认取消，能力预检、waitForIdle、preview、confirm、revalidate，无 UI 不绕过确认。
- [ ] H1/H2 已核实的公开手动提交／重载方案；checkpoint 追加失败／清理失败／replacement 失败分别报告，fresh instance 校验与完成记录。
- [ ] 观察失败 errorMessage，不改 stopReason、原错误、retry 设置，不包 fetch。
- [ ] message_end candidate → settled 最终错误校验；成功、abort、切换、queued 新请求覆盖取消；同 sourceEntryId 去重，reload/resume 不重放历史错误。
- [ ] appendEntry+registerEntryRenderer 持久英文提示／结果，不进入模型输入，明确需用户手动 `/clear-thinking` 和确认；无目标也可提示但实际命令 no-op。
- [ ] 清理和提示均不发模型请求、不执行工具、不补占位符；失败只 fallback notify，不触发模型。
- [ ] 单入口发现与用户 docs 同阶段交付；说明全部分支、不可逆、不补占位符、兼容与多进程同写限制，不写内部测试教程或旧配置迁移。

检查：shared dialog、focused 自然退出、真实宿主 loader/reload 负对照/same-path switch/branch/hints、manifest、typecheck、独立 review、pnpm check。验证后 checkpoint：`feat(clear-thinking): add confirmed cleanup and signature error hints`。

## 6. 验证矩阵

| 层 | 核心场景 | AC |
| --- | --- | --- |
| 数据／不变性 | 多分支、压缩前、context_edit、redacted、tool-only signatures、空助手、未知记录、图片、大整数；ID/parentId/顺序/正文/参数/结果/usage/error/textSignature 保留 | AC2、AC3 |
| 文件 | no-op 零写入、stale hash/inode、symlink/目录/缺文件/坏行、临时写/flush/rename 失败、权限、owned cleanup、checkpoint 与提交后失败 | AC3、AC4 |
| 手动交互 | 数量、all branches、默认取消、无 UI、未知参数/config 拒绝、重复命令、切换/导航/回复开始、同步 reentry | AC1、AC4、AC8 |
| 匹配 | PRD 全部样本/变体/负例、JSON/前缀/换行/驼峰、signature 关联范围、auth/invalid 信封不误匹配，原消息不变 | AC5 |
| 提示 | 最终失败一次、内置重试后成功无提示、abort 无提示、queued 新输入覆盖、session/branch 变化、重载不追溯、无目标仍提示、renderer/append 失败 | AC6 |
| 宿主 | same-path 真正重读、reload 负对照、各 leaf 与 checkpoint、shutdown/start append、fresh manager/context/UI 一致、无原文复活 | AC3、AC4 |
| 零执行副作用 | 手动清理零 provider 调用；提示零新增模型输入/工具/重发；不改 retry/不包 fetch/无占位符/无 config | AC7、AC8 |
| 资源与文档 | 单入口、helpers 不重复注册、不同步个人文件、英文提示、中文用户说明与限制、独立插件组合 | AC1、AC5、AC8 |

## 7. 计划命令（尚未运行）

fixture 文件按下列名称创建，未存在时不能把空 glob 当成功。先创建 owned run_dir，确保已安装 SDK 和现有 Node/pnpm 可用；禁止 cold HOME Corepack bootstrap 或自动 install。

```sh
PI_CODING_AGENT_DIR="$run_dir/agent" node --test \
  extensions/clear-thinking/__tests__/scrub.test.ts \
  extensions/clear-thinking/__tests__/store.test.ts \
  extensions/clear-thinking/__tests__/matcher.test.ts

PI_CODING_AGENT_DIR="$run_dir/agent" node --test \
  extensions/clear-thinking/__tests__/command.test.ts \
  extensions/clear-thinking/__tests__/lifecycle.test.ts \
  extensions/clear-thinking/__tests__/notices.test.ts \
  extensions/clear-thinking/__tests__/loading.test.ts \
  extensions/clear-thinking/__tests__/sdk-runtime.test.ts \
  extensions/shared/interaction/__tests__/dialog.test.ts \
  extensions/shared/interaction/__tests__/sdk-dialog.test.ts \
  scripts/pi-manifest.test.mjs

PI_SDK_DIR="$installed_sdk_parent" PI_CODING_AGENT_DIR="$run_dir/agent" pnpm typecheck
PI_SDK_DIR="$installed_sdk_parent" PI_CODING_AGENT_DIR="$run_dir/agent" pnpm check

git diff --check
```

真实宿主 fixture 使用 offline scripted provider／拒绝网络 fetch，记录 provider 调用数和请求 messages；不在线调用 DeepSeek/Gemini，不重载当前个人会话。全 suite force-exit 不证明生命周期释放，focused tests 必须自然退出。

## 8. 规划检查与证据状态

- 已核实：本会话当前绑定 Clear Thinking，两个任务均为 planning；插件 1 仅创建需求，后续展开。
- 已读规范：development、testing、SDK compatibility、dialog scopes、code reuse 和 cross-layer guides；check.jsonl 6 条引用。
- 既有源码研究：same-path switch 重读、reload 不重读、导航特殊 leaf 行为、registerEntryRenderer 非模型消息；原请求续行缺失不再要求解决。
- 既有 task validate：exit 1，由故意 unused implement.jsonl 为空引起；check manifest 可解析。development/index.md 40761 bytes 超自动注入上限，reviewer 必须分页完整读取，不把注入片段当完整规范。该历史诊断不等于本轮完整校验成功。
- 本轮文档检查 PASS：两个任务共 4 份 Markdown 的本地链接、新文件 whitespace、末尾换行和无 TBD 检查通过；task.json 均可解析且 status=planning；check.jsonl 的 6 条引用真实存在；git diff --check exit 0（untracked 文件另作直接检查）。
- 本轮 task validate 两任务均 exit 1：Clear Thinking 的 unused implement.jsonl 为空，check 6 条通过且大规范注入上限警告仍在；后续任务两个 manifest 故意尚为空。未把这些预期诊断描述为完整验证通过，也未 start 来绕过。
- 当前会话仍绑定插件 2，本轮未修改任何产品文件。
- NOT_RUN：产品代码／测试、宿主 fixture、实际 session 清理、个人配置、安装、start、commit、archive；本轮仅维护规划。

## 9. 下一步门槛

手动事务 H1/H2 明确、隔离检查方案可执行、当前文档获最终实现批准后，才 start 并分阶段实施。保持插件 1 暂缓，不借完善插件 2 顺手实现 SSE 标准化或更改 Pi 的自动重试。

## 10. 实施进展与真实检查

- 用户已批准插件 2 开工；`task.py start ... --allow-empty-context` exit 0，状态 in_progress，unused implement manifest 为空。CLI 记录当前 main 为分支并提示不可对自身 base 发 PR／归档；本轮不切换共享 checkout 分支、不归档。
- 本轮 owned 临时目录：`/tmp/pi-clear-thinking-impl.h8yHu1`，所有 raw 日志／宿主 probe 在此。
- 阶段 1 已写纯 scrub/store/matcher 及 13 项测试；采用 JSON token spans 最小修改，保留所有 retained numeric/string 原 lexeme，不进行有损 JSON 数值往返。
- 第一轮 focused tests exit 1（12 PASS / 1 FAIL）：`invalid_encrypted_content` 归一化后下划线变化使明确错误码漏匹配；修正 pattern 后自然退出 rerun exit 0，13/13 PASS。raw 日志 stage1-tests.log、stage1-tests-rerun.log。
- 第一轮 typecheck exit 1：PI_SDK_DIR 错指向 @earendil-works 子目录，link-sdk 在隔离 agent dir 无法找到 SDK；改为真实已安装 node_modules 根后 rerun exit 0，0 new links，无安装。raw 日志 stage1-typecheck.log、stage1-typecheck-rerun.log。
- 阶段 1 独立审查 `agent_trellis_check_2_31bbd420` 完成：修正 BOM 静默剥离、context_edit 必须指向本分支祖先的可编辑记录、权限／所有者保留、错误词与对象的直接关联。新增回归后 20/20 PASS，自然 exit 0；typecheck exit 0。review1/tests-final2.log、typecheck-final.log 保存审查执行证据。
- 主会话已完整读取审查后的全部实现／测试并重新执行：stage1-reviewed-tests.log 20/20 PASS、stage1-reviewed-typecheck.log exit 0；git diff --check exit 0。阶段 1 已满足独立审查与提交门槛。
- 阶段 0 研究 `agent_trellis_research_1_7c03470f` 完成，host-probes/run-4.log：Pi 1.7.0 12/12 PASS、自然 exit 0、零 provider／fetch 调用。主会话读取 probe 并独立复跑 main-rerun.log，exit 0。覆盖 assistant/user/custom_message/null anchors、session_start 追加、一次／持续 shutdown 追加、shutdown 新 thinking、reload 负对照。
- 有界刷新方案：目标先 open 再 shutdown；首次 fresh ctx 必须比较磁盘与 manager 全部记录。一次性追加允许再进行一次 fresh same-path switch；持续追加只报告磁盘清理已提交但 refresh 不完整，绝不再次 scrub 或丢弃新增 thinking／未知记录。null anchor 检查 checkpoint 祖先链，不要求 leaf 恰等于 checkpoint。阶段 2 尚未实施。
