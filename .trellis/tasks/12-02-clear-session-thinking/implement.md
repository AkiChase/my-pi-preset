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

## 7. 最初规划的命令（实际执行结果见第 10–11 节）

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

## 8. 规划阶段历史检查与证据状态

- 已核实：本会话当前绑定 Clear Thinking，两个任务均为 planning；插件 1 仅创建需求，后续展开。
- 已读规范：development、testing、SDK compatibility、dialog scopes、code reuse 和 cross-layer guides；check.jsonl 6 条引用。
- 既有源码研究：same-path switch 重读、reload 不重读、导航特殊 leaf 行为、registerEntryRenderer 非模型消息；原请求续行缺失不再要求解决。
- 既有 task validate：exit 1，由故意 unused implement.jsonl 为空引起；check manifest 可解析。development/index.md 40761 bytes 超自动注入上限，reviewer 必须分页完整读取，不把注入片段当完整规范。该历史诊断不等于本轮完整校验成功。
- 本轮文档检查 PASS：两个任务共 4 份 Markdown 的本地链接、新文件 whitespace、末尾换行和无 TBD 检查通过；task.json 均可解析且 status=planning；check.jsonl 的 6 条引用真实存在；git diff --check exit 0（untracked 文件另作直接检查）。
- 本轮 task validate 两任务均 exit 1：Clear Thinking 的 unused implement.jsonl 为空，check 6 条通过且大规范注入上限警告仍在；后续任务两个 manifest 故意尚为空。未把这些预期诊断描述为完整验证通过，也未 start 来绕过。
- 当前会话仍绑定插件 2，本轮未修改任何产品文件。
- NOT_RUN：产品代码／测试、宿主 fixture、实际 session 清理、个人配置、安装、start、commit、archive；本轮仅维护规划。

## 9. 规划阶段下一步门槛（现已获实施授权）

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
- 有界刷新方案：目标先 open 再 shutdown；首次 fresh ctx 必须比较磁盘与 manager 全部记录。一次性追加允许再进行一次 fresh same-path switch；持续追加只报告磁盘清理已提交但 refresh 不完整，绝不再次 scrub 或丢弃新增 thinking／未知记录。null anchor 检查 checkpoint 祖先链，不要求 leaf 恰等于 checkpoint。阶段 2 初稿与对应测试已创建，尚未独立审查／提交。
- 阶段 1 scoped commit：`970ce4a feat(clear-thinking): add safe scrub and signature matching primitives`。只提交阶段 1 七个产品／测试文件及当前任务材料；保留两个其他 untracked task，未 push／归档。
- 阶段 2 当前实现：薄入口、命令协调、public fresh session refresh、passive notices，及 command/lifecycle/notices/loading/native SDK confirmation/actual SDK runtime 测试。永久清理严格限制 Pi 1.7.0。已知 branch/model/thinking 不一致写前拒绝；刷新后重核一致，失败不设置模型或改个人配置。
- 实现收敛：checkpoint 仅记录申请范围，不称删除成功。成功用最后一次 fresh ctx.ui.notify，无旧 pi 调用、隐藏命令或 model-visible 完成消息。session_start 只恢复已存在 hint 的去重，不接管清理 owner。README、docs/index 与新中文说明已更新，manifest 回归增加单入口／无 config 检查。
- 新发现：Pi 1.7.0 native confirm 默认第一项 Yes，不满足默认取消。因此用共享 dialog owner 的 public select，`["Cancel", "Clear permanently"]`；真实 native selector 测试覆盖 Enter 默认取消、Esc 取消、主动第二项后删除。design.md 已同步此实际方案。
- 初始 stage2-typecheck-initial.log exit 2：ExtensionAPI.on 是 literal overload，不能把不同事件 union 直接循环传入；改成显式注册。
- stage2-focused-initial.log 35/37 PASS，2 FAIL：测试 host 的 switch 计数藏在 optional-call 参数中，无 shutdown callback 时未递增。修正 fixture（非产品）。新增 branch-selection 预检后的 stage2-integration-initial.log 8/18 PASS，10 FAIL：fixture 原助手 provider 与测试选择 model 不一致，被正确预检拒绝；修正测试元数据后 stage2-integration-rerun.log 18/18 PASS，自然 exit 0。
- stage2-focused-pre-review.log 68/68 PASS，自然 exit 0；包括真实隔离 host 13 个场景、4 个用户触发 scripted provider 请求、0 个意外请求、0 fetch，清理／提醒不追加 provider 请求。raw SDK 证据 `/var/folders/fx/bn7t1rq16xn7_66t233x_s1h0000gn/T/clear-thinking-sdk-PlyrHU`。没有真实 provider 验证。
- 同轮 stage2-typecheck-pre-review.log exit 2：ReadonlySessionManager 不暴露 buildSessionContext 方法；改为已导出的纯 public buildSessionContext(entries, anchor)，不 cast／修改 readonly manager。需再次 typecheck，并等待独立审查后再完整 gate／提交。

## 11. 阶段 2 独立审查与修复

- 第一轮完整仓库 `stage2-full-check.log`：pnpm check exit 0，2138/2138 PASS。仓库 test 使用 --test-force-exit，不把它当生命周期释放证据；focused 与独立 SDK 子进程需自然退出。
- 独立审查 `agent_trellis_check_3_5b332614`：完整阅读所有 required materials、16 个 stage2 文件与相关 owners；68/68 focused 自然 PASS、typecheck exit 0，但实际边界 probe 阻止验收，无代码修改。raw 在 review2/。
- review2/boundary-probe.log 证明 checkpoint append 同步换 inode（即使 bytes 完全相同）仍被接受并删除；main 增加 append 后原 dev/ino/mode/uid/gid 对比，另修正 append 先持久化后抛错的可能 checkpoint 警告。主复跑 stage2-boundary-fix-probe.log：switches=0、thinking=1，拒绝 stale identity；stage2-boundary-fix-focused.log 70/70 PASS、typecheck exit 0。
- review2/prompt-direct.log：实际 SDK prompt + direct runtime switch 能显示完整 committed 错误。review2/prompt-tui.log：实际 native handleResumeSession 捕获校验 rejection 并 process.exit(1)，只显示泛 Failed to resume，尚未到 index catch；这是测试只调用 handler 漏掉的真实阻塞，不能把 prior focused PASS 当验收。
- main 修复：磁盘提交后、switch 前追加 append-only `preset.clear-thinking.committed.v1` 并严格校验保留的已清理 prefix／唯一追加／inode／权限，提前通过 native entry renderer 显示和保存磁盘提交事实。可预期校验失败在最后 fresh callback 内 notify 完整说明，返回显式 outcome；原命令只用 outcome 报普通 extension error，避免 native resume 的 fatal 路径。无 fresh ctx 的真实宿主 createRuntime 失败仍按 SDK 原生策略可能退出；不修改 SDK，此时 committed 记录已显示／持久化。design／用户说明明确此边界。
- 新 sdk-tui-host.mjs 复用现有 SDK fixture（fixture-only 模式不运行原 13 个场景），调用 actual session.prompt + installed InteractiveMode resume/fatal/entry/notification/error methods。sdk-tui.test.ts 覆盖 3 个期望 postcommit failure 不退出、完整警告最后可见、零 provider／fetch；另用 pre-context createRuntime failure 作为明确负对照，原生 host exit 1，但 committed warning 已由 native component 显示且原 JSONL 永久保留。
- `stage2-tui-fix-focused.log`：72/72 PASS，自然 suite exit 0；`stage2-tui-fix-typecheck.log` exit 0。原 SDK 13 场景 exit 0；新增 native 3 场景 exit 0；fatal 子进程 exit 1 是预期负对照，不称自然退出正验证。4 个 scripted 请求都由测试用户 prompt 发起，清理／提醒零额外请求，native 场景 0 provider／fetch。
- 尚未提交阶段 2；需要独立 re-review 实际修复与更新后的完整检查。插件 1 与 response-trace task 保持 untracked、未修改；没有 push、归档、安装、个人会话／配置操作。
- 第二轮独立 re-review `agent_trellis_check_4_46d4aab1`：72/72 focused 自然 PASS、strict typecheck exit 0，但新增 native second-cancel probe 阻止验收。首次 shutdown 一次追加导致第二次 open；第二次 switch 被 veto 后函数尾部抛 cancelled，穿透第一层 withSession，原生 host exit 1，仅泛 Failed to resume。raw review3/second-cancel.{mjs,log,exit}；此前 72 PASS 不覆盖该 nested 状态。
- main 修复：所有 cancelled／缺失 fresh callback 返回明确 failure outcome，不穿透外层 callback、不访问可能失效的上下文；原命令在最外层 native resume 返回后，只凭 outcome 产生完整普通 extension error。补充 unit 第二轮 veto 与 native TUI 第 4 个 expected case（一次 shutdown append + 第二次取消）回归，保留全部追加数据、零多余请求、无误报成功。需重新执行并独立审查。
- 修复后的第一轮 full check（在第二轮取消修复之前）`stage2-full-check-after-fixes.log`：2142/2142 PASS，exit 0；同样不替代自然退出证明。文档链接／代码 whitespace 检查通过，git diff --check 发现 implement.md 额外 EOF 空行，现已移除并需复核。

## 12. 防止重复边界遗漏

### 1. 根因类别

- **B / D / E**：SDK/TUI 跨层错误契约与隐含 append 身份假设；direct handler 验证遗漏真实 wrapper，首次修复又遗漏递归第二轮取消。

### 2. 为什么早期检查不够

1. scrub/store 单元测试正确，但默认受控 append 不会更换 inode；没有为该来源转换专门复核保留身份。
2. direct SDK switch 能返回异常，native resume 却会在外层 catch 前退出；只测 handler 的拒绝无法证明 UI 会展示提交事实。
3. fresh callback 内修复了验证异常，却没有把 callback 外的 nested cancelled 返回统一成 outcome；状态边界覆盖不完整。

### 3. 预防机制

| 优先级 | 机制 | 具体断言 |
| --- | --- | --- |
| P0 | 运行时身份守卫 | checkpoint 前后 dev/ino/mode/uid/gid 与精确 prefix 一致 |
| P0 | 显式状态返回 | expected verification／首轮和递归取消统一返回 failure，不抛给 enclosing native callback |
| P0 | 实际跨层回归 | prompt + native resume/fatal/entry/sink；期望失败不退出，真实 pre-context fatal 单独负对照 |
| P0 | 不可逆提交记录 | switch 前 committed entry 已显示／持久化，不能把磁盘删除说成未发生 |
| P1 | 独立审查 | 每个破坏性阶段与修复重新审查，保留先 FAIL 后 PASS 的日志关系 |

### 4. 系统性边界

仅检查本任务 owner 与真实 SDK 调用链；不借本次修复修改其他插件或安装 SDK。未来同类功能须验证实际 native 包装器与递归状态，不把接口签名或单元 PASS 当宿主行为证明。

### 5. 知识捕捉

- 已把验证过的签名、metadata、失败矩阵、好／坏案例、断言与 wrong/correct 路径写入 `.trellis/spec/development/sdk-compatibility.md` 的新场景，English prose、7 个 code-spec 节；沿用既有 index，不增加重复指南。
- 本任务 design、中文用户说明与可执行测试保持同步；后续 Pi 版本需重验或拒绝永久清理。

## 13. 最终候选检查（等待独立验收）

- 主复跑原失败 native second-cancel probe：`stage2-second-cancel-fix-probe.log` exit 0，显示 committed record、native Resumed status 后完整普通 extension error、returned=true、calls=2、0 fetch/provider；不再 fatal exit。
- `stage2-final-candidate-focused.log`／`stage2-final-candidate-typecheck.log`：73/73 PASS、exit 0（递归取消修复后）。随后加强 committed snapshot 守卫，绑定每次 open 和导航后的最终已清理 raw prefix 与 dev/ino/mode/uid/gid，防止换 header/session ID、改正文、删旧记录或复制换 inode 被 fresh disk/manager 同时接受为成功；不回写外部变化。
- 新回归覆盖 before_switch 更换 session ID、正文和 byte-identical inode；`stage2-final-candidate-focused-rerun.log` 74/74 PASS，自然 exit 0；`stage2-final-candidate-typecheck-rerun.log` exit 0；git diff --check exit 0。
- sdk-tui expected 场景现在为 4 个（新增第二轮取消），均自然 exit 0、0 provider/fetch；原生 pre-context 创建失败仍是明确 exit 1 负对照。设计、spec 的完整 prefix／身份要求已同步，尚待最后独立审查与完整 suite rerun 后提交阶段 2。

## 14. 最后审查：SDK 输入预检阻塞（未验收）

- `agent_trellis_check_5_306647db` 独立审查：74/74 focused 自然 PASS、strict tsc exit 0、diff-check exit 0；6 个 prefix/recursion/navigation/missing-callback probes PASS。原 inode／TUI expected-error／nested-veto 问题均解决。真实 retry 等待与 compaction 边界 probes 也未允许确认／删除。
- 但 `review4/idle-input-preflight-probe.{mjs,log,exit}` 真实 SDK 复现新阻塞：用户输入已提交并在另一 async input handler 中等待；public isIdle=true、hasPendingMessages=false，native navigateTree 拒绝 current response；原清理实现却确认并删除 thinking 2→0、替换 runtime，exit 1，0 provider/fetch。这违反 R3/AC4，不能用常规 suite PASS 掩盖。
- main 最后一次完整 `stage2-full-final-candidate.log` 2144/2144 PASS、exit 0 也是在发现该未覆盖场景前的证据，**不是当前最终验收成功**。文档/spec 链接、EOF/new-file whitespace 和 diff-check 通过。
- 为避免尚未验收的代码被 Local checkout 意外加载后执行删除，main 在已知不安全 Pi 1.7.0 的 command preflight 中暂时 fail-closed，写前直接拒绝；其他未验证版本仍拒绝。没有私有 SDK 字段读取、安装 SDK 修改、隐式 force/config 或阶段 2 commit。正常清理测试目前仍表示目标合约，不把临时禁用后的完整 suite 宣称为通过。
- 公开 signal 也不足：SDK core getSignal 只返回 agent.signal，不表示 input preflight；只读源码不能替代原子安全边界。公开同节点 navigateTree 的拒绝可以发现已有 preflight，但其 async 返回与最终写入之间是否能覆盖新 preflight 尚未证实，不能直接把一次探针通过当完整 R3 保证。
- 用户说明与 SDK spec 已标记永久清理开发中／暂禁用。需要用户决定继续公开边界研究、等 SDK 修复，或明确授权缩小并发兼容保证；在决定与验证前不提交/部署阶段 2。
- fail-closed 后主复跑同一个真实 input-preflight probe：`current-host-fail-closed-probe.log` exit 0，thinking 2→2、confirmations=0、generations=1、0 provider/fetch；已知不安全状态不再删除。`current-host-nondestructive-tests.log` 26/26 自然 PASS（scrub/store/matcher/notices/loading），`current-host-fail-closed-typecheck.log` exit 0、git diff --check exit 0。该检查只证明临时拒绝与非破坏性部分，不宣称完整手动功能验收。

## 15. 用户批准官方 idle 兼容边界（当前范围）

- 用户明确表示“你直接用 waitForIdle 就行了，未来官方如果真碰到这种极少的边界情况会修复的”。依此接受 Pi 1.7.0 未报告极少 async input preflight 的已知兼容限制，不继续额外状态探测或 SDK 修复；该限制不再作为验收阻塞。只用官方 waitForIdle、isIdle、hasPendingMessages，不能宣称完整原子输入准备保证；PRD R3/AC4、design 与 spec 已同步，其余安全与数据保留要求不变。
- 已移除临时 fail-closed 分支，恢复 /clear-thinking。保留验证过 Pi 1.7.0 的持久化版本门禁，未知 SDK 版本仍须重验；不引入配置／force 开关、不修改已安装 SDK。
- 增加真实 SDK 的 accepted-official-idle compatibility 回归：保持一个 public input handler 等待，仅检查 SDK 报告与行为；记录可提前确认这一已接受行为，不假装覆盖该 preflight。SDK 若改善公开 idle，则应延后确认；原始输入是 fixture-handled、0 provider/fetch，不调用私有字段。
- 将 fresh notification sink 失败也转成结构化 failure outcome，交最外层 ordinary extension error 展示，避免穿透 native resume 触发 fatal。新增 unit 与 native 第 5 个 expected failure 回归；仍保留真实 pre-context host fatal exit 1 负对照。
- 其他用户工作已推进 response-trace：当前 HEAD 为 2645f68，阶段 1 970ce4a 保留在历史；未修改／回退其他工作，不再将 970ce4a..HEAD 描述为空或把其他任务仍 untracked 当当前事实。
- 主会话实施、独立角色再按新获准合约审查，完成 focused／typecheck／完整 suite 与文档后立即 scoped commit 阶段 2；当前尚未提交、push 或归档。
- 恢复后的 main gate：`accepted-idle-focused.log` 76/76 PASS，自然 exit 0；`accepted-idle-typecheck.log` exit 0；git diff --check exit 0。包含 actual SDK accepted-input compatibility 和 native 第 5 个 notification-sink failure case，0 多余 provider/fetch。正常完整 suite 与按最新授权的独立审查待执行，不用旧阻塞结论替代当前验收。

## 16. 阶段 2 验证完成与 scoped local commit

- 独立 `agent_trellis_check_6_c0c95f3b` 按最新 PRD R3/AC4／第 15 节 **PASS**，未修改任何文件；完整读取 20 个 stage2 产品／测试／文档文件、task/workflow/6 条 spec refs、相关 stage1/shared/SDK owners。所有原非 scope 阻塞已解决，没有新的验收 blocker。
- review5/ fresh focused 自然 76/76 PASS、direct existing-SDK strict tsc exit 0、6 个 retained-prefix/navigation/首轮与 nested missing-callback probes 6/6 PASS，0 stale reads；真实 SDK retry busy 检查 PASS、不提前确认／删除。
- actual SDK 正场景 13 个、4 个用户发起的 scripted model 请求；native TUI 5 个 expected failure 场景自然 exit 0、0 fatal stops/provider/fetch；真实 pre-context host fatal 单独负对照 exit 1，已显示／持久化 committed record。accepted input-preflight case 可提前确认仅是明确兼容限制，不是完整 quiescence 证明。无 physical terminal 或在线 DeepSeek／Gemini 验证声明。
- main `accepted-idle-full-check.log` pnpm check exit 0，2160/2160 PASS；repo --test-force-exit 只证明回归，生命周期证据仍是 focused／正场景自然退出。main docs/spec local links、task JSON、全部新文件 whitespace／EOF 和 git diff --check PASS；SDK 0 new links／无安装。
- 审查期间其他用户的 response-trace 工作推进 HEAD 至 e197c1a；已保留，不纳入 Clear Thinking scoped diff 或改写历史。当前 stage1 970ce4a 在历史中；第 2 阶段将只提交 Clear Thinking 产品／测试、当前 task/spec、相关 docs 和单入口 manifest 回归，消息 `feat(clear-thinking): add manual cleanup and passive signature hints`。
- 任务保留 in_progress／未归档；插件 1 仍 planning、未实现／未纳入本次 commit。没有 push、部署、个人 session/config/auth 写入或 SDK 修改。
