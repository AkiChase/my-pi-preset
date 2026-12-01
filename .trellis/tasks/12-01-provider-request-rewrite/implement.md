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

- [ ] 实现 `extensions/request-tailor.ts` 和 body/headers 两个 hook。
- [ ] 使用真实 Pi Anthropic `onPayload` 离线捕获验证 adaptive thinking 示例，并验证非匹配请求不变。
- [ ] 验证无配置、重复 beta、已有 header 保留、加载错误和实际 SDK 扩展加载。
- [ ] 新增 `docs/extensions/request-tailor.md`，更新 `docs/index.md`、`README.md`。
- [ ] 检查：相关测试、`node --test scripts/pi-manifest.test.mjs`、`pnpm typecheck`、完整 `pnpm test`、`git diff --check`。
- [ ] 检查点：提交 hook、文档和集成测试。

## Final Review

- [ ] 自审规则语法、路径安全、无部分发布、provider/model 匹配及文档示例一致性。
- [ ] 核对 staged/unstaged/untracked 文件和最终 diff，保留无关改动。
- [ ] 按项目规范记录实际命令、结果和未执行限制。

## Constraints

- 不安装依赖，不修改用户个人配置，不推送，不归档任务。
- 原始测试输出放在仓库外的自建临时目录。
- 主会话直接实施和自审；不预先安排子 Agent。
