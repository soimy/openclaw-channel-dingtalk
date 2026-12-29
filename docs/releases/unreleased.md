# 待发布变更

## 修复

- [#515](https://github.com/soimy/openclaw-channel-dingtalk/pull/515) 修复群聊多层引用只检查第一层发送者的问题。`allowlist` 和 `allowlist_quote` 按当前群发送者白名单逐层检查，遇到未获准或身份不明的群成员即停止。`allowlist_quote` 允许直接引用名单外成员的消息和附件，后续通过检查的内容仍可保留。
- 被过滤的群聊引用不再通过空正文预览、图片或附件摘录进入本次回复上下文。群发送者名单的优先级与入站检查一致。默认模式仍为 `all`。详见[配置项参考](https://dingtalk-channel.nanoo.app/user/reference/configuration#关于-contextvisibility)。
