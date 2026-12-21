# 需求文档：将 `@akichase/my-pi-preset` 发布至 npm

## 背景与目标

当前本仓库的远程安装与更新链路全部依赖 GitHub（`raw.githubusercontent.com` 拉取 `install.sh`/`pi-preset.json`/`scripts/*.mjs`，以及 `pi install git:github.com/AkiChase/my-pi-preset`），国内网络访问不稳定。

本任务目标是将本仓库改为通过 npm 发布（包名 `@akichase/my-pi-preset`），让**安装/更新入口**和**预设包源**都支持通过 npm registry（含国内镜像如 npmmirror）完成，移除旧的 `install.sh` 引导脚本，同时保留本地开发调试能力并建立轻量版本号发版流程。

## 范围与功能需求

1. **npm 包发布配置（`package.json`）**
   - 包名改为 `@akichase/my-pi-preset`，移除 `"private": true`，配置 `"publishConfig": { "access": "public" }`。
   - 新增 `"bin"` 入口（例如 `"my-pi-preset": "scripts/cli.mjs"`），支持 `npx @akichase/my-pi-preset@latest` / `pnpm dlx @akichase/my-pi-preset@latest` 直接运行交互式安装器或透传参数执行非交互同步。
   - 明确发布文件范围（`files` 白名单 + 排除 `extensions/**/__tests__`），确保运行所需的 `extensions/`（含内置资源、skills、licenses）、`scripts/cli.mjs`、`scripts/install.mjs`、`scripts/sync.mjs`、`pi-preset.json` 完整入包，同时不打包 `.trellis/`、`.pi/`、`docs/`、`local/` 与测试文件。
   - 保持 `peerDependencies`（Pi 宿主包为 `"*"`）与现有 `dependencies` 符合 Pi package 规范，不引入额外运行时依赖（安装器/同步脚本仍仅使用 Node 标准库）。

2. **CLI 入口替代并移除 `install.sh`**
   - 新增无第三方依赖的 `scripts/cli.mjs` 作为 npm `bin` 入口：解析 `PI_BIN`（优先环境变量，其次 `<agent-dir>/bin/pi`，再回退 `PATH`）、按有无 CLI 参数分流到交互式 `scripts/install.mjs`（校验 TTY）或非交互式 `scripts/sync.mjs`（默认传入包内 `pi-preset.json`，允许调用方 `--manifest` 覆盖），正确透传退出码与信号。
   - 删除根目录 `install.sh`；在本地仓库检出目录中执行 `./scripts/cli.mjs`（或 `node scripts/cli.mjs`）时，保持原有本地开发体验（可选 `Local checkout`）。

3. **预设包源切换为 npm（`pi-preset.json` / `scripts/sync.mjs` / `scripts/install.mjs`）**
   - `pi-preset.json` 中自身条目由 `"git:github.com/AkiChase/my-pi-preset": "latest"` 切换为 `"npm:@akichase/my-pi-preset": "latest"`。
   - `scripts/sync.mjs` 中 `SELF_IDENTITY` 更新为 `"npm:@akichase/my-pi-preset"`；`checkoutRoot()` 与 `scripts/install.mjs` 的 `localCheckout()` 更新包名校验为 `@akichase/my-pi-preset`。
   - 从 `npx` / npm 缓存目录运行时不具备 `.git` 检出目录条件，自动识别为远程预设而非本地检出；从本地 git 仓库运行时仍支持 `Local checkout` / `--dev`，且在 remote 与 dev 切换时先移除对侧源再安装。
   - `profile` 中针对预设本体的对象写法（`{ version?, disable }`）适配 `"npm:@akichase/my-pi-preset"`，同时确认从旧 `git:github.com/AkiChase/my-pi-preset` 升级迁移时能通过 `packages` 同步自动清理旧 git 源并安装新 npm 源。

4. **版本号管理与发布工作流（GitHub Actions + 本地 publish）**
   - 采用标准 SemVer + `npm version <patch|minor|major>` 递增 `package.json` 版本并自动生成 `vX.Y.Z` tag（不引入额外版本管理工具）。
   - 新增 `.github/workflows/publish.yml`：支持推送 `v*` tag（或手动 `workflow_dispatch`）时自动执行校验（校验 tag 与 `package.json` 版本一致、运行测试与打包清单检查）并发布到 npm（支持 npm Trusted Publishing OIDC 或 `NPM_TOKEN`）。
   - 本地支持 `pnpm publish`（`publishConfig` 固定 `access: "public"` 与官方 registry `https://registry.npmjs.org/`，避免日常国内镜像配置影响发包）。

5. **测试、文档与规范同步**
   - 更新受影响测试（`scripts/pi-manifest.test.mjs`、`scripts/sync.test.mjs`、`scripts/install.test.mjs`、`scripts/install-pty.py`、`extensions/process-tasks/__tests__/commands.test.ts`），新增 `scripts/cli.mjs` 及 `npm pack --dry-run` 打包产物校验测试。
   - 更新用户文档 `README.md` 与 `docs/preset.md`，将推荐安装/更新方式改为 `npx @akichase/my-pi-preset@latest`（含非交互与 profile 用法），并更新 profile 禁用内置插件示例为 `npm:@akichase/my-pi-preset`（按项目约定，不写迁移历史）。
   - 评估并同步更新 `.trellis/spec/development/index.md` 中的打包与安装器契约描述。

## 排除项

- 本任务不代用户注册 npm 账号、不执行实际 `npm publish`（首次发布由用户完成 npm 注册与登录/凭证配置后自行触发或另行授权）。
- 不修改各扩展的业务功能逻辑（除因包名变化影响的静态匹配/测试外）。
- 不引入构建/打包工具链（Pi 仍直接加载源码 TypeScript）。

## 验收标准

- `pnpm run check`（`typecheck` + 全部单元与集成测试）全部通过。
- `npm pack --dry-run` 产出的文件列表包含全部运行时必需文件（所有 `extensions/` 源码及内部资源/skills/licenses、`scripts/cli.mjs`、`scripts/install.mjs`、`scripts/sync.mjs`、`pi-preset.json`、`package.json`），且不包含 `.trellis/`、`.pi/`、`docs/`、`local/`、`**/__tests__/**`。
- 在隔离临时目录中安装打包生成的 `.tgz` 并直接执行其 `bin` 入口，验证：
  - 非交互模式（`--dry-run` / `--help`）正常调用 `sync.mjs` 并识别 `npm:@akichase/my-pi-preset`；
  - 交互模式在无 TTY 环境下给出清晰错误并非 0 退出，在 PTY 环境下正常展示向导且 `Local checkout` 标记为不可用。
- 本地仓库运行 `./scripts/cli.mjs`（或 `node scripts/cli.mjs`）与 `--dev` 仍可正常识别本地检出并完成 remote/dev 切换规划；`install.sh` 已移除且无残留引用。
- `.github/workflows/publish.yml` 语法正确、包含版本一致性与发布前测试门禁。
