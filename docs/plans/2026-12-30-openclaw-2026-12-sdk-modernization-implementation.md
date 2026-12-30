# OpenClaw 2026.12 SDK 现代化与宿主版本抬升实施计划

**Date:** 2026-12-30  
**Design Doc:** [`docs/spec/2026-12-30-openclaw-2026-12-sdk-modernization-design.md`](../spec/2026-12-30-openclaw-2026-12-sdk-modernization-design.md)  
**Target Floor:** `peerDependencies` / `minHostVersion` / `compat.pluginApi` = `>=2026.11.4`  
**Target Build Pin:** `devDependencies.openclaw` / `build.openclawVersion` = `2026.12.24`  
**Target Node Engine:** `>=24.16.0 <25 || >=26.1.0`

---

## 阶段总览

| 阶段 | 范围 | 是否破坏 `<2026.11.4` | 门禁 |
| --- | --- | --- | --- |
| Phase 0 | 依赖、引擎、Manifest、契约测试基线切换 | 是（抬升宿主下限至 `>=2026.11.4`） | `pnpm install` + 基线错误清单锁定 |
| Phase 1 (P0) | `AgentsConfig.entries`、异步 SQLite Session API、`index.ts` 入口类型、`wrapExternalContent` 测试 | 是（移除同步 SQLite 与旧 `agents.list` 依赖） | `type-check` / `lint` / `test` 全绿 |
| Phase 2 (P1) | `ChannelPromptContext`、`toInboundMediaFacts`、`agent-scope-runtime`、`channel-setup`、冗余 augmentation 清理、`assets/icon.png` & manifest 规范化 | 否（全量兼容 `>=2026.11.4`） | `type-check` / `lint` / `test` / `build` / `pack:check` / `plugin-inspector` |
| Phase 3 | 跨版本验证（`2026.11.4`、`2026.11.35`、`2026.12.24`）+ 钉钉真机验证 + 用户文档同步 | 否 | 全矩阵绿灯 + 真机 Checklist 验收 |

---

## Phase 0：依赖与版本契约切换

1. 更新 `package.json`：
   - `devDependencies.openclaw`: `"2026.8.1"` → `"2026.12.24"`
   - `peerDependencies.openclaw`: `">=2026.8.1"` → `">=2026.11.4"`
   - `openclaw.compat.pluginApi`: `">=2026.8.1"` → `">=2026.11.4"`
   - `openclaw.build.openclawVersion`: `"2026.8.1"` → `"2026.12.24"`
   - `openclaw.install.minHostVersion`: `">=2026.8.1"` → `">=2026.11.4"`
   - `engines.node`: `">=22.22.3 <23 || >=24.15.0 <25 || >=25.9.0"` → `">=24.16.0 <25 || >=26.1.0"`
2. 更新 `pnpm-lock.yaml`（执行 `pnpm install`）。
3. 同步版本契约测试与文档徽章：
   - `tests/unit/sdk-import-structure.test.ts`（L90–L93）
   - `tests/unit/plugin-manifest.test.ts`（L228–L231）
   - `tests/unit/docs-homepage-badges.test.ts`（L17）及对应 `README.md` / `docs/index.md` 徽章

---

## Phase 1 (P0)：修复编译阻断与 2027.1 同步 SQLite 移除

### 1.1 统一 `AgentsConfig.entries` 读取层

- 在 `src/platform/config.ts` 新增纯函数 `listConfiguredAgents(cfg: OpenClawConfig)`，读取 `cfg.agents?.entries`（`Record<string, AgentEntryConfig>`）并归一化为携带 `id` 的有序数组。
- 替换以下 5 处对已移除 `cfg.agents?.list` 的直接访问：
  1. `src/card/task-model-metadata.ts`（L38–L39）：按 `agentId` 从 `entries` 读取 `model` 与 `thinkingDefault`。
  2. `src/gateway/inbound-handler.ts`（L1102）：向子 Agent 路由/显示名逻辑透传归一化后的 agent 列表。
  3. `src/targeting/agent-name-matcher.ts`（L99）：基于 `listConfiguredAgents(cfg)` 解析 `mainAgentId` 与 `@agent` 名称/ID 匹配。
  4. `src/targeting/agent-routing.ts`（L114）：判断是否配置了 agents 时改为检查归一化列表非空。
  5. `src/platform/config.ts`（L392）：移除 `(cfg as any)?.agents?.list`，改用强类型 helper。
- 更新对应单测中的 fixture 配置（如 `tests/unit/agent-name-matcher.test.ts`、`tests/unit/agent-routing*.test.ts`、`tests/unit/task-model-metadata.test.ts`、`tests/unit/config*.test.ts`），改用 `agents: { entries: { ... } }`。

### 1.2 迁移同步 SQLite Session API → 异步版

- `src/gateway/inbound-handler.ts`（L1845）：
  - `rt.channel.session.readSessionUpdatedAt(...)` → `await rt.channel.session.readSessionUpdatedAtAsync(...)`
- `src/gateway/channel-gateway.ts`（L299）：
  - `runtime.agent.session.listSessionEntries(...)` → `await runtime.agent.session.listSessionEntriesAsync(...)`
  - 确认返回值仍按 `{ entry }` 结构迭代，并在 `startAccount` 异常捕获块内正确 `await`。
- 同步更新所有测试 mock 中的 `readSessionUpdatedAt` → `readSessionUpdatedAtAsync`、`listSessionEntries` → `listSessionEntriesAsync`。

### 1.3 修复 `index.ts:476` 入口定义类型

- 移除 `const pluginDefinition: OpenClawPluginDefinition = { ...dingtalkEntry, ... }` 的错误类型标注（保留 `typeof dingtalkEntry` / `DefinedChannelPluginEntry<typeof dingtalkPlugin>`）。
- 核对 `defineChannelPluginEntry` 的 `registerCapabilities` 在 `tool-discovery` / `discovery` / `full` 三种 `registrationMode` 下的行为，确保 `dingtalk_ask_user_question` 仅在预期时机注册且不触发多余的 Gateway RPC 注册。

### 1.4 更新 `wrapExternalContent` 信任边界测试

- 更新 `tests/integration/ask-user-question-trust-boundary.test.ts`，适配 OpenClaw `2026.9.8+` 新版单行外部内容安全提示文案，保持对不可信边界语义与注入防护的严格校验。

---

## Phase 2 (P1)：弃用 API 迁移与包/清单现代化

### 2.1 `MsgContext` 现代化

- `src/gateway/inbound-handler.ts`（L1900）：
  - `UntrustedContext` → `ChannelPromptContext`（核对类型数组签名及 `quoted-context.ts` 单测/集成测试断言）。
- `src/gateway/inbound-handler.ts`（L1916–L1921）：
  - 引入 `toInboundMediaFacts`（来自 `openclaw/plugin-sdk/channel-inbound`），将下载后的入站媒体数组转换为有序 `media` 事实字段传入 `finalizeInboundContext`，替换已弃用的平行 `MediaPath / MediaType / MediaUrl / MediaPaths / MediaUrls / MediaTypes`。
  - 同步更新入站媒体相关单测/集成测试断言，确保单图、多图富文本、语音、文件附件行为完全等价。

### 2.2 子路径收敛与冗余补丁清理

- `src/gateway/channel-gateway.ts`（L2）：`listAgentIds` 改从 `openclaw/plugin-sdk/agent-scope-runtime` 导入（脱离已弃用宽 barrel `agent-runtime`）。
- `src/platform/onboarding.ts`（L3）：`ChannelSetupInput` 等 setup 类型改从 `openclaw/plugin-sdk/channel-setup` 导入。
- 验证 `src/platform/plugin-sdk-channel-actions-augment.ts` 在 `openclaw@2026.12.24` 下是否已冗余；若 `openclaw/plugin-sdk/channel-actions` 原生 `jsonResult` 类型与 `ChannelMessageActionAdapter["handleAction"]` 完全兼容，则删除该文件并确认 `type-check` / `build:types` 通过。
- 在 `tests/unit/sdk-import-structure.test.ts` 中补充防回退守卫：禁止生产代码重新引入 `openclaw/plugin-sdk/agent-runtime` 及同步 `readSessionUpdatedAt(` / `listSessionEntries(` 调用。

### 2.3 Manifest、图标与静态检查

- 新增 `assets/icon.png`（512×512 PNG，≤ 512 KiB），并在 `package.json#files` 中声明 `"assets/icon.png"`，消除 `@openclaw/plugin-inspector` 的 `package-icon-missing` 告警。
- 更新 `openclaw.plugin.json`：
  - 新增 `"categories": ["channels"]`；
  - 评估并将顶层 `configSchema.additionalProperties` 收紧为 `false`（确认 `tests/unit/plugin-manifest.test.ts` 及现有配置无回归）。
- 运行 `npm exec --yes @openclaw/plugin-inspector@0.5.3 -- check --plugin-root . --openclaw ./node_modules/openclaw --json` 核验告警清零（仅剩非本仓库归属的 core/inspector 项）。

---

## Phase 3：跨版本验证、文档同步与真机验收

### 3.1 自动化验证矩阵

- [ ] `pnpm run format:check`
- [ ] `pnpm run type-check`
- [ ] `pnpm run lint`
- [ ] `pnpm test`
- [ ] `pnpm run build && pnpm run pack:check`
- [ ] 宿主下限兼容实测：在 `openclaw@2026.11.4`（下限）与 `openclaw@2026.11.35`（`extended-stable`）类型/运行时下验证 `type-check` 与测试通过，确保不意外依赖 `2026.12.x` 独有符号。
- [ ] `@openclaw/plugin-inspector` 静态检查无新增插件侧告警。

### 3.2 用户与贡献者文档同步

- 更新 `docs/user/getting-started/configure.md`、`docs/user/getting-started/update.md`、`docs/user/reference/configuration.md`、`docs/contributor/card-extensions.md` 中对最低宿主版本（`2026.8.1` → `2026.11.4`）与 Node.js 版本要求的说明，保持 `README.md` 简洁。

### 3.3 钉钉真机验证清单（遵循 `skills/dingtalk-real-device-testing/SKILL.md`）

前置步骤：切换到本分支 → `pnpm run build:runtime` → `openclaw gateway restart` → `openclaw channels status --probe --json` 确认 `channels.dingtalk.running=true` 且 `channelAccounts.dingtalk[0].connected=true`。

1. **启动期历史会话 Peer 恢复（`listSessionEntriesAsync`）**：重启网关观察 `gateway.log`，确认无 `Failed to restore peer IDs` 告警，且既有群聊/单聊目标可通过 `openclaw message send --channel dingtalk --target '<target>' --message '<probe>' --json` 正常解析投递。
2. **入站上下文时间戳与引用上下文（`readSessionUpdatedAtAsync` + `ChannelPromptContext`）**：在钉钉群聊引用历史消息并 `@机器人` 提问，确认回复准确命中引用内容，且日志无 `DEP_PLUGIN_SDK` / `DEP_SESSION_PERSISTENCE` 弃用告警。
3. **入站多模态附件（`toInboundMediaFacts` + `media`）**：在钉钉单聊与群聊分别发送单张图片、富文本多图及文档附件，确认 Agent 能正确读取所有附件内容并回复。
4. **多 Agent 路由与 AI Card 状态栏模型元数据（`AgentsConfig.entries`）**：在配置 `agents.entries` 的宿主机上，于钉钉群 `@指定Agent` 发送消息，确认正确路由到目标 Agent 会话且 AI Card 页脚状态栏正确展示模型与 effort。
5. **交互式问答卡工具发现与回调（`index.ts` 入口定义）**：在钉钉触发 `dingtalk_ask_user_question` 表单卡片，确认卡片正常下发、提交答案后能继续推进原会话且信任边界包裹正常。

收尾：测试完成后恢复宿主机原有插件路径与临时 `~/.openclaw/openclaw.json` 改动并重启网关。
