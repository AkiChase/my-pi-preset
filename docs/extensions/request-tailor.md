# Request Tailor：按规则修改请求参数

Request Tailor 在 Pi 发送 provider 请求前，按配置修改请求体和请求头。规则按顺序执行，支持 provider/model 正则、字段条件和 JSON 路径，可用于适配中转服务、补充模型参数或统一请求头。

## 配置

配置文件位于 Agent 目录：

```text
~/.pi/agent/request-tailor.json
```

设置 `PI_CODING_AGENT_DIR` 时，使用对应 Agent 目录。修改配置后执行 `/reload`。文件不存在时不修改请求；配置无效时扩展加载失败并报告具体规则和操作。

本预设会同步此文件，默认规则不限 provider，仅对模型 ID 以 `claude-` 开头的 adaptive thinking 请求补充 block binding。`rules` 是数组，同步时会作为整体值对齐，文件中未声明的其他项会被删除；如需长期自定义规则，应同时修改预设中的 `pi-preset.json`，否则下次同步会恢复预设规则。

## Claude thinking block binding

下面的规则为所有 provider 下模型 ID 以 `claude-` 开头的请求补充 thinking block binding：

```json
{
  "rules": [
    {
      "name": "claude-thinking-binding",
      "when": {
        "model": "^claude-"
      },
      "operations": [
        {
          "target": "body",
          "mode": "set",
          "path": "thinking.block_binding.prefix_mismatch_behavior",
          "value": "drop_block",
          "when": {
            "path": "thinking.type",
            "mode": "equals",
            "value": "adaptive"
          }
        },
        {
          "target": "body",
          "mode": "append",
          "path": "betas",
          "value": "thinking-binding-controls-2026-08-01",
          "when": {
            "path": "thinking.type",
            "mode": "equals",
            "value": "adaptive"
          }
        }
      ]
    }
  ]
}
```

`provider` 是 Pi `models.json` 中的 provider 名称，不是底层 API 协议名称。省略 `when.provider` 时匹配所有 provider；也可以填写中转 provider 名称或正则。

`betas` 是 Pi 在发送 hook 中使用的 Anthropic SDK 参数。SDK 会把它转换成最终 HTTP 请求头：

```http
anthropic-beta: thinking-binding-controls-2026-08-01
```

SDK 同时移除 HTTP 请求体中的 `betas`。通过数组追加可以保留 Pi 为其他能力生成的 beta。已有 `block_binding` 或 beta 时，规则不会产生重复项。

## 规则结构

```json
{
  "name": "示例规则",
  "when": {
    "provider": "^mp-messages$",
    "model": "^claude-"
  },
  "operations": []
}
```

- `name`：必填，仅用于识别规则。
- `when.provider`：可选，完整匹配 `ctx.model.provider` 的正则。
- `when.model`：可选，完整匹配模型 ID 的正则。请求体规则优先使用请求体的 `model`；请求头规则使用 `ctx.model.id`。
- `operations`：必填，按数组顺序执行的操作。

provider/model 正则默认区分大小写。精确匹配写成 `^mp-messages$`，前缀匹配写成 `^claude-`；不支持 shell 风格的 `claude-*`。

## 操作

每个操作必须指定 `target`（`body` 或 `headers`）和 `mode`。同一目标内，后续操作可以读取前面操作的结果；body 与 headers 分别执行，不保证跨目标顺序。

| mode | 字段 | 作用 |
| --- | --- | --- |
| `set` | `path`、`value` | 设置字段；缺少中间对象时自动创建 |
| `delete` | `path` | 删除字段；数组删除指定下标 |
| `merge` | `path`、`value` | 递归合并对象，仅用于 body |
| `copy` | `from`、`to` | 复制字段 |
| `move` | `from`、`to` | 移动字段 |
| `append` | `path`、`value` | 数组追加并去重；字符串拼接；请求头按逗号合并去重 |
| `prepend` | `path`、`value` | 数组或字符串前置，仅用于 body |
| `remove` | `path`、`value` | 删除数组中第一个相等值，或删除同值 body 字符串 |
| `replace` | `path`、`from`、`to` | 替换字符串中的所有匹配 |
| `regex_replace` | `path`、`from`、`to` | 用正则替换字符串 |

`set` 和 `merge` 可加 `"keep_origin": true`，仅在目标不存在时执行。body 的 `append` 在路径不存在时创建单元素数组；请求头的 `append` 在路径不存在时创建该请求头。

### JSON 路径

路径使用点分段：

```text
thinking.type
thinking.block_binding.prefix_mismatch_behavior
tools.0.name
messages.-1.content
```

支持对象字段、数组下标和 `-1` 最后一项。不支持通配符、表达式或方括号语法。`__proto__`、`prototype` 和 `constructor` 等危险路径会被拒绝。

### 条件

操作可以添加 `when`。条件路径相对于操作目标：

```json
{
  "target": "body",
  "mode": "set",
  "path": "temperature",
  "value": 0.2,
  "when": {
    "path": "model",
    "mode": "prefix",
    "value": "claude-"
  }
}
```

| mode | 含义 |
| --- | --- |
| `equals` | 深度相等，支持字符串、数字、布尔、null、数组和对象 |
| `prefix` / `suffix` / `contains` | 字符串前缀、后缀、包含 |
| `regex` | 正则搜索 |
| `exists` / `not_exists` | 字段存在或不存在 |
| `gt` / `gte` / `lt` / `lte` | 数值比较 |

多个条件使用 `all` 或 `any`：

```json
{
  "all": [
    { "path": "thinking.type", "mode": "equals", "value": "adaptive" },
    { "path": "stream", "mode": "equals", "value": true }
  ]
}
```

## 请求头

请求头名称不区分大小写。`set` 会替换同名头，`delete` 删除同名头，`append` 合并逗号分隔值并去重：

```json
{
  "name": "custom-headers",
  "when": { "provider": "^mp-messages$" },
  "operations": [
    {
      "target": "headers",
      "mode": "set",
      "path": "x-request-source",
      "value": "pi"
    },
    {
      "target": "headers",
      "mode": "append",
      "path": "x-tailor-tags",
      "value": "claude"
    }
  ]
}
```

请求头值必须是单行文本。直接 `set` 的 `anthropic-beta` 会覆盖该请求头；需要保留 Pi 自动生成的 beta 时，优先修改 body 的 `betas` 数组。

## 限制

- 只修改当前 HTTP provider 请求，不修改会话历史或模型配置。
- 不支持响应改写、请求阻断、跨 body/headers 复制和可视化编辑。
- 运行时分组应用在副本上；意外错误不会发布该分组的部分修改，并会通过 Pi 扩展错误报告。
