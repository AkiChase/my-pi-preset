# Request Tailor 实施计划

## Stage 1: 规则引擎与配置校验

- [x] 实现严格配置 schema、错误定位和全局配置读取。
- [x] 实现安全 JSON 路径、条件求值和全部首版操作。
- [x] 添加配置、路径、引擎单元测试，覆盖顺序执行、原子输入、类型不符、危险路径、非法正则、provider/model 正则和请求头大小写。
- [x] 检查：`node --test extensions/request-tailor/__tests__/config.test.ts extensions/request-tailor/__tests__/path.test.ts extensions/request-tailor/__tests__/engine.test.ts`（13/13 PASS）。
- [x] 检查：`node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`（PASS）；`git diff --check`（PASS）。
- [x] 检查点：提交规则引擎与测试，不包含尚未完成的 hook 集成。

首轮测试发现数组追加路径创建、`keep_origin` 编译字段和字符串前置支持三处缺陷；修复后上述测试与类型检查全部通过。

## Stage 2: Provider hook 集成与用户文档

- [x] 实现 `extensions/request-tailor.ts` 和 body/headers 两个 hook。
- [x] 使用真实 Pi Anthropic `onPayload` 离线捕获验证 adaptive thinking 示例，并验证非匹配请求不变。
- [x] 验证无配置、重复 beta、已有 header 保留、加载错误和实际 SDK 扩展加载。
- [x] 新增 `docs/extensions/request-tailor.md`，更新 `docs/index.md`、`README.md`。
- [x] 检查：`node --test extensions/request-tailor/__tests__/*.test.ts`（18/18 PASS）；`node --test scripts/pi-manifest.test.mjs`（11/11 PASS）；`git diff --check`（PASS）。
- [x] 检查：隔离 Agent 目录并显式设置 `PI_SDK_DIR` 后执行 `pnpm check`，typecheck PASS，完整测试 2038/2038 PASS。
- [x] 检查点：提交 hook、文档和集成测试。

首次 `pnpm check` 因隔离环境覆盖 `PI_CODING_AGENT_DIR` 导致 SDK 链接脚本找不到安装而中止（exit 1，未运行测试）；设置 `PI_SDK_DIR` 后重跑通过。集成测试还发现 body `append` 缺失路径未创建数组，导致 `betas` 未进入最终 header；修复并新增回归后通过。未执行线上 Claude 请求。

最终自审补充了 `all`/`any` 互斥和 regex 仅匹配字符串的校验。自审修复后重新执行完整隔离 `pnpm check`：typecheck PASS，2038/2038 测试 PASS；Markdown 本地链接检查 PASS。无需新增项目 spec：本次契约已由用户文档和任务设计覆盖，未改变既有跨模块规范。

`task.py validate` 返回 exit 1，仅报告未使用的 `implement.jsonl` / `check.jsonl` 为空；本任务由主会话直接实施和自审，启动时已显式使用 `--allow-empty-context`，未将其描述为完整 validate 成功。

## Stage 3: 预设同步默认配置

- [x] 新增根目录 `request-tailor.json`，在 `pi-preset.json.files` 中声明同一 `rules` 数组。
- [x] 默认规则省略 provider，仅匹配 `^claude-`；配置解析支持 `{ "rules": [...] }`。
- [x] 更新用户文档和同步范围说明，增加随附配置与预设声明一致性的回归测试。
- [x] 检查：Request Tailor 与 manifest 聚焦测试 30/30 PASS；完整隔离 `pnpm check` typecheck PASS、2039/2039 测试 PASS；`git diff --check` PASS。
- [x] 检查点：提交同步配置、兼容调整和文档。

未执行个人安装或真实预设同步；同步声明通过现有同步引擎的完整测试覆盖。

## Final Review

- [x] 自审规则语法、路径安全、无部分发布、provider/model 匹配及文档示例一致性。
- [x] 核对 staged/unstaged/untracked 文件和最终 diff，保留无关改动。
- [x] 按项目规范记录实际命令、结果和未执行限制。

## Constraints

- 不安装依赖，不修改用户个人配置，不推送，不归档任务。
- 原始测试输出放在仓库外的自建临时目录。
- 主会话直接实施和自审；不预先安排子 Agent。
