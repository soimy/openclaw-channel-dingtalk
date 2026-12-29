# 安全策略

本页说明私聊、群聊和远程媒体下载相关的主要安全控制点。

## 默认能力面速查表

下表是插件的**默认暴露面**。标为"开启"的项依赖宿主 Gateway 信任模型，插件层不做二次调用方身份认证；标为"关闭"的项需要在配置中显式开启才会生效。

| 配置项 | 默认值 | 风险面 | 启用 / 收窄方式 |
| --- | --- | --- | --- |
| `gatewayCapabilities.tools.docs` | 关闭 | 开启后文档 RPC 可读写钉钉文档空间 | 需要时设 `true`，并按 RPC 组合白名单：`create` / `list` / `search` 用 `docs.allowedSpaceIds`，`append` 用 `docs.allowedDocIds`（只配前者时 append 一律拒绝） |
| `gatewayCapabilities.tools.proactiveSend` | 关闭 | 开启后主动发送 RPC 可向任意 `user:*` / `group:*` 发消息 | 需要时设 `true`，并配置 `gatewayCapabilities.send.allowedTargets` |
| `dmPolicy` | `open` | 任意用户可私聊机器人 | 改 `pairing` / `allowlist` |
| `groupPolicy` | `open` | 任意群可 @机器人 | 改 `allowlist`，或用 `groups` 按群收窄 |
| `learningEnabled` | 关闭 | 学习内容持久化并注入后续 prompt；owner 写入的规则还能**强制精确回复（绕过模型）**。关闭时上述行为全部停止（含已存规则） | 保持关闭，或仅在受控会话中开启 |
| `learningAutoApply` | 关闭 | 自动把生成内容写入 note / 全局 rule | 保持关闭 |
| `learningRuleTtlMs` | 30 天 | 规则超过该窗口后既不再注入 prompt，也不再命中触发语 | 保持默认或调小；`0` 表示永不过期（不建议） |
| `learningAllowManualGlobalRules` | 关闭 | 允许写入 owner 的 account 级规则，并让其注入 prompt、强制精确回复（绕过模型）；关闭时 `/learn global` 直接被拒 | 保持关闭；改用显式作用域的 `/learn targets`、`/learn target-set apply` |
| `mediaUrlAllowlist` | 未配置 | 远程媒体下载范围（默认已拒绝内网与本地地址） | 需要时才显式配置 |

表中列出的是频道级默认值。多账号配置中，`channels.dingtalk.accounts.<id>` 逐项继承频道的 `dmPolicy` 和 `groupPolicy`。例如，频道要求私聊配对，某个账号只设置了 `groupPolicy: "disabled"`，该账号的私聊仍需配对。

配置向导为新账号预选频道的私聊和群聊策略。接受预选值会保留继承关系，之后修改频道策略仍会生效。已有的账号级策略继续以该账号的设置为准。

多账号模式下，向导只修改所选账号的策略。编辑默认账号时，向导会更新对应的账号条目（通常是 `accounts.default`），其他账号的权限不变。仅使用顶层凭据的单账号配置仍写入频道顶层。

通过向导或 `openclaw channels add` 新增账号条目时，请提供该机器人的 Client ID 和 Client Secret。仅修改显示名不会新建账号或启用已停用的账号。编辑已有账号时，请使用配置中的原始账号 ID。

升级时请检查账号配置中是否已写入 `"open"`。显式填写的值会覆盖频道策略。要恢复继承，请删除对应的账号级字段，并确认频道级策略符合预期。两级都未设置时，该项默认为 `open`。

> **升级注意（破坏性变更）**：`gatewayCapabilities.tools.docs` / `tools.proactiveSend` 的默认值由 `true` 改为 `false`。升级后如需继续使用 docs 或主动发送 RPC，必须显式开启对应开关；`dingtalk-connector.status` 与 `probe` 不受影响。

最小权限示例：

```json5
{
  "channels": {
    "dingtalk": {
      "dmPolicy": "allowlist",
      "groupPolicy": "allowlist",
      "gatewayCapabilities": {
        // 需要哪一项就开哪一项，并同时限定范围
        "tools": { "docs": true, "proactiveSend": false },
        // allowedSpaceIds 限定 create/list/search 的空间；append 用 allowedDocIds 显式列文档
        "docs": { "allowedSpaceIds": ["<spaceId>"], "allowedDocIds": ["<docId>"] },
        "send": { "allowedTargets": ["user:<staffId>", "group:<conversationId>"] }
      }
    }
  }
}
```

## 私聊策略 `dmPolicy`

- `open`：任何人都可以私聊机器人
- `pairing`：允许显式 `allowFrom` 名单中的用户，或已获宿主配对批准的当前钉钉账号用户；其他用户收到配对码后被拦截，批准后需重新发送消息
- `allowlist`：只有白名单用户可用

### 配对审批与升级

`pairing` 通过 OpenClaw 的原生配对接口读取批准名单、创建请求。未批准消息（含 `/stop`、`/new`、`/model`、`/learn` 等命令）不会进入 agent、会话控制或媒体处理。批准名单读取失败或宿主 pairing API 不可用时拒绝本次消息，即使发送者出现在显式 `allowFrom` 中也不会放行。

配对提示按账号、用户和当前配对码记录发送结果。同一配对码发送成功后不重复提示；发送失败后，至少等待 60 秒，再由用户的新消息触发重试，不会后台自动发送。并发消息只触发一次发送；换码后重新提示，获批或命中显式名单后清除该用户的提示状态。提示失败、重试或限频期间，未批准消息仍被拦截。

提示状态仅保存在当前进程内，一小时后按需清理，最多保留 1000 组账号 / 用户；满载时优先淘汰已结束且不在失败冷却期内的旧记录，全部发送中或等待失败冷却时则暂缓新增提示。重启或缓存淘汰后，同一待批准请求可能再提示一次。这不修改宿主请求、批准记录或 owner 配置。

管理员在运行 OpenClaw 的主机上查看并批准请求：

```bash
openclaw pairing list dingtalk --account <accountId>
openclaw pairing approve dingtalk <code> --account <accountId>
```

单账号默认 `<accountId>` 为 `default`；多账号使用 `channels.dingtalk.accounts` 中对应的账号 ID。请求和批准均按渠道、账号隔离，不跨账号或渠道复用；同一账号内不同 agent / session 使用相同准入规则。插件准入检查不会修改 owner 配置，owner 控制仍由 `commands.ownerAllowFrom` 决定。私聊配对名单不放宽群聊策略，也不用于 `dmPolicy: "allowlist"`。

**审批前请核对宿主版本和 owner 名单。** 当 `commands.ownerAllowFrom` 为空时，OpenClaw 2026.8.1 的 `pairing approve` 会将首位获批用户写入 owner 名单，2026.12.16 则仅在指定 `--owner` 时执行此操作。可用 `openclaw pairing approve --help` 核对本机选项。若只想批准普通私聊用户，请先配置正确的 owner 名单，审批时不要加 `--owner`。

显式 `allowFrom` 与当前账号批准名单取并集，沿用现有用户 ID 前缀及大小写匹配规则。`allowFrom: ["*"]` 表示管理员主动开放所有私聊来源，会免除逐用户配对；需要审批新用户时不要配置 `*`。

**升级注意**：此前版本的 `pairing` 未实际校验批准状态。修复后，曾被错误放行的用户不会自动获批；管理员需审批真实配对请求，或将受信任用户显式加入 `allowFrom`。现有 `open`、`allowlist` 和群聊策略的行为保持不变。本实现使用最低支持宿主 OpenClaw `2026.8.1` 已提供的 runtime pairing API。

### 多账号 ID 与批准隔离

宿主 pairing 存储和审批 CLI 会对账号 ID 去除首尾空白并转为小写。因此 `Main` / `main`、`primary` / `primary ` 不能代表不同机器人；否则会共享批准名单。插件现在在配置校验、账号枚举 / 解析、启动和入站时拒绝这类配置，并在错误中列出原始冲突键和共享的 pairing 键。空字符串或纯空白账号 ID 也会被拒绝；即使配置了显式 `allowFrom` 或停用了冲突账号，也不能跳过身份检查。

顶层配置了凭据时，其隐式 `default` 也参与检查，因此不能再有 `Default` 或 ` default ` 这样的独立账号。精确的 `accounts.default` 仍是顶层默认账号的配置覆盖，继续按原规则继承设置，不算第二个账号，也不会重复枚举。没有碰撞的原始 ID 保持原样，不会被插件自动改名；CLI 的 `--account` 仍按宿主规则解释。

SDK 调用中的 `accountId: null` 与省略参数都表示未指定账号，显式空字符串 / 纯空白仍会被拒绝。没有顶层凭据时，合法的单个 `accounts.Default` 或 `accounts[" default "]` 会作为内部默认查询使用的实际原始键，避免状态接口额外生成一个未配置的 `default` 别名；多账号中存在该默认键时也遵循同一规则。调用方显式传入的未配置归一化别名仍被拒绝，默认选择不会合并身份或绕过碰撞校验。

**冲突配置迁移**：由管理员为受影响的不同机器人选择真正不同的 pairing 键（如 `bot-primary` / `bot-secondary`），在新账号作用域下重新审批受信任用户。仅调整大小写 / 空白不会创建新的批准边界；旧共享批准数据也无法证明原先应归属哪一个机器人，不要直接复制或自动继承它。插件不会重命名账号、合并身份，或修改 / 删除 / 迁移既有批准数据。对合法且无冲突配置，原有私聊并集授权及群聊策略不变。

## 群聊策略 `groupPolicy`

- `open`：任何群都可以 @机器人
- `allowlist`：只有配置中的群可以使用
- `disabled`：完全禁用群聊消息

## `allowlist` 模式的群聊判定

当 `groupPolicy = "allowlist"` 时，判定顺序通常是：

1. 命中 `groups[conversationId]`
2. 命中 `groups["*"]`
3. 旧版兼容路径：`allowFrom` 中包含群 ID
4. 都不匹配则拒绝

## 群聊发送者白名单

群准入通过后，还可以继续限制允许发言的用户。

优先级：

1. `groups[conversationId].groupAllowFrom`
2. `groups["*"].groupAllowFrom`
3. 顶层 `groupAllowFrom`
4. 未配置则不限制

## `requireMention`

可以为每个群单独配置是否必须 @机器人。

但在钉钉群聊里，不 @机器人通常就不会收到消息，因此这一选项在钉钉场景中的实际价值有限。

## 远程媒体下载防护

远程 `mediaUrl` 下载默认带以下限制：

- 超时
- 大小上限
- 内网和本地地址拒绝
- DNS 解析结果校验

如需从受控内网媒体服务下载，需要显式配置 `mediaUrlAllowlist`。

支持的白名单形式包括：

- 主机名
- 泛域名
- 主机加端口
- 单个 IP
- CIDR 网段

## 出站媒体主机读取边界 `mediaLocalRoots`

发送本地媒体时，OpenClaw 宿主会把允许读取的沙箱目录通过 `mediaLocalRoots` 传给插件。插件按以下规则决定媒体如何被读取：

- **调用方提供的路径一律不直读**：无论是否配置 `mediaLocalRoots`，插件都不会自行打开调用方（含模型产出）给出的主机路径，而是把路径与授权 roots 一起交给 runtime media bridge，由宿主执行边界判定 —— 包括目录包含性、`workspace-<agent>` 的 sibling 隔离、硬链接与文件系统根拒绝等规则。插件不再复刻这套策略，避免随宿主演进产生分歧。
- **`mediaLocalRoots` 的作用**：作为授权参数传递给 bridge。回复链路（AI 卡片图片、Markdown 本地图片、附件投递）会带上宿主导出的 agent-scoped roots（`getAgentScopedMediaLocalRoots(cfg, agentId)`），因此工作区内的媒体可以正常发送。
- **未配置 `mediaLocalRoots`**：bridge 按宿主默认 roots 判定；`workspace-<agent>` 这类需要显式 scoped 授权的路径会被 `path-not-allowed` 拒绝。
- **未配置与显式空数组 `[]` 语义不同**：未配置时 bridge 回落到宿主默认 roots（`localRoots ?? getDefaultLocalRootsCore()`）；显式传 `[]` 表示**不授权任何普通本地 root**，不会启用默认 roots，对普通本地路径比未配置更严格。
- **插件自身生成的临时媒体**：远程 URL 下载、语音转码与 staging 产生的文件由插件直接读取（`O_NOFOLLOW`，读取后清理）；这些路径由插件产出，不受调用方控制。
- **语音消息**：需要转码时先经 bridge 读取源文件字节，再写入插件自有临时文件交给 ffmpeg/ffprobe；`.ogg` / `.amr` 的时长探测同样先把源文件落到插件自有临时文件再调用 ffprobe。
- **升级注意（行为变更）**：此前配置了 `mediaLocalRoots` 时，位于允许目录内的主机文件由插件直接读取；现在统一经 runtime media bridge 读取，并把同一份 roots 传给 bridge。若升级后出现本地媒体发送失败，请检查宿主是否为出站与回复链路提供了正确的 roots（尤其是 agent workspace 的 scoped 授权）。

> `mediaLocalRoots` 由 OpenClaw 宿主提供，不是 `channels.dingtalk` 的配置项；如需调整允许范围，请在宿主侧的媒体访问配置中修改。

## 凭据解析（SecretInput）

`clientSecret` 支持普通的 `env` / `file` SecretInput 引用，解析过程遵循以下边界：

- `env` 引用必须先通过宿主只读路径授权，规则与宿主完全一致：
  - provider 在 `secrets.providers` 中声明为 `source: "env"` 且 `allowlist` 包含该 `id` → 通过
  - provider 声明为 `source: "env"` 但**省略 `allowlist`** → 该 provider 对**任意** `id` 放行，**不做白名单限制**
  - provider 是宿主内置的默认 env provider（`secrets.providers` 中无同名项）→ 按宿主内置默认规则判定
  - 都不满足 → 未授权
- 通过授权后，**环境变量的实际读取由宿主 SDK 完成**：插件只把引用本身交给
  `openclaw/plugin-sdk/secret-ref-readonly` 的 `resolveReadOnlyEnvSecretRef`，由宿主读取该引用对应的**单个**变量并交回结果。插件代码不会自己访问进程环境，也不会把整个 `process.env` 交给任何解析器
- 未通过授权的引用判定为 blocked；已授权但变量未设置或为空判定为未解析。两者都在发起任何 DingTalk API 请求前抛出本地错误，并在日志中给出 `source` / `provider` / `id` 与对应的修复指引
- `file` 引用只通过 `secrets.providers` 的文件 provider 读取，`id` 不会被当作本地路径；密钥文件需要位于受信状态目录并满足宿主权限校验

> **务必显式配置 `allowlist`**：省略 `allowlist` 不是“更安全”，而是让该 env provider 授权所有环境变量名。

## 环境变量读取范围

插件**源码中直接读取**的环境变量只剩一项非凭据例外：

| 环境变量 | 用途 | 说明 |
| --- | --- | --- |
| `DINGTALK_CARD_TEMPLATE_ID` | 覆盖内置 AI 卡片模板 ID | **非凭据例外**：该值是钉钉卡片模板 ID，不是密钥；默认值为内置模板，未设置时不读取任何其它变量 |

`clientSecret` 的 `env` SecretInput 引用**不再由插件读取**：单键读取发生在宿主只读解析器内部（见上一节）。发布前的 `scripts/verify-runtime-package.mjs` 会用语法树校验构建产物（`scripts/ambient-env-guard.mjs`）：除上表例外外，任何进程环境读取都会直接失败，且 `process?.env`、`process["env"]`、`globalThis.process.env`、`const { env } = process` 等等价写法、以及 `node:process` 的 `env` 导入都在拒绝范围内。

除该例外外，插件源码不直接读取宿主环境变量。底层库（例如 HTTP 客户端）可能会按自身约定读取代理类环境变量，这属于宿主既有行为，不受本插件控制。

## Gateway RPC 能力边界

插件暴露的 `dingtalk.docs.*`、`dingtalk-connector.docs.*` 文档 RPC 和 `dingtalk-connector.sendToUser/sendToGroup/send` 主动发送 RPC 依赖宿主 Gateway 信任模型：能调用这些 RPC 的，是已获得 OpenClaw Gateway 访问权的调用方；插件层不做二次调用方身份认证。

可以通过 `channels.dingtalk.gatewayCapabilities` 收窄影响面：

- `gatewayCapabilities.tools.docs = false`：关闭全部 docs RPC
- `gatewayCapabilities.tools.proactiveSend = false`：关闭全部主动发送 RPC
- `gatewayCapabilities.docs.allowedSpaceIds`：文档空间白名单，作用于 `create` / `list` / `search`（配置后至少一项；不携带 `spaceId` 的请求会被拒绝）
- `gatewayCapabilities.docs.allowedDocIds`：写入文档白名单，作用于 `append`（配置后至少一项）。只配 `allowedSpaceIds` 时 append 一律拒绝，因为调用方提供的 `spaceId` 无法证明目标文档所在空间
- `gatewayCapabilities.send.allowedTargets`：主动发送目标白名单（`user:*` / `group:*`；配置后至少一项）

能力开关与白名单默认不启用（保持向后兼容），但一旦配置即 fail-closed：空数组会被配置校验拒绝，运行时遇到"已配置但为空"的白名单按全部拒绝处理；多账号下账号级 `gatewayCapabilities` 与渠道级按子键合并，渠道级的限制不会被账号级局部配置静默移除。

详见 [Gateway RPC 兼容层](gateway-rpc.md)。

## 适用建议

- 对生产环境，优先最小化开放范围
- 对高风险消息发送，优先显式目标 ID
- 对 owner 命令与本地状态修改命令，明确限制来源
- 使用 `env` 引用时，在 `secrets.providers` 中显式配置 `allowlist`，只放行需要的变量名

## 相关文档

- [配置项参考](configuration.md)
- [钉钉权限与凭证](../getting-started/permissions.md)
- [消息类型支持](../features/message-types.md)
