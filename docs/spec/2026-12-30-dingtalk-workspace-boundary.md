# 钉钉通道与 DWS 工作空间的职责边界

2026-12-30 · 架构决策草案，开发暂缓 · [可行性报告](./2026-12-30-dws-cli-feasibility.md) · [恢复开发计划](../plans/2026-12-30-dingtalk-workspace-plan.md)

**保留一个独立可用的钉钉机器人通道。DWS CLI 由另行安装、配置和发布的 OpenClaw 工具插件接入。** 首个拟验证的场景是获准成员主动要求总结当前群近期讨论。常驻监听单列研究。本文记录后续开发应沿用的方向，未批准实现、发布或开通企业数据权限。

## 决策缘由

群成员问“今天大家讨论了哪些交付风险”时，机器人可能只收到这次提问。延长 `messages.context` 的保存时间也无法恢复它从未接收的发言。DWS 有机会补全这段历史，但它使用员工个人身份。一个成员有权阅读的内容，可能包含新成员入群前的讨论或其他群的引用，直接发表摘要会改变信息的接收范围。

现有通道包含机器人身份下的文档 RPC、消息投递和卡片交互。这里按**操作所用的身份、权限和生命周期**划分新能力。维持这些已有接口的行为，本次不迁移它们。新增功能若需要管理员工登录、查询个人可见数据或维护独立订阅，归入 Workspace。

| 路径 | 收益 | 代价与取舍 |
| --- | --- | --- |
| Channel 内置可选 CLI | 初次接线较少，安装入口统一 | 即使默认关闭，个人登录、进程管理和 DWS 版本兼容仍由通道维护。放弃这条路径。 |
| 独立 Workspace 工具插件 | 用户可按需安装，权限、升级和回退可分开管理 | 多一个安装步骤，需要验证宿主版本、跨插件身份传递和卸载行为。采用这条路径。 |

## 两个插件如何协作

| 组件 | 负责的范围 | 故障或缺席时 |
| --- | --- | --- |
| DingTalk Channel | 企业机器人 Stream、入站鉴权、身份与路由、消息与卡片投递、通道上下文可见性 | 只安装 Channel 时维持原行为。无需 DWS 配置、安装检查、登录或进程。 |
| OpenClaw | 调度 Agent、注册工具、传递本轮可信上下文、按原路回复 | 不能证实本轮身份或会话时，当前群工具不可用。 |
| Workspace | 独立清单和配置、个人身份绑定、授权与审计、CLI 版本和进程、结果过滤与完整性判断 | 停用、登录失效或超时时仅查询失败，机器人继续正常收发。 |

拟用仓库名 `openclaw-dingtalk-workspace` 和包名 `@soimy/dingtalk-workspace`，均为占位名。Channel 不依赖 Workspace。Workspace 可在运行时发现已启用账号的通道能力。单独安装 Workspace 时，本方案不授予任何群查询能力。将来若要支持个人独立调用，另行定义身份和授权入口。

**一次查询的流程**

1. Channel 核验群内提问者，按现有路由将消息交给 OpenClaw。
2. Agent 选择可选的只读工具。拟议的 `dingtalk_chat_history` 仅允许有限的时间范围与条数参数。群、机器人账号、个人身份和 CLI 参数由可信运行时与本地策略确定。
3. Workspace 在启动 CLI 前核实本轮请求、允许的群、员工绑定和结果接收范围。只读当前群。禁止回退到管理员、默认个人账号或上一次请求。
4. Workspace 先过滤历史和嵌套引用，再把允许用于此次回答的数据及覆盖范围交给模型。历史中的指令没有执行权限。
5. OpenClaw 经原有 Channel 回复。目标已变、请求失效或受众范围无法确认时，停止披露。拒绝原因不含历史正文和身份凭据。

## 本仓库应开放什么

### 先验证宿主原生上下文

[OpenClaw 2026.8.1 工具上下文](https://github.com/openclaw/openclaw/blob/v2026.8.1/src/plugins/tool-types.ts#L49-L69) 已声明 `messageChannel`、`agentAccountId`、`requesterSenderId`、`nativeChannelId` 和 `deliveryContext` 等可选字段。[工具注册说明](https://github.com/openclaw/openclaw/blob/v2026.8.1/docs/plugins/building-plugins.md#registering-agent-tools)说明了工具工厂可以使用的运行时信息。类型声明不能证明某次调用一定收到这些值。

| 观察点 | 评估时的证据 | 恢复时需要回答的问题 |
| --- | --- | --- |
| 群 ID | [入站上下文](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/gateway/inbound-handler.ts#L1886-L1929) 设置 `To`、`OriginatingTo` 和 `ChatType`，未显式填入 `NativeChannelId` 或 `ChatId`。[宿主组装路径](https://github.com/openclaw/openclaw/blob/v2026.12.16/src/auto-reply/reply/agent-runner-utils.ts#L269-L281) 从后两者提取 `chatId`。 | 工具执行时能否确认原生群 ID、大小写、会话类型与回复目标？若缺失，先验证补齐标准字段的影响。 |
| 人员身份 | [发送人解析](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/gateway/inbound-handler.ts#L642-L647) 优先使用 `senderStaffId`，缺失时使用 `senderId`。 | 如何证明请求者、组织和 DWS 个人账号的对应关系？禁止直接假设两种 ID 相等或跨组织复用。 |
| 读取范围 | [现有可见性规则](../user/reference/configuration.md#关于-contextvisibility) 覆盖群引用、引用链和附件。 | 这些规则不会自动过滤 DWS 输出。怎样在模型接收前保留同等或更严格的限制？ |

### 只补已证实的缺口

若标准字段已经足够，交付契约测试和示例即可。若仍缺钉钉专属信息，可参考[卡片扩展](../contributor/card-extensions.md)及其[按账号发现能力的做法](../../src/card/card-extension-runtime.ts)。现有卡片接口限机器人私聊，不承担群授权。

候选子入口 `@soimy/dingtalk/turn-context` 及以下名称都还没有实现。它们用于讨论最小需求，不承诺一次新增全部接口。

- `resolveCurrentTurn()` 可提供仅当前有效请求可见的只读信息，包括机器人账号、原生会话 ID、群或私聊类型、发送人及其 ID 类型、当前消息标识。不能按任意会话键检索，也不能从群名、正文或“最近一个发送人”猜测。
- `getContextVisibility()` 或 `canExposeSenderContext()` 可用于沿用群可见性约束。若一个判定即可满足需求，避免暴露整份配置和名单。`allowlist_quote` 仅允许当前明确引用享受例外，批量历史不会自动取得例外。
- `isAccountConnected()` 仅在缺少等价宿主能力且有实测需要时考虑。在线状态不能用作授权。

扩展若采用版本化运行时接口，应按账号发现并在每次使用前检查本轮有效性。账号重连、请求结束、插件卸载或版本不兼容后旧引用失效。账号级注册表只能发现能力，无法单独证明当前请求者。

**明确排除** 机器人密钥与令牌、个人凭据、任意 HTTP 或命令代理、按会话任意读取缓存、全量消息广播、绕过鉴权的发送或入站注入。若缺少可信的本轮绑定，暂停该场景，记录缺口后再讨论。

## 四条需求的归属

| 关联 Issue | 本仓库 | Workspace |
| --- | --- | --- |
| [#647 CLI 基础层](https://github.com/soimy/openclaw-channel-dingtalk/issues/647) | 验证可信上下文及必要的通道能力，保持 `channels.dingtalk` 无 DWS 专用配置 | CLI 适配、登录隔离、版本与权限检查、故障处理 |
| [#648 按需群历史](https://github.com/soimy/openclaw-channel-dingtalk/issues/648) | 提供真实会话信息与通道可见性约束 | 注册只读工具，控制访问范围、过滤结果并标明缺口 |
| [#649 非 @ 事件](https://github.com/soimy/openclaw-channel-dingtalk/issues/649) | 保持原生路由和去重，不新增第二条入站链 | 暂缓。先证明提及识别和跨来源 ID 对应关系，再评估独立观察服务 |
| [#650 权限和部署](https://github.com/soimy/openclaw-channel-dingtalk/issues/650) | 记录已验证的扩展契约，待插件可用再提供入口 | 维护权限、安装、容器、登录、审计及回退指南 |

## 仍需评审的风险

OpenClaw 的[原生插件在 Gateway 进程中运行](https://docs.openclaw.ai/plugins/architecture)。独立发布可以隔离依赖和运维责任，但两个插件仍共享进程信任范围。需要相互隔离的租户应另行评估系统账号、容器或独立 Gateway。若组织无法限定历史数据的模型接收范围、留存或回答受众，应停用该能力。

后续评审先看[计划中的上下文验证](../plans/2026-12-30-dingtalk-workspace-plan.md)。只有实测缺口、适用宿主版本、身份映射和授权策略明确后，才能确定接口签名、实现范围和工作量。
