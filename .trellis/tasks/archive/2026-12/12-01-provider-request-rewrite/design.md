# Request Tailor 设计

## Architecture

新增 `extensions/request-tailor.ts` 作为唯一自动加载入口，内部模块位于 `extensions/request-tailor/`：

- `config.ts`：读取 Agent 目录下的 `request-tailor.json`，严格校验并编译规则。
- `path.ts`：受限 JSON 路径解析与读写，禁止 `__proto__`、`prototype`、`constructor` 路径段。
- `engine.ts`：纯函数规则引擎，在克隆数据上顺序执行操作。
- `index.ts`：注册两个 provider hook，管理单次请求的上下文。
- `__tests__/`：配置、路径、引擎、hook 注册及真实 SDK 序列化测试。

不引入新依赖，不修改 SDK。

## Configuration Contract

配置为 `{ "rules": [...] }` 对象（同时兼容直接数组）；缺少文件时等于空数组。每条规则：

```json
{
  "name": "claude-thinking-binding",
  "when": { "model": "^claude-" },
  "operations": [
    {
      "target": "body",
      "mode": "set",
      "path": "thinking.block_binding.prefix_mismatch_behavior",
      "value": "drop_block",
      "when": { "path": "thinking.type", "mode": "equals", "value": "adaptive" }
    },
    {
      "target": "body",
      "mode": "append",
      "path": "betas",
      "value": "thinking-binding-controls-2026-08-01",
      "when": { "path": "thinking.type", "mode": "equals", "value": "adaptive" }
    }
  ]
}
```

- 规则级 `when.provider` / `when.model` 都是正则字符串，完整匹配请求 provider 和实际请求体 model；例如 `^mp-messages$`、`^claude-`。配置加载时编译校验，不支持以 `*` 代替任意字符。
- provider 是 Pi `models.json` 中的配置名称（当前为 `mp-chat`、`mp-responses`、`mp-messages`、`stepcode-responses`），不是底层 Anthropic/OpenAI 协议名称。兼容 Anthropic 的中转仍按其中转 provider 名称匹配。
- 操作隐式作用于 `target`，条件路径也相对于该目标；provider/model 与字段条件共同决定操作是否执行。
- Anthropic 示例使用 body 的 `betas`，这是 Pi 当前 serializer/SDK 的中间表示：SDK 会将该数组转成最终 HTTP 请求头 `anthropic-beta`，并在发送 body 前移除 `betas`。通用请求头修改仍可通过 `target: "headers"` 完成。
- 同一目标内严格按操作顺序执行，后续条件读取前序结果。body 和 headers 是两个独立目标，不保证跨目标顺序，也不支持跨目标 copy/move。
- 字段条件：`equals`、`prefix`、`suffix`、`contains`、`regex`、`exists`、`not_exists`、`gt`、`gte`、`lt`、`lte`。
- 多条件使用 `all` / `any` 数组；空条件视为通过。
- 路径支持点分段、数组数字下标和任意位置的 `-1` 最后一项；不支持通配符、表达式或任意脚本。
- 操作：`set`、`delete`、`merge`、`copy`、`move`、`append`、`prepend`、`remove`、`replace`、`regex_replace`。
- `keep_origin` 作为 `set` / `merge` 的可选布尔字段，表示仅缺失时设置。
- `append` 对 body 缺失路径创建单元素数组，对 headers 缺失路径创建字符串请求头；对已有 body 字符串执行拼接，对 headers 执行逗号列表去重合并。
- 严格拒绝未知字段、非法 mode、无效正则和危险路径；错误包含规则索引、名称与操作索引。
- 根目录 `request-tailor.json` 是随附默认配置，`pi-preset.json.files` 声明同一 `rules` 数组；测试防止两者漂移。

## Request Lifecycle

1. 扩展加载时同步读取并验证配置；任何规则非法都使扩展加载失败，避免注册半套规则。
2. `before_provider_request` 接收 `payload` 和 `ctx`，克隆 body，顺序执行目标为 body 的操作，返回新 body；无命中返回 `undefined`。
3. `before_provider_headers` 接收 headers 和 `ctx`，克隆 headers，执行目标为 headers 的操作；成功后原地发布，失败不修改原 headers。
4. provider 取 `ctx.model.provider`；body 规则的 model 优先取 body 的字符串 `model`，其次取 `ctx.model.id`。headers hook 执行时没有 body，因此 header 规则的 model 使用 `ctx.model.id`。两者分别与规则正则匹配。
5. 请求头名称大小写不敏感；删除匹配所有大小写形式，设置时移除旧大小写键。`append` 对请求头按逗号拆分、去重并重新拼接。
6. Anthropic SDK 的 `beta.messages.create` 从参数中取出 `betas`，用 `betas.toString()` 生成 `anthropic-beta` header，再将其余参数作为 HTTP body；因此修改 body `betas` 与直接修改最终 header 在该 provider 上等价，前者能复用 SDK 的合并行为。
7. 每个 hook 各自原子发布，不跨 hook 保留状态；重试仍按各 hook 的宿主语义重新执行或复用 headers。

## Failure and Compatibility

- 引擎只接受 JSON 值和已编译正则，不执行用户代码。
- 路径不存在时 `set` 创建中间对象；非对象中间节点、类型不符的操作和 copy/move 源缺失均跳过该操作，不破坏请求。
- 请求体与请求头都采用 copy-on-write，异常不会泄露部分修改。
- Pi 扩展 runner 会捕获 hook 异常并报告；插件不声称能够通过公开 hook 强制阻断 HTTP 请求。
- 无配置时不注册实际改写行为；文档明确该扩展只覆盖当前 HTTP provider 请求路径。

## Rollback

删除 `request-tailor.json` 或移除 `extensions/request-tailor.ts` 后重新加载即可停用；不修改会话、模型或持久化请求历史。
