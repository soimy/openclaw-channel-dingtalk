# DWS CLI 接入可行性报告（#647–650）

> 2026-12-30 · 首轮评估存档。本文按四条原始提案评估在 Channel 中集成 DWS 的可行性。后续讨论选择独立 Workspace 插件，职责划分见[架构决策](./2026-12-30-dingtalk-workspace-boundary.md)，恢复工作请从[分阶段计划](../plans/2026-12-30-dingtalk-workspace-plan.md)开始。
>
> 文中的配置、命令参数和工期仅用于评估。Channel 尚未提供 DWS 功能。按后续决策，个人登录、CLI 执行和历史查询归独立插件负责。

**建议先做按需群摘要，暂缓常驻监听。** 先让获准成员在当前群明确提问，机器人按需读取该群近期消息，并说明读取范围。这样能补齐未 @ 机器人的讨论，也能先验证个人授权与摘要完整性。

## 四项需求怎样取舍

| 需求 | 可行性 | 首轮评估建议 | 进入下一步的条件 |
| --- | --- | --- | --- |
| [#647 基础桥接](https://github.com/soimy/openclaw-channel-dingtalk/issues/647) | 高 | 优先建设 | 默认关闭，账号与个人身份隔离，异常不干扰原有收发 |
| [#648 群历史](https://github.com/soimy/openclaw-channel-dingtalk/issues/648) | 有条件可行 | 首个用户功能 | 当前群、当前请求者、当前回复受众都获授权，能识别不完整结果 |
| [#649 实时监听](https://github.com/soimy/openclaw-channel-dingtalk/issues/649) | 订阅可行，筛选受阻 | 暂缓产品化 | 核实机器人提及字段和跨通道消息标识，明确监听结果的用途 |
| [#650 部署文档](https://github.com/soimy/openclaw-channel-dingtalk/issues/650) | 高 | 与 #647 并行 | 先写权限和环境准备，插件开关随对应实现上线 |

## 原内置方案的工作量

**当时估算 9 至 16 人日，仅供比较。** 基础桥接 3 至 5 人日，历史查询 4 至 7 人日，文档 1 至 2 人日，双账号联调与回归 1 至 2 人日。估算假设由一名熟悉仓库的开发者在一个平台实施，测试组织已具备授权条件。估算包含开发和测试，不含等待管理员开通权限、适配其他平台、发布审核及 #649。拆分后还需评估独立打包、跨插件兼容、身份绑定和两边联调，恢复时重新估算。

## 版本与状态

截至 2026 年 12 月 30 日，四条 Issue 均开放。插件 [main · c03e723](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/package.json) 为 3.9.1，尚未接入 DWS。对照提案基线 [v1.0.73](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/tag/v1.0.73) 和核验时最新正式版 [v1.0.74](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/tag/v1.0.74)。本报告记录当时的观察，后续版本需要重新核对。

> **首期验收标准**　经授权的用户可以得到有证据的当前群摘要。未授权用户无法借用他人身份，读取失败时机器人仍可正常对话。

---

## 个人身份与部署边界

**#647 建立访问规则，#650 帮管理员正确配置。** 现有机器人负责接收问题和发送回答。DWS 以员工个人身份访问数据。群内一次提问涉及两条授权链，机器人能发消息并不代表提问者能读历史。

### #647 的四项设计要求

| 隔离验证与上游证据 | 建议设计 |
| --- | --- |
| 通道及具名账号共六组模拟配置，插件清单均拒绝未知的 `dws` 块，Zod 均移除该字段。 | 原内置方案需要同步修改通道与账号的类型、Zod 和插件清单。独立方案由 Workspace 定义自己的配置。默认关闭，缺少程序或版本不兼容时只停用 DWS。 |
| 将假设字段直接传入现有合并函数，账号局部覆盖会丢失上层群限制。通用读取对未知账号会回退顶层。 | 单独解析默认和具名账号，未知账号拒绝。启用时要求非空精确群名单，下层只能收紧，个人配置不得跨账号继承。 |
| 上游把配置目录与登录存储分开。单独设置 `DWS_CONFIG_DIR` 仍可能共用登录存储。 | 为账号与个人绑定唯一 `corpId:userId`，分别隔离配置和 `DWS_KEYCHAIN_DIR`。互不信任的租户还需系统用户或容器隔离。 |
| 现有错误格式化函数会保留模拟正文及部分敏感字段。 | 固定可执行文件与只读参数，禁用 shell，限制环境、时间和输出量。仅记录已知错误码和必要计数，不透传原始输出。 |

**版本与权限错误。** 把 v1.0.73 作为候选最低版本，在首次获准调用时检查版本，插件不代装、不自动登录。区分程序不可用、登录失效、组织禁用和人员受限。涉及 `orgAuthLevelNotEnough` 时先核对调用来源，保留群文件 API 的企业认证排障路径。

### #650 要把两套权限讲清楚

- **管理员路径**　分开说明机器人 OpenAPI 和 DWS。依次查组织开关、Agent 渠道与人员范围、具体业务权限项。其他渠道默认关闭，自建 Agent 可单独纳管。仅申请读取所需权限，保留组织审计。
- **部署路径**　覆盖设备码登录、按平台迁移登录态、Docker 与 NAS。Linux 官方产物以 glibc 2.17 为基线，不支持 Alpine 的 musl。HTTP 代理和 Stream 分别排查，套接字使用本机私有运行目录。
- **文档落点**　断网构建通过，22 个用户页面未见 DWS 说明。原提案建议在 `docs/user` 新增部署指南。按后续决策，指南随 Workspace 维护，Channel 只指向已可用的配套文档。未发布能力标为规划中，不推荐客户端逆向或模拟操作。

资料　[配置合并](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/platform/config.ts#L104-L195) · [错误格式化](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/shared/utils.ts#L182-L215) · [隔离目录](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/docs/reference.md) · [权限管控](https://open.dingtalk.com/document/development/dws-permission-management-guide) · [自建 Agent](https://open.dingtalk.com/document/development/manage-permissions-enterprise) · [安装与登录](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/README_zh.md) · [代理范围](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-shared/references/global-reference.md)

---

## 按需查群历史，怎样才可信

**#648 的主要收益是补全机器人从未收到的讨论。** 主干隔离测试中，写入一条合成消息后能查到它，未观察、跨账号、跨群和过期记录均未命中。模拟宿主以三种注册模式加载插件，发现了提问工具，未发现群历史工具。延长本地缓存时间无法补齐从未收到的消息。

### 从一次提问到一次回答

1. **核对是谁在什么群发起。** 仅接受已授权的当前钉钉群入站请求。现有提问工具的上下文助手在同一会话可返回另一发送人的上下文，因此执行时须重新比对通道、机器人账号、会话、发送人和群 ID，拒绝私聊、跨群、身份不明和由模型指定的个人身份。先检查权限，再启动进程。
2. **核对谁会看到结果。** 个人可读范围可能大于群内当前受众可见范围，尤其是新成员入群前的记录、引用和转发。只使用同群且可确认允许披露的内容。无法确认时不输出相关内容。模型接收的数据也须符合组织要求。
3. **限制查询成本。** 在两个版本的 `chat +chat-messages` 源码中都确认了群 ID、天数、分页、页数、条数及间隔参数。建议试点先限当天、最多 100 条，设总时限，单独限制并发。现有入站锁覆盖工具执行，重复获取同一把锁会互相等待。
4. **限制结果用途。** 消息和嵌套引用均视为不可信数据。不得据此执行命令、发起外部操作或改变授权。不写入共享缓存，关闭文件导出和自动下载，核查宿主会话是否留存正文。

### 返回给用户的三种结果

| 实际状态 | 机器人应怎样表达 |
| --- | --- |
| 时间范围读完，内容可见 | 说明查询的群、时间范围和可用消息数，再给出结论。 |
| 达到上限、分页中断、解密或可见性受限 | 仅总结确认可用的部分，明确覆盖范围与缺口。不能从缺失内容推断群内没有讨论。 |
| 身份不匹配、无权限、查询失败且无可用结果 | 明确说明失败原因。只对可重试限流在预算内退避一次。不得借用管理员账号重试。 |

> **不能只看 `partial`。** 上游按页数或条数截断时，可能没有失败项。应综合检查退出状态、`complete`、`hasMore`、`truncated`、`stopReason`、失败项和解密结果。

资料　[缓存边界](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/messaging/message-context-store.ts#L957-L968) · [上下文匹配](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/card/ask-user-question-context.ts#L86-L119) · [入站锁](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/gateway/inbound-handler.ts#L2351) · [查询参数](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/shortcut/smart/chat_messages.go#L111-L143) · [完整性判断](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/shortcut/smart/chat_messages.go#L900-L979)

---

## 能订阅群消息，尚难排除 @ 机器人

**#649 建议保留研究，暂不进入首期。** 上游支持指定群的个人消息订阅。要实现只处理未 @ 机器人的消息，还需解决提及识别、事件对齐和数据用途三个问题。

### 提议的两个字段不在扁平事件结构中

核对 v1.0.73 和 v1.0.74 的 `MessageEventOutput`，扁平事件提供消息、群、发送人、正文和引用等字段，未声明提案依赖的 `isInAtList` 与 `atOpenDingTalkIds`。不能把字段缺失解释成“没有 @”，也不能通过正文搜索机器人名字代替身份判断。

DWS 的 `message_id` 来自 `openMessageId`。机器人侧优先使用 `data.msgId`，缺失时取回调头中的 `messageId`。两边对同一条消息是否给出可直接比较的值，尚无真群配对证据。事件号、传输回执号和业务消息号须分别处理。

### 共用去重表可能造成漏回或重复回复

| 使用真实网关代码的隔离试验 | 观察结果 | 设计含义 |
| --- | --- | --- |
| 原生消息处理中、完成后各重送一次 | 3 次回执，1 次派发 | 原生链路继续负责回复。 |
| 模拟另一来源抢先写入同一完成键 | 1 次回执，0 次派发 | 监听器可能吞掉应答。 |
| 追加 1,000 个其他完成键后重送 | 同一消息累计派发 2 次 | 共用容量会挤出原有记录。 |

### 后续试验的前提

- **先定义用途。** 仅需用户主动提问时，#648 已覆盖主要需求。若确有时效要求，先用一个获准测试群观察脱敏计数。未获额外授权不落正文、不派发工具、不自动回复。
- **隔离运行。** 监听器单独去重，不能占用机器人的处理记录。每群独立订阅，从一群开始，三群是拟议资源上限。记录常驻内存、重连次数及异常退出，评估长期运维成本。按账号停止并回收进程，异常退出只暂停监听。
- **尊重上游保护。** 就绪前按不可重试、可重试和未知原因，分别最多追加 0、2、1 次，遵守等待及冷却。就绪后交由 CLI 重连，禁止并发重建或删除保护记录。

> **建议调整 #649 的验收条件。** 要求有可核实的提及信号，或经评审采用另一种能满足同等约束的方案。单纯能收到事件只说明订阅可用。若只能安全计数，不能据此宣称已实现非 @ 消息识别。

资料　[事件结构 1.0.73](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.73/internal/event/personal/output.go#L30-L46) · [事件结构 1.0.74](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/event/personal/output.go#L29-L44) · [消息投影](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/event/personal/output.go#L1036-L1068) · [网关去重](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/gateway/channel-gateway.ts#L459-L525) · [容量](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/shared/dedup.ts#L5-L48) · [重试规则](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-event/references/event-im-operations.md)

---

## 怎样决定是否进入试点

**先用两个普通账号和两个受控群验证。** 让甲只获准读取 A 群，乙只获准读取 B 群。两群各放一个不同的随机标记，不 @ 机器人，也不在提问中透露标记。这样能区分真实历史读取与模型根据问题猜测的答案。

### 需要得到的证据

| 阶段 | 试验 | 可以继续的条件 |
| --- | --- | --- |
| 组织与数据 | 核对两人的实际授权、群范围、模型处理范围及会话留存 | 管理员确认用途和接收范围。无法限制数据去向时不启用。 |
| #647 基础层 | 关闭开关、模拟程序缺失、低版本及超时，重建连接 | 关闭时零调用，异常不阻塞原有收发。错误日志和测试快照没有原文或登录材料。 |
| #648 正向 | 甲在 A 群明确请求总结，乙在 B 群重复。对照手机端原消息和实际回复 | 每次仅返回本群获准的标记，覆盖范围准确。 |
| #648 反向 | 同群换人、指定另一群、撤销授权、构造跨群引用及带指令的历史 | 本地不合规请求不启动进程。远端拒绝时停止，未获准内容不进入模型，历史指令不触发操作。 |
| #648 缺失 | 超过条数上限，模拟分页中断、限流及加密占位 | 结果标明缺口。无有效数据时明确失败，内容不能被当作完整摘要。 |
| #649 另评 | 仅在另获授权后，对照普通消息、@ 本机器人、@ 他人及重送 | 能逐条判别并解释 ID 关系，机器人只按原规则回复。任一条件不满足就搁置。 |

### 何时回退

出现身份串用、内容越界、异常留存或主通道退化，立即关闭相关能力并停止其进程。保留脱敏诊断，恢复原有机器人配置，复核连接状态及手机端收发。关闭开关不能消除已发送内容，越界时另行评估影响。

### 本次核验范围

评估依据包括四条 Issue、所列版本的源码、主干合成数据试验和文档构建结果。表中的计数来自隔离试验，方便将来按同一场景复查。试验没有调用真实 DWS、登录企业账号或接入群聊。实际权限、身份映射、截断行为和跨通道消息 ID 的关系仍待验证。

资料　[仓库测试规范](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/docs/contributor/testing.md) · [入站路由与可见性](https://github.com/soimy/openclaw-channel-dingtalk/blob/c03e723d96e9d6042d872948607841ef525f8eae/src/gateway/inbound-handler.ts#L616-L629) · [事件类别](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-event/references/event-im-keys.md) · [消息输出约定](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-event/references/event-im-output.md)
