# 实施计划

批准范围见 `prd.md`，技术设计见 `design.md`。每阶段独立验证并提交，提交信息使用英文。

## 阶段 A · 共享派生与状态栏

新增 `extensions/shared/cache-stats/`：

- `records.ts`：`RequestRecord`、`DeriveConstants`（丢失缓存阈值 2000 / 20%、默认 TTL 300s）。
- `derive.ts`：`deriveRequests(branchEntries)`，从当前分支 assistant 消息派生逐请求记录，含 `prompt`、`hitRate`、`lost`、`deltaPrompt`、`gapMs`、`kind`、`cause`、`between`。
- `format.ts`：`formatTokens`、`formatGap`、`formatHitRate`、`hitRateColor`（从 `extensions/status-bar.ts` 迁移，保持输出不变）。

修改 `extensions/status-bar.ts`：`collectUsage` 改用 `sessionManager.getBranch()`，`latestCacheHitRate` 改用共享派生结果，`formatTokens` / `hitRateColor` 改从共享模块导入。

测试：`extensions/shared/cache-stats/__tests__/derive.test.ts`、`format.test.ts`；`extensions/__tests__/status-bar.test.ts` 补分支隔离用例。

验证：`pnpm run check`（typecheck + 全量测试）。
提交检查点：`feat(cache-stats): derive per-request cache usage from the current branch`

## 阶段 B · 堆叠柱状图

新增 `extensions/shared/cache-stats/chart.ts`：`renderStackedChart(records, options)`，输出等宽行数组，堆叠顺序 read → write → input，图例固定三段并附合计，列宽 2/1 字符自适应，超出宽度只画最近 N 次，失败请求画 `·`，半格用 `▁▂▃▄▅▆▇`。

测试：`extensions/shared/cache-stats/__tests__/chart.test.ts`（固定宽度快照、宽度压缩、图例合计、失败占位、空数据、选中列高亮）。

验证：`pnpm run check`。
提交检查点：`feat(cache-stats): render stacked request chart`

## 阶段 C · `/cache` 面板

新增 `extensions/cache-panel.ts`（单行 re-export）与 `extensions/cache-panel/`：

- `index.ts`：注册 `/cache`，读快照、`runOverlay`、生命周期与关闭语义参照 `extensions/memory/command.ts`。
- `panel.ts`：list / detail 两页，`NativeLayout` + `ScrollView`，`render`/`handleInput` 只读快照。
- `detail.ts`：详情分区构建、原始 entry 格式化 JSON、response-trace 按 `targetEntryId` 关联。

测试：`extensions/cache-panel/__tests__/panel.test.ts`、`detail.test.ts`、`registration.test.ts`。

验证：`pnpm run check`。
提交检查点：`feat(cache-panel): add /cache request inspector`

## 阶段 D · 文档与收尾

- `docs/` 增加用户可见说明（命令、键位、限制），README 插件列表补一行。
- 全量 `pnpm run check`，记录实际命令与结果。

提交检查点：`docs: document /cache request inspector`

## 记录

### 阶段 A（2026-12-02）

- 实施：`trellis-implement`（`mp-chat/step-5-working`）完成首版；子 Agent 自报 focused 22 项通过、isolated `pnpm check` 2054 项通过。
- 主会话审查修正两处推断：上下文编辑检测改为回溯到上一条有效请求（中间夹失败请求时不再漏判）；基准请求写入 1h 缓存时 TTL 取 1 小时。补两个回归用例；设计文档同步修正配色分档描述（80/50，与现状一致）。
- 行为变化：状态栏 `req NN%` 改为取当前分支最后一条**有效**请求的命中率；此前最后一条为失败请求时字段会消失。
- 验证：
  - `node --test extensions/shared/cache-stats/__tests__/*.test.ts extensions/__tests__/status-bar.test.ts` → exit 0，24/24 通过。
  - isolated `PI_SDK_DIR=… PI_CODING_AGENT_DIR=$(mktemp -d) pnpm check` → exit 0，typecheck 通过，2056/2056 通过。

### 阶段 B（2026-12-02）

- 实施：`trellis-implement`（`mp-chat/step-5-working`）完成首版；子 Agent 自报 isolated `pnpm check` 2065 项通过。
- 主会话用真实会话数据渲染发现缺陷：`segmentCells` 的补齐循环把每根柱子填满到图表顶部，且"至少一格"规则把 2–4 token 的 input 画成整行。改为按 1/8 行累计边界逐格取段；更新 3 个基于错误行为的断言，新增"矮柱不被填满"回归用例。
- 验证：`node --test extensions/shared/cache-stats/__tests__/chart.test.ts` → 10/10；isolated `pnpm check` → exit 0，2066/2066。

### 阶段 C（2026-12-02）

- 首版委派给 `trellis-implement`（`mp-chat/step-5-working`），执行约 102 分钟后由用户停止，没有完成报告。保留其 8 个产品/测试文件，主会话接管，不将该运行记为成功。
- 接管时类型检查发现测试/上下文类型错误；测试存在 4 项 detail 失败、3 项 panel 失败，registration 的一项测试打开 overlay 后未关闭便等待结束，造成悬挂。初次诊断尝试使用系统不存在的 `timeout`（exit 127），后改用 Node `--test-timeout` 并保留未过滤输出，测试在约 0.8 秒内完成。
- 主会话修复：详情格式化 JSON 不再压成单行；Token 次级字段正确对齐；统一 CJK 列宽与文本清洗；图表/表头固定、表格单独滚动；最后一条默认选中可见；历史图表窗口跟随选中项且合计保持整个分支；失败行保留序号；刷新失败可重试；session identity 重新检查；关联同一响应节点的全部 Response Trace 记录。
- 独立审查：`trellis-check`（`mp-chat/step-5-working`）只读审查返回 5 个问题。采纳并修复极窄图的窗口/高亮、失败响应仍有用量、provider-only 切换文案、TTL 推断文案；颜色口径按用户确认的 ≥2k 且 ≥20% 双阈值统一文档，未扩大成单一比例阈值。均补回归测试。
- 检查：
  - `node --test --test-timeout=10000 extensions/cache-panel/__tests__/*.test.ts extensions/shared/cache-stats/__tests__/*.test.ts` → exit 0，48/48 通过，约 0.8 秒。
  - `./node_modules/.bin/tsc -p tsconfig.json --noEmit` → exit 0。
  - isolated `PI_SDK_DIR=<已安装 SDK> PI_CODING_AGENT_DIR=<自建临时 agent> pnpm check` → 首次 exit 0，2093/2093；审查修正后再次 exit 0，2096/2096，约 90 秒。两次临时 agent 目录均移除。完整日志保留在本次自建临时目录供核对，不作为长期材料。
- 可视验证：使用实际 CachePanel + 测试 native-layout 边界渲染 100×30 的列表/详情，检查柱图、Token、原始节点与键位布局。未挂载真实 Pi 终端，未自动 reload/安装/push；测试布局不等价于真实终端外观验收。
- 无关并行任务目录 `12-02-clear-session-thinking`、`12-02-response-trace-rules` 保持未暂存。
- 提交前 `git diff --check` 曾因本记录末尾多一个空行返回 exit 2；删除空行后重跑。
- 阶段 C 提交：`780513b`。

### 阶段 D（2026-12-02）

- 新增 `docs/extensions/cache-panel.md`：命令、图表/表格、详情、键位、缓存口径与限制；README、文档导航、Status Bar 文档同步。
- 文档相对文件链接检查 PASS（检查路径存在，未校验锚点）；`git diff --check` PASS。
- 最终 isolated `PI_SDK_DIR=<已安装 SDK> PI_CODING_AGENT_DIR=<本次临时 agent> pnpm check` → exit 0，类型检查通过，2096/2096，约 88 秒。临时 agent 已移除。
- 本任务自建的三次全量日志目录在核对退出码、汇总和复跑关系后清理；没有清理其他会话临时文件或未完成的历史诊断材料。
- 无新增安装、reload、push 或 archive；任务保持 `in_progress` 待用户终端验收。真实 Pi 终端外观仍为 NOT_RUN，源码/测试布局验证不能替代。

### 配色与文案修订（2026-12-02，用户验看真实终端后）

用户反馈：配色刺眼、说明栏推断过度。原因：原实现用 `success` 绿 + `warning` 黄 + `muted` 灰，绿黄相邻在多数终端调色板下饱和度过高；说明栏把“前缀分歧 @N”写成确定的变更位置，缓存读取数无法证明这一点。

- 配色改为语义映射：read → `mdLink`、write → `warning`、input → `muted`、失败 → `dim`、坐标 → `borderMuted`。选中不再给整根柱子换色，只染序号 `▸` 与刻度 `▲`；图例色块改半高块 `▄`。
- 详情页构成条与列表图共用同一映射（`panel.detailPaint`），避免两处配色漂移。
- 文案改为事实陈述：`缓存命中下降 · 无缓存读取 / 读取减少 / 区间内有上下文变更 / 模型变更 / provider 变更 / 超出估计 TTL`，第二行给出比较数字（`上一条 prompt · 本次读取 · 未读回 · 间隔`）。列表短形式同步替换，删除 `前缀分歧 @N`。
- 测试更新：图例字形/文案断言、选中只标刻度（不再期望柱子被染色）、诊断表全部按新文案重写，并新增“比较数字必须出现”的断言。
- 聚焦验证：`node --test --test-timeout=10000 extensions/cache-panel/__tests__/*.test.ts extensions/shared/cache-stats/__tests__/*.test.ts` → 33/33 通过；`tsc --noEmit` 通过。
- 可视验证：用实际 `CachePanel` 渲染 92×26 的列表与详情，确认柱色分层、选中标记、HTTP 关联行（`200 · x-trace-id 38d3b9c3…4953`）与构成条。未在真实 Pi 终端复验。

### 空间利用修订（2026-12-02，tmux 实机验收后）

用户在真实 tmux 中发现两处空间浪费，均已修复：

- 表格：原来每列固定宽度（说明列固定 16 列），空间富余时仍截断成 `模型/provider ...`。改为按内容测量（表头与全部实际值取最大），剩余宽度全部给说明列；只有真正放不下时才丢列，顺序调整为 时间 → 命中 → 间隔 → input → write → read → 说明。
- 图表：原来柱宽固定 2 列，11 次请求只用掉左半屏。改为柱宽随宽度增长（上限 10 列）加 1–2 列间隙，撑满绘图区；请求密集时回落到每请求 1 列。
- 说明文案拆分：`模型/provider 切换` 拆成 `模型变更` / `provider 变更` / `模型与 provider 变更`，`derive` 记录 `switched` 字段，详情页第二行给出变更前后的值。
- 测试更新：图表快照改为新柱宽；选中标记断言允许序号与标记间空格；窄宽度用例改用真正放不下的宽度，并新增"仍有余量时说明列不被截断"的断言；新增 switched 三种取值断言。
- 验证方式（重要）：真实 tmux 里加载的是 `~/.pi/agent/git/github.com/AkiChase/my-pi-preset` 的安装副本，不随工作区改动更新。本次临时把 5 个改动文件复制进该副本验收（120 / 84 / 60 列），验收后 `git checkout -- extensions` 还原，副本回到 223fb31 干净状态。
- tmux 验收结论：120 列下 11 根柱宽 9 列铺满；84 列柱宽 6 列铺满；60 列窗口收到 #1–#10 且顶部提示窗口范围；表格说明列随宽度伸缩、无提前截断；详情页 HTTP 行、构成条、区间事件正常。图例取色为 truecolor rgb(105,173,208) 蓝 / rgb(205,154,34) 琥珀 / rgb(157,165,169) 灰。
