# OpenClaw 2026.8.1–2026.12.24 上游 API 变更分析与插件现代化设计报告

**Date:** 2026-12-30  
**Baseline:** `openclaw-channel-dingtalk` `main @ c03e723d96e9` (`v3.9.1`)  
**Upstream Reference:** OpenClaw `2026.8.1` → `2026.11.35` (`extended-stable`) → `2026.12.24` (`latest`)  
**Related PR:** Supersedes / extends `#643` (`chore(deps): bump openclaw to 2026.9.2, the advisory floor`)

---

## 1. 背景与目标

当前仓库（`v3.9.1`）仍锁定在 `openclaw@2026.8.1`（`devDependencies`、`peerDependencies`、`openclaw.compat.pluginApi`、`openclaw.install.minHostVersion` 均为 `2026.8.1`）。截至 2026-12-30，OpenClaw 上游已演进超过 4 个月，最新稳定版为 **`2026.12.24`**，`extended-stable` 轨道为 **`2026.11.35`**，并且存在即将到期的硬性移除大限：

- **2026-12-31 为同步 SQLite API 最终兼容日**，OpenClaw 在 **2027 年 1 月首个稳定版**中将直接移除全部同步 SQLite 支撑的 Plugin SDK 成员（不升级 SDK 主版本）。
- OpenClaw `2026.10.1+` 已移除 `AgentsConfig.list` 并收紧 `PluginConfigUiHint` 与 `ChannelConfigUiHint` 类型，当前仓库无法通过 `2026.10+` 类型检查且存在运行时静默失效风险。
- 2026-11-19 发布的高危安全公告 **`GHSA-pw3x-g8v8-fvj2`** 覆盖 `>= 2026.9.2, < 2026.10.33` 与 `>= 2026.11.1, < 2026.11.4`，导致此前 PR #643 拟定的 `2026.9.2` 安全下限已经过时。

本报告基于实际发布的 10 个 OpenClaw npm 包（`2026.8.1`、`2026.9.2`、`2026.9.8`、`2026.10.1`、`2026.10.6`、`2026.10.10`、`2026.10.35`、`2026.11.4`、`2026.11.35`、`2026.12.24`）、上游 `docs/plugins/` 迁移文档、GitHub Security Advisories，以及直接针对当前代码库运行 **`tsc --noEmit`** 与 **`@openclaw/plugin-inspector@0.5.3`** 的实测结果，明确：

1. 上游 `2026.8.1 → 2026.12.24` 与本插件相关的全部 API 变更与移除时间线；
2. 仓库当前需要落地的现代化改动清单（按 P0 / P1 / P2 分层）；
3. 哪些改动会破坏旧版 OpenClaw 宿主兼容及精确版本边界；
4. 推荐抬升的最小宿主版本号与构建锁版本。

---

## 2. 上游 API 变更历史与实测验证

### 2.1 关键版本里程碑

| OpenClaw 版本 | 核心变更 | 对本仓库的直接影响 |
| --- | --- | --- |
| `2026.9.2` | 修复 `GHSA-5x6q-wg56-rxg8`（中危）；`AgentsConfig` 仍同时保留 `list` 与 `entries`。 | PR #643 原目标版本，现已落入高危 `GHSA-pw3x-g8v8-fvj2` 影响区间。 |
| `2026.9.8` | 1) `engines.node` 放弃 Node 22/25，抬升至 `>=24.16.0 <25 \|\| >=26.1.0`；<br>2) `wrapExternalContent` 警告文案改写（移除旧多行 `SECURITY NOTICE:`）。 | 1) 宿主 Node 下限变动；<br>2) `tests/integration/ask-user-question-trust-boundary.test.ts` 中 9 处旧文案断言失效。 |
| `2026.9.30` / `2026.10.1–10.2` | 1) 移除 `channel-lifecycle`、`channel-message`、`channel-reply-pipeline`、`config-runtime`、`infra-runtime`、`command-auth`、`discord`、`telegram-account`；<br>2) **`AgentsConfig` 移除 `list`，仅保留 `entries?: Record<string, AgentEntryConfig>`**（数据结构从数组变为按 `agentId` 索引的字典）；<br>3) `PluginConfigUiHint` 与 `ChannelConfigUiHint` 字段分化（`multiline` vs `itemTemplate`）。 | 1) `command-auth` 已在 #637 迁移至 `command-auth-native`；<br>2) 仓库 5 处读取 `cfg.agents.list` 触发编译/运行时破坏；<br>3) `index.ts:476` 将 `defineChannelPluginEntry` 结果标为 `OpenClawPluginDefinition` 触发 `TS2322`。 |
| `2026.10.6` | 引入 `readSessionUpdatedAtAsync`（`session-store-runtime` 及 `rt.channel.session`），弃用同步 `readSessionUpdatedAt`。 | `src/gateway/inbound-handler.ts:1845` 仍调用同步版。 |
| `2026.10.10` | 引入 `listSessionEntriesAsync` / `listSessionEntriesByKeyAsync`（`session-store-runtime` 及 `rt.agent.session`），弃用同步 `listSessionEntries`。 | `src/gateway/channel-gateway.ts:299` 仍调用同步版。 |
| `2026.10.33` / `2026.11.4` | 修复高危漏洞 **`GHSA-pw3x-g8v8-fvj2`**（*OpenClaw delegation could skip approval for restricted agents*，影响 `>=2026.9.2, <2026.10.33` 及 `>=2026.11.1, <2026.11.4`）。 | `2026.11.4` 是首个**单段连续且零已知安全公告**的宿主下限。 |
| `2026.10` – `2026.12.24` | 1) 同步 SQLite API 最终兼容日定为 **`2026-12-31`**，**2027 年 1 月首个稳定版彻底移除**；<br>2) `MsgContext.UntrustedContext` 标记弃用 → `ChannelPromptContext` / `ChannelStructuredContext`；<br>3) `MsgContext.MediaPath*` 平行字段标记弃用 → `toInboundMediaFacts(...)` + `media`；<br>4) 宽 barrel（`agent-runtime`、`media-runtime`、`plugin-runtime`、`security-runtime` 等）标记 `removal-pending`；<br>5) `ChannelSetupInput` 仅永久保留通用字段，推荐 `defineChannelSetupContract` + `setup-entry.ts`；<br>6) 清单与质量工具强化：`assets/icon.png`、`categories`、`toolMetadata`、`openclaw plugins lint`、`@openclaw/plugin-inspector`。 | 对应本报告 P0/P1/P2 清单。 |

### 2.2 实测结果：`tsc --noEmit` 对比 `2026.10.35 / 2026.11.35 / 2026.12.24`

对 `index.ts` 与 `src/**/*.ts` 直接切换 `openclaw/plugin-sdk/*` 类型指向 `2026.10.35`、`2026.11.35`、`2026.12.24`，三者一致报出 **8 处编译错误（5 个文件）**，外加 **1 处被 `as any` 掩盖的运行时失效**：

1. **`index.ts:476`** (`TS2322`)：`defineChannelPluginEntry(...)` 返回 `DefinedChannelPluginEntry<TPlugin>`（`configSchema.uiHints` 类型为 `ChannelConfigUiHint`），不可再赋值给要求 `PluginConfigUiHint`（含必填 `multiline` 键）的 `OpenClawPluginDefinition`。
2. **`AgentsConfig.list` 移除** (`TS2339` × 6 + `TS7006` × 1 + 1 处 `as any` 运行时失效)：
   - `src/card/task-model-metadata.ts:38-39`
   - `src/gateway/inbound-handler.ts:1102`
   - `src/targeting/agent-name-matcher.ts:99`
   - `src/targeting/agent-routing.ts:114`
   - `src/platform/config.ts:392`（使用 `(cfg as any)?.agents?.list`，在 `2026.10+` 宿主下编译不报错但运行时静默返回空数组）

### 2.3 实测结果：`@openclaw/plugin-inspector@0.5.3` 扫描

针对 `openclaw@2026.12.24` 执行静态检查，产生 2 项 Warning 与 6 项 Suggestion，其中属于本插件自身可修复项：

- **`package-icon-missing`** (`P3 / warning`)：仓库根缺少 `assets/icon.png`（推荐 512×512 PNG、≤ 512 KiB，并加入 `package.json#files`）。
- **`conversation-access-hook`** (`P1 / warning`)：`index.ts:456` 订阅了 `llm_output`（仅用于读取 `event.usage` 统计 AI Card 状态栏 token 消耗），属于观测会话载荷的 hook，后续需关注隐私边界契约与最小载荷读取。

### 2.4 实测结果：23 个已用 `openclaw/plugin-sdk/*` 子路径盘点

本仓库当前共导入 23 个 `openclaw/plugin-sdk/*` 子路径，全部在 `2026.12.24` 中仍为 typed 导出（无立即加载失败），其中 4 个属于上游标记为 `removal-pending` 的宽 barrel：

| 宽 barrel 子路径 | 本仓库引用点 | `2026.12.24` 窄替代现状 | 处理策略 |
| --- | --- | --- | --- |
| `openclaw/plugin-sdk/agent-runtime` | `src/gateway/channel-gateway.ts:2`（`listAgentIds`） | **`openclaw/plugin-sdk/agent-scope-runtime`** 已导出 `listAgentIds`（自 `2026.8.1` 起可用） | **本次迁移** |
| `openclaw/plugin-sdk/plugin-runtime` | `src/card/card-extension-api.ts:1`、`src/card/card-extension-callback.ts:1`（`registerPluginInteractiveHandler` / `dispatchPluginInteractiveHandler`） | 实测 `2026.12.24` 无其他公共子路径导出这两个符号 | 暂保留并跟踪上游 |
| `openclaw/plugin-sdk/security-runtime` | `src/card/ask-user-question-result.ts:1`（`wrapExternalContent`） | 实测 `2026.12.24` 无其他公共子路径导出 `wrapExternalContent` | 暂保留并跟踪上游 |
| `openclaw/plugin-sdk/media-runtime` | `src/messaging/media-utils.ts:15`（`runFfmpeg` / `runFfprobe`） | 实测 `2026.12.24` 无其他公共子路径导出 `runFfmpeg` / `runFfprobe` | 暂保留并跟踪上游 |

---

## 3. 现代化更新清单（分层设计）

### P0：必须修复（编译阻断 + 2026-12-31 同步 SQLite 移除大限）

1. **同步 SQLite Session API → 异步版**：
   - `src/gateway/inbound-handler.ts:1845`：`rt.channel.session.readSessionUpdatedAt(...)` → `await rt.channel.session.readSessionUpdatedAtAsync(...)`。
   - `src/gateway/channel-gateway.ts:299`：`runtime.agent.session.listSessionEntries(...)` → `await runtime.agent.session.listSessionEntriesAsync(...)`（遍历返回的 `SessionStoreEntrySummary[]`，结构保持 `{ sessionKey, entry }`）。
2. **`AgentsConfig.list` → `AgentsConfig.entries` 统一读取层**：
   - 在 `src/platform/config.ts`（或 `src/targeting/` 配置 helper）抽象统一的 `listConfiguredAgents(cfg)`：将 `cfg.agents?.entries`（`Record<string, AgentEntryConfig>`）归一化为 `{ id, ...entry }[]`，并替换 `task-model-metadata.ts`、`inbound-handler.ts`、`agent-name-matcher.ts`、`agent-routing.ts`、`config.ts` 的 5 处直读。
3. **修复 `index.ts:476` 入口类型**：
   - 移除 `const pluginDefinition: OpenClawPluginDefinition = ...` 的错误窄化标注，直接使用 `defineChannelPluginEntry(...)` 的返回类型（`DefinedChannelPluginEntry`）；同时核对 `registerCapabilities` 与 `registrationMode === "tool-discovery" / "discovery"` 的精确行为，避免在 `tool-discovery` 误注册 Gateway RPC。
4. **更新 `wrapExternalContent` 信任边界测试**：
   - 调整 `tests/integration/ask-user-question-trust-boundary.test.ts`，不再硬匹配 `2026.9.2` 及以前的旧多行 `SECURITY NOTICE:` 文案，改为断言 `2026.9.8+` 新安全边界契约与标签包裹行为。

### P1：弃用清理与包/清单现代化

5. **`MsgContext.UntrustedContext` → `ChannelPromptContext`**（`src/gateway/inbound-handler.ts:1900`）。
6. **`MsgContext.MediaPath*` 平行字段 → `toInboundMediaFacts(...)` + `media`**（`src/gateway/inbound-handler.ts:1916-1921`）。
7. **收敛窄子路径与冗余声明**：
   - `src/gateway/channel-gateway.ts:2`：`listAgentIds` 改从 `openclaw/plugin-sdk/agent-scope-runtime` 导入。
   - `src/platform/onboarding.ts`：`ChannelSetupInput` 改从 `openclaw/plugin-sdk/channel-setup` 导入，并评估后续迁至 `defineChannelSetupContract`。
   - 检查并移除已不再需要的 `src/platform/plugin-sdk-channel-actions-augment.ts`（验证 `openclaw/plugin-sdk/channel-actions` 原生 `jsonResult` 类型在 `2026.12.24` 下可直接通过 `tsc` 与 `oxlint`）。
8. **Manifest、包元数据与 Inspector 规范补齐**：
   - 新增 `assets/icon.png` 并写入 `package.json#files`。
   - `openclaw.plugin.json`：补充 `"categories": ["channels"]`，收紧顶层 `configSchema.additionalProperties: false`（如确认不影响现有配置）。
   - `package.json`：更新 `devDependencies.openclaw`、`peerDependencies.openclaw`、`openclaw.compat.pluginApi`、`openclaw.build.openclawVersion`、`openclaw.install.minHostVersion`、`engines.node`。
   - 同步更新契约测试与文档徽章：`tests/unit/sdk-import-structure.test.ts`、`tests/unit/plugin-manifest.test.ts`、`tests/unit/docs-homepage-badges.test.ts`、`README.md`、`docs/index.md`、`docs/user/` 版本说明。

### P2：后续可选架构演进（独立拆单，不阻塞本次升级）

- 拆分轻量 `setup-entry.ts` / `runtimeSetupEntry`（`defineSetupPluginEntry`），降低未启用/配置期的冷加载开销。
- 使用 `createChatChannelPlugin` / `createChannelPluginBase` 重构 `src/channel.ts` 并补齐 `config.inspectAccount`。
- 评估 `runtime.channel.inbound.buildContext` + `channelIngress` 与 `BodyForAgent` 演进路径。
- 评估 `openclaw/plugin-sdk/interactive-runtime`（`MessagePresentation`）与 `question-gateway-runtime`（联动 #638 / #639）。

---

## 4. 旧版兼容性破坏矩阵（Breaking Change Audit）

| 改动项 | 会 Break 哪些旧宿主？ | 精确最低支持版本 | 能否做双兼容？ |
| --- | --- | --- | --- |
| `readSessionUpdatedAt` → `readSessionUpdatedAtAsync` | `< 2026.10.6`（运行时缺方法抛 `TypeError`） | `2026.10.6` | 可做运行时探测 fallback（但 2027.1 移除同步版） |
| `listSessionEntries` → `listSessionEntriesAsync` | `< 2026.10.10`（运行时缺方法抛 `TypeError`） | `2026.10.10` | 可做运行时探测 fallback |
| `AgentsConfig.list` → `AgentsConfig.entries` | 若删除 `list` 读取，则 `< 2026.10.1` 的多 Agent 配置失效 | `2026.10.1` | 可在 helper 中低成本 fallback 兼容旧结构 |
| `engines.node` 抬升至 `>=24.16.0 <25 \|\| >=26.1.0` | Node 22 / Node 25 环境 | `2026.9.8` | 与 OpenClaw 宿主 Node 下限强绑定 |
| `UntrustedContext` → `ChannelPromptContext` | **不破坏** `>= 2026.8.1` | `2026.8.1` | 无需 |
| `MediaPath*` → `toInboundMediaFacts` + `media` | **不破坏** `>= 2026.8.1` | `2026.8.1` | 无需（需同步检查相关单测/集成测试 mock） |
| `listAgentIds` 迁至 `agent-scope-runtime` | **不破坏** `>= 2026.8.1` | `2026.8.1` | 无需 |
| `index.ts:476` 入口类型修复 | **不破坏**任何版本 | `2026.8.1` | 无需 |
| `assets/icon.png`、`categories`、manifest 补充 | **不破坏** `>= 2026.8.1` | `2026.8.1` | 无需 |

---

## 5. 最小版本号抬升结论

### 推荐方案

- **最小支持宿主下限（`peerDependencies.openclaw` / `openclaw.compat.pluginApi` / `openclaw.install.minHostVersion`）**：抬升至 **`>=2026.11.4`**
- **开发与构建锁版本（`devDependencies.openclaw` / `openclaw.build.openclawVersion`）**：抬升至 **`2026.12.24`**
- **Node.js 引擎下限（`engines.node`）**：对齐 OpenClaw 抬升至 **`>=24.16.0 <25 || >=26.1.0`**

### 决策对比

| 候选下限 | 原生全套异步 SQLite API | 零已知安全公告（连续单段范围） | 覆盖 `extended-stable` (`2026.11.35`) & `latest` (`2026.12.24`) | 结论 |
| --- | --- | --- | --- | --- |
| `>=2026.8.1`（现状） | 否 | 否（含 2 中危 + 1 高危） | 否（`2026.10+` 编译失败，2027.1 运行时崩溃） | 淘汰 |
| `>=2026.9.2`（PR #643） | 否 | 否（受 `GHSA-pw3x-g8v8-fvj2` 高危影响） | 需保留同步/异步双分支 | 已过时 |
| `>=2026.10.10` | 是（纯 API 最低线） | 否（仍受 `GHSA-pw3x-g8v8-fvj2` 影响） | 是 | 安全缺口 |
| `>=2026.10.33` | 是 | **不连续**（放行有漏洞的 `2026.11.1–2026.11.3`） | 是 | 区间不干净且 `2026.10.x` 已停更 |
| **`>=2026.11.4`** | **是** | **是** | **是** | **推荐采用** |
| `>=2026.12.24` | 是 | 是 | 丢弃 `extended-stable` (`2026.11.35`) | 过窄，无必要 |

> 若希望给 `2026.8.x–2026.10.x` 存量用户留出一个过渡小版本，可先合入仅含运行时双兼容分支的 `v3.9.2` 补丁，随后在下一个次/主版本（`v3.10.0` / `v4.0.0`）直接切至 `>=2026.11.4` 并移除所有同步 SQLite 与 `agents.list` 兼容代码。
