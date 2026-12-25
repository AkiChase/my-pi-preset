# 适配 Pi 1.11.0 `@` 路径补全 `removedTrigger` 并发布 0.2.4

## 背景与问题

执行 `pnpm run release:patch` 发布 `0.2.4` 时，前置校验 `pnpm run check` 在 `extensions/at-path-completion/__tests__/native-provider.test.ts` 失败（1976/1977 通过，1 个失败）。

根因在于本机链接的 Pi SDK `1.11.0`（`@earendil-works/pi-tui`）变更了 `@` 文件补全的触发器行为：
1. `CombinedAutocompleteProvider` 为 `@` 路径补全项新增 `trigger: "@"`。
2. `Editor.insertCompletion()` 在应用补全结果后会把前导 `@` 从编辑器实际文本中移除，并记入私有字段 `removedTrigger`；后续补全再通过 `completionView()` 临时拼回 `@` 传给 provider。
3. 现有 `extensions/at-path-completion` 假设补全后编辑器实际文本仍以 `@` 开头，导致：
   - `provider.ts` 中 `scheduleSuggestions()` 微任务比对 `editor.getText()` 与 `cursor.col` 时因缺少 `@` 而提前退出，**接受目录后不再自动弹出下一级补全**；
   - `editor.ts` 中在 `removedTrigger` 状态下继续输入 `/`、按 `Tab` 或跟踪 `lease.scheduled` 时，`editor.getLines()` 不含 `@`，无法识别仍处于 `@` 路径补全上下文；
   - `native-provider.test.ts` 仍断言补全后 `editor.getText().startsWith('@')`。

## 目标

1. 使 `extensions/at-path-completion` 完全对齐 Pi 1.11.0 `Editor.insertCompletion` 的 `item.trigger` / `removedTrigger` 契约，恢复接受目录后自动续弹下一级、继续输入 `/`、force-Tab 单目录续弹与 stale 列表刷新能力。
2. 保持与不带 `item.trigger` 的补全项（自定义 provider / 旧行为）一致兼容。
3. 不新增任何私有 SDK 字段访问（继续仅使用既有 `tryTriggerAutocomplete(false)` 能力）。
4. 补齐针对 `trigger: "@"`（Pi 1.11.0+）的自动化回归测试，并在全量检查通过后发布 `0.2.4`。

## 设计要点

1. **在 `Lease` 中维护公开语义推导的 `removedTrigger` 视图**：
   - 在 `provider.ts` 的 `applyCompletion()` 中，根据公开入参 `(lines, line, col, item, prefix)` 与返回值 `result`，按与 `Editor.insertCompletion()` 一致的映射规则推算“移除 `trigger` 后的编辑器文本、光标列与 `removedTrigger` 快照”。
   - `scheduleSuggestions()` 微任务在检查编辑器当前状态时，若编辑器实际文本与光标匹配移除 `trigger` 后的结果，则采用该状态并更新 `lease.removedTrigger` 后触发 `lease.request?.()`；若匹配原始结果（无 `trigger` 移除），则清空 `lease.removedTrigger` 并触发 `lease.request?.()`；否则说明期间发生了其他编辑，丢弃本次续请求。
   - 对非目录补全（如接受文件）同样在匹配实际编辑器文本时维护 `removedTrigger` 追踪，以支持退格回到路径内继续补全。
2. **`editor.ts` 使用虚拟补全视图判定 `@` 上下文**：
   - 提供 `completionView` 辅助函数：当 `lease.removedTrigger` 仍满足与 Pi 1.11.0 `Editor.completionView()` 一致的有效性约束（同行、光标不早于 `col`、前缀 `before` 未变、`token` 以 `inserted` 开头且符合路径 token 规则）时，在逻辑判定中拼回 `trigger`；否则自动清空 `lease.removedTrigger`。
   - 在 `setText`、`setAutocompleteProvider`、以及视图失效时清理 `lease.removedTrigger`。
   - 在 `inputWrapper` 的 `Tab` 检测、`lease.scheduled` 追踪以及关闭列表输入 `/` 判定中统一使用该视图，确保 `removedTrigger` 状态下继续输入 `sub/` 或按 `Tab` 均能正常触发，同时普通文本与空格后不会误触发。
3. **测试覆盖**：
   - 更新 `extensions/at-path-completion/__tests__/native-provider.test.ts`：对齐 Pi 1.11.0 真实行为（接受目录后前导 `@` 被移除、不触发 submit、自动续弹下一级目录/文件列表，且可继续输入 `/` 或接受子文件）。
   - 在 `extensions/at-path-completion/__tests__/completion.test.ts` 中补充带 `trigger: "@"` 的完整回归测试（列表 Enter/Tab 接受目录续弹、接受目录后继续手打 `/`、force-Tab 单目录续弹、stale 列表刷新、输入空格/前部编辑后 `removedTrigger` 失效不误触发），同时保留不带 `trigger` 的原有测试。

## 修改范围与排除项

### 计划修改文件
- `extensions/at-path-completion/token.ts`
- `extensions/at-path-completion/provider.ts`
- `extensions/at-path-completion/editor.ts`
- `extensions/at-path-completion/__tests__/completion.test.ts`
- `extensions/at-path-completion/__tests__/native-provider.test.ts`
- `package.json`（Stage 2 发版时由 `npm version patch` 更新至 `0.2.4`）

### 排除项
- 不修改已安装的 Pi SDK，不读取 `Editor` 私有字段 `removedTrigger`。
- 不修改无关扩展或全局测试脚本。

## 实施阶段与提交检查点

- **Stage 1（兼容修复与测试）**：完成 `at-path-completion` 适配与回归测试，验证：
  - `node --test extensions/at-path-completion/__tests__/*.test.ts`（自然退出，无 `--test-force-exit`）
  - `pnpm run check`（`typecheck` + 全量 `test`）
  - 提交本地修复 commit。
- **Stage 2（发布 `0.2.4`）**：在 Stage 1 验证并提交后，执行 `pnpm run release:patch`（再次校验 `pnpm run check`、`npm version patch` 升至 `0.2.4` 并 `git push --follow-tags`）。

## 验收标准

1. `node --test extensions/at-path-completion/__tests__/*.test.ts` 全部通过并自然退出。
2. `pnpm run check` 全部通过（0 失败）。
3. Pi 1.11.0 原生 `CombinedAutocompleteProvider` 下，接受目录后 `@` 被移除且自动弹出下一级列表，继续手打 `/` 与按 `Tab` 均正常；无 `trigger` 的自定义 provider 行为不受影响。
4. `package.json` 升级至 `0.2.4`，`v0.2.4` tag 与提交成功推送到远端。

## 授权边界

- 需用户审批本 PRD 后再调用 `task.py start` 开始实施。
- Stage 2 包含 `git push --follow-tags` 推送远端，需在审批中一并确认。
- 任务归档（`task.py archive`）需在完成后另行确认，或由用户明确授权。

## 执行与验证记录

- 环境：Pi SDK `1.11.0`（本机链接 `/Users/jyxc-dz-0101322/.pi/agent/install/releases/1.11.0/node_modules`），Node `24.x`。
- 初始失败（修复前）：`pnpm run release:patch` 在 `pnpm run check` 中失败（1976/1977 通过，exit 1），`extensions/at-path-completion/__tests__/native-provider.test.ts:31` 断言 `h.editor.getText().startsWith('@')` 失败，原因是 Pi 1.11.0 `Editor.insertCompletion` 移除 `@` 进入 `removedTrigger`。
- 第一次修复后定向验证：`pnpm run typecheck && node --test extensions/at-path-completion/__tests__/*.test.ts`（61/62 通过，exit 1），新增用例在 `locall/sub/` 暴露了 `cancelClosedRequest` 重放 `setAutocompleteProvider` 清空 `Editor.removedTrigger` 的交互问题。
- 第二次修复后定向验证（自然退出，无 `--test-force-exit`）：
  - 命令：`pnpm run typecheck && node --test extensions/at-path-completion/__tests__/*.test.ts`
  - 结果：exit 0，62/62 通过。
- Stage 1 全量校验：
  - 命令：`pnpm run check`
  - 结果：exit 0，`typecheck` 通过，1978/1978 测试通过（0 失败）。
