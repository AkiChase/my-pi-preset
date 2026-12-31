# PRD：将 `trellis_worktree_enter` 与 `present_file` 对齐到字符串哨兵工具 Schema 规范

## 1. 背景与问题

在 OpenAI Responses API（启用 Strict Structured Outputs 或将所有 `properties` 提升为 `required` 的适配层）下，所有使用 `Type.Optional(...)` 定义的工具参数都会在暴露给模型时变为必填字段。

项目在 `.trellis/spec/development/sdk-compatibility.md` 和 `extensions/shared/tool-arguments.ts` 中已建立统一规范：模型工具 Schema **全部字段必填、带 `additionalProperties: false`、不使用 `Type.Optional` 和 JSON `null`**，改用 `"null"` / `"default"` 两个字符串哨兵并通过 `parseControls()` / `rejectInapplicable()` / `requireValue()` 做运行时分支校验。

经全仓库排查，目前仍有 **2 个工具** 遗漏了该规范，在 strict-schema provider 下会触发调用死锁：

1. **`trellis_worktree_enter`**（`extensions/trellis/lib/worktree-enter.ts`）
   - 除 `action` 外，其余 7 个字段均使用了 `Type.Optional(...)`。
   - 运行时 `validateWorktreeEnterParams()` 对不适用于当前 `action` 的字段检查 `!== undefined` 直接报错，导致 `create` 和 `enter` 在全字段必填时没有任何合法参数组合。
2. **`present_file`**（`extensions/present/schema.ts`、`extensions/present/index.ts`、`extensions/present/inspect.ts`、`extensions/present/renderer.ts`）
   - `title`、`caption`、`offset`、`limit` 使用了 `Type.Optional(...)`。
   - 图片场景下 `inspectPresentFile()` 检查 `args.offset !== undefined || args.limit !== undefined` 并报错，在全字段必填时同样无法合法展示图片。

## 2. 目标与范围

### 范围内

1. 改造 `trellis_worktree_enter` 使用 `extensions/shared/tool-arguments.ts` 的全必填 + 字符串哨兵协议，并更新其参数校验、schema 描述、`promptGuidelines` 及对应单测。
2. 改造 `present_file` 使用 `extensions/shared/tool-arguments.ts` 的全必填 + 字符串哨兵协议，并更新其参数校验、图片分支的 inapplicable 校验、renderer 原始参数读取、`promptGuidelines` 及对应单测。
3. 增加全仓库防回归校验（或覆盖测试），确保上述两个工具的真实注册 Schema 满足：`required` 包含全部 `properties`、无 `Type.Optional`、无 JSON `null` 分支、`additionalProperties === false`，并通过真实宿主 `validateToolArguments` 校验。

### 范围外

- 不修改 Pi SDK、provider 适配层或其他已迁移工具（`subagent_*`、`process_manage`、`agent_manage`、`monitor`、`memory_*`、`trellis_dispatch`）。
- 不更改 `worktree.py` CLI 接口、工作树生命周期语义或 `session-cd` 切换流程。
- 不更改 `present_file` 的文件预览加载逻辑、安全限制或卡片布局风格。
- 不将工具参数调用教学写入用户文档 `docs/` 或 `README.md`（遵循项目约定）。

## 3. 改造方案

### 3.1 `trellis_worktree_enter`（`extensions/trellis/lib/worktree-enter.ts`）

#### Schema 与控制字段映射

所有 8 个字段全部必填，`additionalProperties: false`：

| 字段 | Schema Builder | ControlSpec | `create` 分支 | `enter` 分支 |
| --- | --- | --- | --- | --- |
| `action` | `StringEnum(["create", "enter"])` | 非 control（必填） | `"create"` | `"enter"` |
| `branch` | `sentinelString(...)` | `{ kind: "nullable" }` | `requireValue`（非空无控制字符） | `rejectInapplicable`（仅 `"null"`） |
| `base` | `sentinelString(...)` | `{ kind: "defaultable" }` | 真实值 / `"default"` / `"null"` | `rejectInapplicable`（仅 `"null"`） |
| `path` | `sentinelString(...)` | `{ kind: "defaultable" }` | 真实值 / `"default"` / `"null"` | `rejectInapplicable`（仅 `"null"`） |
| `task` | `sentinelString(...)` | `{ kind: "nullable" }` | 真实值 / `"null"` | `rejectInapplicable`（仅 `"null"`） |
| `slug` | `sentinelString(...)` | `{ kind: "nullable" }` | 真实值 / `"null"` | `rejectInapplicable`（仅 `"null"`） |
| `target` | `sentinelString(...)` | `{ kind: "nullable" }` | `rejectInapplicable`（仅 `"null"`） | `requireValue`（非空无控制字符） |
| `resume_prompt` | `sentinelString(...)` | `{ kind: "defaultable" }` | 真实值 / `"default"` / `"null"`（默认 `"continue"`） | 真实值 / `"default"` / `"null"`（默认 `"continue"`） |

#### 运行时校验与引导

- `validateWorktreeEnterParams(input)` 改用 `parseControls()` 解析全部 8 个字段：
  - 缺失字段、未知字段、JSON `null`、控制字段传 `""`、对 `nullable` 字段传 `"default"` 均在任何副作用前拒绝并给出含字段名与期望哨兵的明确报错。
  - `action === "create"`：调用 `rejectInapplicable(parsed, ["target"], "to create")`、`requireValue(parsed, "branch", "for create")`，再对实际存在的文本字段做非空/无控制字符/无 NUL 校验。
  - `action === "enter"`：调用 `rejectInapplicable(parsed, ["branch", "base", "path", "task", "slug"], "to enter")`、`requireValue(parsed, "target", "for enter")`。
- 更新 `promptGuidelines` 和 schema description，明确说明全字段必填、禁止 JSON `null`、各模式下的 `"null"` / `"default"` 用法，并给出完整字段的 JSON 示例。

### 3.2 `present_file`（`extensions/present/`）

#### Schema 与控制字段映射

所有 5 个字段全部必填，`additionalProperties: false`：

| 字段 | Schema Builder | ControlSpec | 文本 / 代码 / Markdown | 图片 |
| --- | --- | --- | --- | --- |
| `path` | `Type.String({ minLength: 1, ... })` | 非 control（必填） | 非空路径字符串 | 非空路径字符串 |
| `title` | `sentinelString(...)` | `{ kind: "nullable" }` | 真实值 / `"null"` | 真实值 / `"null"` |
| `caption` | `sentinelString(...)` | `{ kind: "nullable" }` | 真实值 / `"null"` | 真实值 / `"null"` |
| `offset` | `integerString(["null"], ...)` | `{ kind: "nullable", integer: { min: 1 } }` | 正整数字符串 / `"null"` | 仅 `"null"`（非 `"null"` 拒绝） |
| `limit` | `integerString(["default"], ...)` | `{ kind: "defaultable", integer: { min: 1 } }` | 正整数字符串 / `"default"` / `"null"` | 仅 `"null"`（非 `"null"` 拒绝，含 `"default"`） |

#### 运行时校验、渲染与引导

- `extensions/present/schema.ts`：
  - `PresentFileSchema` 改用 `sentinelString` 与 `integerString`。
  - `parsePresentFileArguments(input)` 改用 `parseControls()`，拒绝缺字段、未知字段、JSON `null`、`""`、`0`/负数/小数字符串等非法输入；保留（或返回）`limit` 的哨兵信息，使图片分支能区分 `"null"` 与 `"default"`（对图片传 `"default"` 或正整数均拒绝并提示对图片使用 `"null"`）。
- `extensions/present/renderer.ts`：
  - 读取原始 `args.title` 时改用 `argText(args.title)`，避免将 `"null"` 当作标题展示。
  - 读取原始 `args.offset` / `args.limit` 时兼容正整数字符串及历史会话中的数字，忽略 `"null"` / `"default"`。
- `extensions/present/index.ts`：
  - 更新 `PRESENT_FILE_GUIDELINE` 和示例为全字段必填 + `"null"` / `"default"` 哨兵写法。

## 4. 验收标准与验证计划

### 验收标准

1. `trellis_worktree_enter` 与 `present_file` 注册的 Schema 中：
   - `additionalProperties === false`；
   - `required` 包含全部 `properties`（无 `Type.Optional`）；
   - Schema 中不出现 JSON `null` 类型。
2. 两个工具通过真实宿主 `@earendil-works/pi-ai` 的 `validateToolArguments()` 校验，且 JSON `null` 经宿主强转为 `"null"` 后可正常通过；直接调用 parser 传 JSON `null`、缺失字段、`""`、未知字段或不适用字段非 `"null"` 时均在任何 I/O / CLI 副作用前抛出明确错误。
3. `trellis_worktree_enter` 的 `create` / `enter` / noop / active-task-block / `agent_settled` 切换流程保持原有行为。
4. `present_file` 的图片/Markdown/代码/文本展示、行范围截断、图片拒绝 `offset`/`limit`（含 `"default"`）、以及 renderer 过滤哨兵字符串并兼容历史数字参数均正常。
5. 全仓库 `extensions/` 下不再残留未对齐的 `Type.Optional` 模型工具参数。

### 实施阶段与提交检查点

单阶段实施即可完成（代码、测试和相关断言保持同一次提交）：
- Stage 1：迁移 `trellis_worktree_enter` 与 `present_file` 到 `tool-arguments.ts` 字符串哨兵协议，更新对应测试与 renderer，验证通过后提交。

### 测试命令

- 定向测试：
  - `node scripts/link-pi-sdk.mjs && node --test extensions/trellis/__tests__/worktree-enter.test.mjs`
  - `node scripts/link-pi-sdk.mjs && node --test extensions/present/__tests__/inspect-loader.test.ts extensions/present/__tests__/renderer-extension.test.ts`
- 全量检查：
  - `pnpm run typecheck`
  - `pnpm run test`

## 5. 授权边界

- 已获用户明确授权实施本方案，完成 Stage 1 全部代码与测试改动并本地提交（未 push、未归档任务）。

## 6. 验证记录

- `rg -n "Type\.Optional" extensions/ --glob '*.ts' --glob '!*test*'`：退出码 0，无残留命中。
- `node scripts/link-pi-sdk.mjs && node --test extensions/trellis/__tests__/worktree-enter.test.mjs extensions/present/__tests__/inspect-loader.test.ts extensions/present/__tests__/renderer-extension.test.ts`：
  - 首次运行因 `integerString` pattern 允许 `"0"`（由运行时 `min: 1` 拦截）调整测试边界断言后，重跑 17/17 PASS。
- `pnpm run typecheck`：首次运行修复 `inspect-loader.test.ts` 两个测试类型注解后，重跑退出码 0（PASS）。
- `pnpm run test`：退出码 0，1986/1986 PASS（89 suites，0 fail）。

