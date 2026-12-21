# 设计文档：`@akichase/my-pi-preset` npm 发布改造

## 1. 总体架构

采用**单包两用（Pi Package + npm CLI）**模式，不拆分独立 installer 包，确保 `pi-preset.json`、同步脚本与扩展源码版本严格一致：

- **作为 CLI 运行**：用户运行 `npx @akichase/my-pi-preset@latest [args]`（或 `pnpm dlx`），npm/pnpm 执行 `package.json` 中 `bin["my-pi-preset"]` 指向的 `scripts/cli.mjs`。
- **作为 Pi Package 安装**：`pi-preset.json` 声明 `"npm:@akichase/my-pi-preset": "latest"`，由 `pi install npm:@akichase/my-pi-preset` 安装到 `~/.pi/agent/npm` 并按 `package.json` 的 `pi.extensions` 加载内置扩展。

## 2. 关键设计决策

### 2.1 `package.json` 清单与打包白名单

- 字段变更：
  - `"name": "@akichase/my-pi-preset"`
  - 移除 `"private": true`
  - 新增 `"publishConfig": { "access": "public", "registry": "https://registry.npmjs.org/" }`
  - 新增 `"bin": { "my-pi-preset": "scripts/cli.mjs" }`
  - 新增 `"repository"` / `"homepage"`（便于 npm 页面展示与 provenance 校验）
  - 新增 `"files"`：
    ```json
    "files": [
      "extensions",
      "!extensions/**/__tests__",
      "scripts/cli.mjs",
      "scripts/install.mjs",
      "scripts/sync.mjs",
      "pi-preset.json",
      "README.md"
    ]
    ```
    说明：npm 规范下 `"files"` 支持目录 + `!` 排除模式（也需通过 `npm pack --dry-run` 实际验证 npm CLI 对 `!extensions/**/__tests__` 的排除效果；如某版本 npm/pnpm 处理存在差异，可辅以 `.npmignore` 并以 `npm pack --dry-run` 测试锁定）。
- 权限与可执行位：`scripts/cli.mjs` 顶部使用 `#!/usr/bin/env node` 并赋予可执行权限（`chmod +x`）。
- 遵守 `.trellis/spec/development/index.md` 约束：
  - **不添加** `packageManager` 或 `engines.pnpm` 字段（避免 Corepack / pnpm 影响 `pi install`）。
  - `peerDependencies` 保持宿主包为 `"*"`，不将宿主包移入 `dependencies`。

### 2.2 新增 `scripts/cli.mjs`（npm CLI 入口）

职责与原 `install.sh` 对齐，仅依赖 Node.js 标准库：

1. **解析 `PI_BIN`**：
   - 若 `process.env.PI_BIN` 非空，使用该值；
   - 否则检查 `${PI_CODING_AGENT_DIR || ~/.pi/agent}/bin/pi` 是否可执行；
   - 否则在 `PATH` 中查找 `pi`；
   - 未找到时输出明确提示（`Install Pi first: https://pi.dev`）并以退出码 `1` 退出。
   - 将 `PI_BIN` 及其目录前置写入子进程 `env.PATH` 与 `env.PI_BIN`。
2. **确定默认清单路径**：
   - 基于 `realpathSync(fileURLToPath(import.meta.url))` 计算包根目录，默认 manifest 为 `<root>/pi-preset.json`。
3. **路由模式**：
   - **无参数（`argv.length === 0`）**：交互模式。若 `!process.stdin.isTTY || !process.stdout.isTTY`，输出提示（需要交互终端，或传参进入非交互模式）并退出码 `1`；否则调用 `scripts/install.mjs`（`main(["--manifest", defaultManifest])` 或同进程/子进程执行）。
   - **有任意参数（`argv.length > 0`）**：非交互模式。无需 TTY，转发 `["--manifest", defaultManifest, ...argv]` 到 `scripts/sync.mjs`（调用方若传入 `--manifest`，后者覆盖前者，与原 `install.sh` 一致）。
4. **信号与退出码**：透明传递子进程退出码；收到 `SIGINT`/`SIGTERM` 时转发并按惯例返回 130/143。

### 2.3 移除 `install.sh`

- 删除根目录 `install.sh`，统一由 `scripts/cli.mjs` 承担远程（`npx @akichase/my-pi-preset@latest`）和本地（`./scripts/cli.mjs` / `node scripts/cli.mjs`）两类入口。
- `scripts/install.mjs` 文案中原先提示 `./install.sh` 的地方改为 `./scripts/cli.mjs`（或 `node scripts/cli.mjs`）。

### 2.4 `SELF_IDENTITY` 与本地检出识别

- `scripts/sync.mjs`：
  - `SELF_IDENTITY = "npm:@akichase/my-pi-preset"`
  - `checkoutRoot()` 校验 `pkg.name === "@akichase/my-pi-preset"`、`pkg.pi.extensions.includes("extensions/*.ts")`、`.git`、`extensions/`、`scripts/cli.mjs`、`pi-preset.json`。
  - `selfPackageMode()`：错误信息和检查逻辑不再写死 "git source"，改为识别 `identityOf(source) === SELF_IDENTITY`。
  - `buildPackagePlan()`：
    - remote ↔ dev 切换时，若 `selfMode.dev` 为 true，对侧标识是 `SELF_IDENTITY`（`npm:@akichase/my-pi-preset`），会先移除 npm 版再注册本地路径；
    - 若 `selfMode.dev` 为 false，对侧标识是 `identityOf(selfMode.root)`（`local:<root>`），会先移除本地路径再安装 npm 版。
    - 对于历史上安装过 `git:github.com/AkiChase/my-pi-preset` 的旧机器，由于新清单中不再声明该 `git:` 源，常规 `packages` prune 流程会自动将其移除，并安装 `npm:@akichase/my-pi-preset`。
  - `composeManifest()`：错误文案中的预设包标识更新为 `npm:@akichase/my-pi-preset`。
- `scripts/install.mjs`：
  - `localCheckout()` 校验 `pkg.name === "@akichase/my-pi-preset"` 与 `scripts/cli.mjs`（替换原 `install.sh` 检查）。
  - 当通过 `npx @akichase/my-pi-preset@latest` 运行时，脚本位于 npm 缓存目录（无 `.git`），`localCheckout()` 返回 `undefined`，界面自动禁用 `Local checkout` 并提示需在本地仓库中运行。

### 2.5 发布工作流（GitHub Actions + 本地）

- **GitHub Actions（`.github/workflows/publish.yml`）**：
  - 触发条件：推送匹配 `v*` 的 tag，以及 `workflow_dispatch`（手动触发，默认可做 dry-run 开关）。
  - 步骤：
    1. Checkout + Setup Node（24.x）+ Setup pnpm（固定 CI 中安装版本，不写进仓库 `package.json`）
    2. `pnpm install --frozen-lockfile`
    3. 校验 tag 版本与 `package.json` 的 `version` 一致（例如 tag `v0.2.0` 对应 `"version": "0.2.0"`）
    4. 校验打包内容（`npm pack --dry-run` + `scripts/pi-manifest.test.mjs` 等全量测试）
       - 注：CI 环境没有预装本地 `pi` 二进制，需确认哪些测试依赖本机 Pi SDK（`scripts/link-pi-sdk.mjs`）！
       - **重要风险点**：当前 `pnpm run test` 会先运行 `node scripts/link-pi-sdk.mjs`（链接本机 `~/.pi/agent` 里的 Pi SDK）。在干净的 GitHub Actions runner 上没有 `~/.pi/agent`，需要检查 `scripts/link-pi-sdk.mjs` 的行为，决定 CI 中运行哪些检查（例如纯 Node 的 `scripts/*.test.mjs` 和打包校验，或者评估 CI 是否安装 `@earendil-works/pi-coding-agent` 仅用于 typecheck/test）。这一步将在实施前详细核实 `scripts/link-pi-sdk.mjs`。
    5. 执行发布：使用 `npm publish --provenance --access public`（支持 OIDC Trusted Publishing 或 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`），权限声明 `id-token: write` 和 `contents: read`。
- **本地发布**：
  - 支持直接运行 `pnpm publish --access public`（因为 `publishConfig.access` 已设为 `public`，`pnpm publish` 即可）。
  - 添加 `scripts` 辅助命令（如 `"pack:check"` 查看打包清单），避免 `prepublishOnly` 在 CI 无本机 Pi SDK 时意外阻塞。

### 2.6 测试与文档影响

- `scripts/pi-manifest.test.mjs`：
  - 替换 `assert.equal(packageJson.files, undefined)` 为正向断言：校验 `package.json` 的 `name`/`bin`/`publishConfig`/`files` 配置，以及实际 `npm pack --dry-run --json` 产出的文件列表包含关键扩展与内部资源（`extensions/agent-tasks/skills/**`、`extensions/trellis/**`、`scripts/cli.mjs`、`scripts/install.mjs`、`scripts/sync.mjs`、`pi-preset.json`）且不包含测试文件与 `.trellis/`。
- `scripts/sync.test.mjs`、`scripts/install.test.mjs`、`scripts/install-pty.py`：
  - 更新预设包标识从 `git:github.com/AkiChase/my-pi-preset` 为 `npm:@akichase/my-pi-preset`。
  - 补充 `scripts/cli.mjs` 单元测试（PI_BIN 解析、有参/无参路由、无 TTY 拒绝、manifest 覆盖）。
  - 补充旧 `git:github.com/AkiChase/my-pi-preset` 在同步时被清理并安装 `npm:@akichase/my-pi-preset` 的回归用例。
- `extensions/process-tasks/__tests__/commands.test.ts`：
  - 更新正则匹配包名 `@akichase/my-pi-preset`。
- `README.md`、`docs/preset.md`：
  - 推荐命令更新为 `npx @akichase/my-pi-preset@latest`（含 `--dry-run`、`--profile`）。
  - 本地开发说明更新为 `./scripts/cli.mjs`（或 `node scripts/cli.mjs`）。
  - `docs/preset.md` 中禁用内置插件示例改为 `npm:@akichase/my-pi-preset`。
  - 不写历史迁移说明（遵循项目文档约定）。
