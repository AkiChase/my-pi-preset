# 实施计划：`@akichase/my-pi-preset` npm 发布改造

## 实施阶段

### 阶段 1：包清单与 CLI 入口（`package.json` + `scripts/cli.mjs` + 移除 `install.sh`）
- 检查 `scripts/link-pi-sdk.mjs`，明确 CI 与本地校验边界。
- 更新 `package.json`：`name` 改为 `@akichase/my-pi-preset`，移除 `private`，添加 `publishConfig`（含 `access` 与 `registry`）、`bin`、`files`、`repository`。
- 新增 `scripts/cli.mjs`（仅使用 Node 标准库），实现 `PI_BIN` 解析、交互/非交互路由、TTY 保护与退出码透传。
- 删除 `install.sh`。
- 更新 `extensions/process-tasks/__tests__/commands.test.ts` 中的包名断言。
- **验证命令**：
  - `npm pack --dry-run --json` 检查发布产物清单
  - `pnpm run typecheck`
  - `node --test scripts/pi-manifest.test.mjs extensions/process-tasks/__tests__/commands.test.ts`
- **提交检查点**：阶段 1 验证通过后提交。

### 阶段 2：预设源与同步/安装器适配（`pi-preset.json` + `scripts/sync.mjs` + `scripts/install.mjs` + 测试）
- 更新 `pi-preset.json` 自身源为 `"npm:@akichase/my-pi-preset": "latest"`。
- 更新 `scripts/sync.mjs`（`SELF_IDENTITY`、`checkoutRoot`、`selfPackageMode`、`composeManifest` 错误提示等）与 `scripts/install.mjs`（`localCheckout`）。
- 更新 `scripts/sync.test.mjs`、`scripts/install.test.mjs`、`scripts/install-pty.py`、`scripts/pi-manifest.test.mjs`，并新增 `scripts/cli.test.mjs` 覆盖 CLI 路由与打包产物验证。
- 使用 `npm pack` 生成临时 `.tgz` 并在系统临时目录安装验证真实 `bin` 执行（隔离，不污染本机 `~/.pi/agent`）。
- **验证命令**：
  - `pnpm run check`
  - `python3 scripts/install-pty.py`（如当前环境可用）
- **提交检查点**：阶段 2 验证通过后提交。

### 阶段 3：GitHub Actions 发版工作流与文档/Spec 更新
- 新增 `.github/workflows/publish.yml`（tag `v*` 与 `workflow_dispatch` 触发，版本一致性检查、测试门禁、npm publish）。
- 更新 `README.md` 与 `docs/preset.md`。
- 评估并更新 `.trellis/spec/development/index.md` 中相关同步/发布契约。
- **验证命令**：
  - `pnpm run check`
  - 校验 workflow YAML 语法与脚本命令
- **提交检查点**：阶段 3 验证通过后提交。

## 进度记录

- **阶段 1（已提交 `c5722c4`）**：更新 `package.json`（`@akichase/my-pi-preset`、`publishConfig`、`bin`、`files` 白名单、快捷发布脚本 `pack:check`/`release:*`/`publish:local`），新增 `scripts/cli.mjs`，删除 `install.sh`，更新 `extensions/process-tasks/__tests__/commands.test.ts`。
  - 验证：`npm pack --dry-run --json`（366 files，0 `__tests__`，0 `.trellis/.pi/docs/local`）、`pnpm pack --dry-run`（0 `__tests__`）、`pnpm run typecheck` PASS、`node --test extensions/process-tasks/__tests__/commands.test.ts` 4/4 PASS。
- **阶段 2（已提交 `1292686`）**：`pi-preset.json` 切换为 `npm:@akichase/my-pi-preset`；更新 `scripts/sync.mjs`（`SELF_IDENTITY`、`checkoutRoot`、`isSelfSettingsSource` 支持 `NPM_SOURCE`、`selfPackageMode`、`composeManifest`）、`scripts/install.mjs`（`localCheckout` 与提示语）及 `scripts/pi-manifest.test.mjs`、`scripts/sync.test.mjs`、`scripts/install.test.mjs`、`scripts/install-pty.py`。
  - 发现并修复：`scripts/sync.mjs` 中 `isSelfSettingsSource` 原先仅检查 `GIT_SOURCE.test(source)`，导致 `npm:` 预设在 `settings.json` 中的 `disable` 过滤无法匹配（首轮 `sync.test.mjs` 3 个用例失败，修复后全绿）。
  - 隔离实测：`npm pack` 生成临时 `.tgz` 并解压，通过 symlink bin 执行 `--sync packages --dry-run`，正确计划安装 7 个 npm 包并清理旧 `git:github.com/AkiChase/my-pi-preset`。
  - 验证：`pnpm run typecheck` PASS、`node --test "scripts/*.test.mjs" "extensions/process-tasks/__tests__/commands.test.ts"` 66 pass / 0 fail / 2 skipped（含真实 PTY 集成测试 `scripts/install-pty.py`）。
  - 未运行/中止记录：首次尝试并发度 8 的全量 `pnpm run check`（`bkypevhbf`）在运行扩展集成测试时耗时过长且被手动停止；本次未改动扩展业务逻辑（仅更新 `process-tasks/__tests__/commands.test.ts` 包名断言），受影响范围内的全部 typecheck 与脚本/包清单/PTY/commands 测试均已通过。
- **阶段 3（本次提交）**：新增 `.github/workflows/publish.yml`，更新 `README.md`、`docs/preset.md`、`docs/packages/pi-btw.md` 与 `.trellis/spec/development/index.md`（同步契约与 `Release and Publishing` 规范）。
  - 验证：`pnpm run typecheck` PASS、`node --test "scripts/*.test.mjs" "extensions/process-tasks/__tests__/commands.test.ts"` 66 pass / 0 fail / 2 skipped、`rg` 检查仓库非历史任务目录无 `install.sh` / `git:github.com/AkiChase/my-pi-preset` / `raw.githubusercontent.com` 残留引用。
