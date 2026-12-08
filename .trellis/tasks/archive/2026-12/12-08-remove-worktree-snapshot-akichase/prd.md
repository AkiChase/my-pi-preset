# 删除 worktree 快照校验

## 背景

托管 worktree 派发前，host 会递归遍历整个 worktree 计算 sha256 快照（`worktreeSnapshot` / Python `snapshot`），条目超过 10000 即抛 `Snapshot file limit reached`。排除名单只有根级 `.git`、`.pi`、`node_modules` 与 `.trellis/.runtime`，Python 项目在 worktree 内生成的 `.venv`、`__pycache__` 等会直接让派发失败。

快照只有两个用途，均无实际价值：

1. 派发时在 prompt 渲染前后各算一次比较（`subagent-rpc.ts`），存为 `targetFingerprint`。prompt 不包含 worktree 内容，比较窗口极短，`targetFingerprint` 也从未被读取。
2. 执行结束时记录 `finalSnapshot`，`worktree.py status` 用它提示 check 结果是否基于当前代码。仅为提示，不阻断任何操作，且易被缓存文件误判；同类信息可直接由 Git 获得。

## 范围

- 删除 `extensions/trellis/lib/executions.ts` 中的 `worktreeSnapshot` 及 `ExecutionRecord` 的 `targetFingerprint` / `finalSnapshot` 字段与校验。
- 删除 `extensions/trellis/lib/subagent-rpc.ts` 中派发前后的快照比较、`targetFingerprint` 记录，以及完成时写 `finalSnapshot`。保留 binding 身份与 `sourceFingerprint` 比较。
- 删除 `extensions/trellis/runtime/pi_trellis_worktree/manager.py` 中的 `snapshot()` 与 status 的 check 新鲜度判断；删除 `records.py` 对 `targetFingerprint` 的校验。
- 同步更新 `resources/runtime-baseline.json` 中改动文件的 sha256 与 `releaseId`。
- 更新 `protocol/worktree-execution.md` 中关于执行 checkout 快照的描述。
- 更新/删除对应测试（`dispatch.test.mjs`、`worktree-cli.test.mjs`）。

## 排除

- 不改 `sourceFingerprint`、`materialRevision` 及源材料校验。
- 不手改本仓库已部署的 `.trellis/scripts`、`.trellis/.pi-trellis.json`；部署刷新由用户通过 `/trellis-init` 的 Update resources 另行完成。
- 不提供基于 Git 的替代指纹。

## 兼容

旧执行记录中残留的 `targetFingerprint` / `finalSnapshot` 字段被忽略，不报错。

## 验收

- 代码中不再存在 worktree 快照遍历与 `Snapshot file limit reached`。
- 托管派发不再因 worktree 条目数量失败；`status` 不再输出 check snapshot 相关结论。
- `node --test extensions/trellis/__tests__/*.test.mjs` 与 `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'` 通过；`pnpm check`（若配置）通过；`git diff --check` 干净。

## 提交

单阶段，验证后由主会话提交一次。

## 验证记录

- 负向验证：仅回退产品代码与 baseline、保留新测试时，`node --test extensions/trellis/__tests__/dispatch.test.mjs` 退出 1，`target checkout size and changes during rendering do not block managed spawn` 报 `Snapshot file limit reached`；恢复改动后通过。
- `node --test extensions/trellis/__tests__/*.test.mjs`：退出 0，494 通过。
- `python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'`：退出 0，47 通过。
- 非 smoke 的两个改写用例（dispatch 中 check 终态 status、worktree-cli 中旧字段兼容）临时加入 smoke 集合运行：26 通过，随后恢复原集合。
- `pnpm check`（typecheck + 全量测试）：退出 0，2199 通过；`git diff --check` 干净。

## 执行方式

主会话直接实施，未派发子 Agent；`implement.jsonl` / `check.jsonl` 保持为空（`task.py start --allow-empty-context`），`task.py validate` 会报告该空清单诊断，不代表完整验证失败。

## 后续

包内 runtime release 变为 `pi-trellis-runtime-v1-41d2d0a5…`。本仓库已部署的 `.trellis/scripts` 仍是旧 release，需在 Pi 中执行 `/trellis-init` → Update resources 刷新（与以往 `chore(trellis): refresh deployed runtime` 一致），不在本任务内手改。
