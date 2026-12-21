# 统一费用展示币种设计（design.md）

## 1. 模块归属与分层

新增共享模块 `extensions/shared/cost-display.ts` 作为唯一配置解析与费用格式化 owner，供三个消费端复用：

| 消费端 | 入口文件 | 消费方式 |
| --- | --- | --- |
| Status Bar | `extensions/status-bar.ts` | 会话激活（`apply`）时调用 `loadCostDisplayConfig()` 存入激活态闭包；渲染时调用 `formatStatusBarCost(totals.cost, costDisplay)` |
| Task UI | `extensions/task-ui/owner.ts` → `panel.ts` → `detail-view.ts` | `owner.ts`（或 `TaskPanel` 构造）在打开/激活时传入 `costDisplay`；`renderDetailHeader(..., costDisplay)` 调用 `formatTaskDetailCost(s.cost, costDisplay)` |
| Agent Tasks | `extensions/agent-tasks/src/index.ts` → `activity.ts` | `index.ts` 在扩展激活 / `session_start` 时读取 `costDisplay` 并传入 `formatCost(cost, costDisplay)`；`formatCost` 委托 `formatApproxCost(cost, costDisplay)` |

> 约束：
> - 不使用 import-time 全局单例保存用户配置，所有状态绑定到工厂激活或显式参数，满足测试隔离与 session 生命周期规范。
> - `render()` 路径零文件 I/O；配置文件更新在下次 `/reload` 或新会话启动时生效（与 `task-ui.json` / `request-tailor.json` 一致）。

## 2. 配置文件契约（`<agentDir>/cost-display.json`）

```ts
export const CONFIG_FILENAME = "cost-display.json";

export interface CostDisplayConfig {
  readonly currency: string;
  readonly symbol: string;
  readonly rate: number;
}

export const CURRENCY_PRESETS: Readonly<Record<string, CostDisplayConfig>> = Object.freeze({
  USD: Object.freeze({ currency: "USD", symbol: "$", rate: 1 }),
  CNY: Object.freeze({ currency: "CNY", symbol: "¥", rate: 7 }),
});

export const DEFAULT_COST_DISPLAY: CostDisplayConfig = CURRENCY_PRESETS.USD;
```

### 解析与校验规则

`loadCostDisplayConfig(agentDir = getConfigDir()): { config: CostDisplayConfig; warnings: string[]; path: string | undefined }`

1. 路径：`join(agentDir, "cost-display.json")`，其中 `getConfigDir()` 读取 `process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")`（零 SDK 依赖，兼容 Node 单元测试与 Pi host loader）。
2. 文件不存在（`ENOENT`）：静默返回 `DEFAULT_COST_DISPLAY`，`warnings: []`，`path: undefined`。
3. JSON 解析失败或顶层非 plain object：返回 `DEFAULT_COST_DISPLAY` + 一条 warning。
4. 未知字段：记录 warning，忽略未知字段。
5. `currency`：
   - 省略时默认 `"USD"`；
   - 非字符串或去空后为空：记录 warning，回退 `"USD"`；
   - 否则 `trim().toUpperCase()`，若命中 `CURRENCY_PRESETS` 则以该预设为基底，否则以 `DEFAULT_COST_DISPLAY` 为基底（并保留自定义 `currency` 名称）。
6. `symbol`：
   - 省略时沿用基底预设的 `symbol`；
   - 提供时须为字符串，去除 ANSI/控制字符并 `trim()` 后非空，否则记录 warning 并沿用基底 `symbol`。
7. `rate`：
   - 省略时沿用基底预设的 `rate`；
   - 提供时须为 `typeof rate === "number" && Number.isFinite(rate) && rate > 0`，否则记录 warning 并沿用基底 `rate`。

## 3. 格式化接口设计

所有格式化函数均为纯函数，输入始终为底层 USD 金额 `usdCost` 与 `config = DEFAULT_COST_DISPLAY`：

1. `convertCost(usdCost: number, config = DEFAULT_COST_DISPLAY): number`
   - 返回 `usdCost * config.rate`。
2. `formatStatusBarCost(usdCost: number, config = DEFAULT_COST_DISPLAY): { symbol: string; amount: string }`
   - `const converted = usdCost * config.rate;`
   - `const amount = converted >= 1 ? converted.toFixed(2) : converted.toFixed(3);`
   - 返回 `{ symbol: config.symbol, amount }`。
   - `status-bar.ts` 空态占位符同步使用 `↑– ↓– ${config.symbol}–`。
3. `formatTaskDetailCost(usdCost: number | undefined, config = DEFAULT_COST_DISPLAY): string`
   - 当 `usdCost === undefined || !Number.isFinite(usdCost) || !(usdCost > 0)` 返回 `""`。
   - `const converted = usdCost * config.rate;`
   - 返回 `` ` · ${config.symbol}${converted < 0.01 ? converted.toFixed(4) : converted.toFixed(2)}` ``。
4. `formatApproxCost(usdCost: number, config = DEFAULT_COST_DISPLAY): string`
   - 当 `!(usdCost > 0) || !Number.isFinite(usdCost)` 返回 `""`。
   - `const converted = usdCost * config.rate;`
   - `if (converted < 0.0001) return `<${config.symbol}0.0001`;`
   - `if (converted >= 1) return `~${config.symbol}${converted.toFixed(2)}`;`
   - `const rounded = Number(converted.toFixed(4));`
   - 返回 `` `~${config.symbol}${rounded.toFixed(Math.max(2, (String(rounded).split(".")[1] ?? "").length))}` ``。

> 注：`agent-tasks/src/activity.ts` 的 `formatCost(cost: number, display?: CostDisplayConfig)` 直接委托 `formatApproxCost(cost, display)`，保留原有函数签名向后兼容（不传 `display` 时默认 USD）。

## 4. `pi-preset.json` 变更

在 `pi-preset.json` 的 `files` 下新增：

```json
"cost-display.json": {
  "currency": "CNY",
  "rate": 7
}
```

- 不触碰 `UNMANAGEABLE_FILES` 与 `PI_OWNED_SETTINGS` 边界。
- 复用 `scripts/sync.mjs` 现有的声明式 `files` 合并/校验机制。

## 5. 失败与回滚边界

- 配置文件缺失、权限错误或损坏时，所有展示端静默降级为 USD（`$` / `1`），绝不阻塞 TUI 渲染或扩展初始化。
- `<estimated_cost_usd>` XML 与底层 `usage.cost` 完全不受影响，无数据迁移或持久会话格式变更。
