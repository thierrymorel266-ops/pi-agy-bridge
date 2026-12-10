# pi-agy-bridge

Single-account Google Antigravity (`agy` CLI / ACP) bridge extension package for [Pi Coding Agent](https://github.com/earendil-works/pi).

将本地已登录的 Google Antigravity (`agy`) 接入 Pi Coding Agent，作为自定义 Provider（默认 `antigravity/*`）运行。本包面向公开分发与多插件共存场景设计：**直接复用你本机已登录的 `agy` 账户**（零账号池、零凭据接管），所有可能与其他扩展冲突的快捷命令、全局快捷键、反向 MCP 桥与高权限选项**默认采用保守策略关闭**，装好后请打开 `/agy-console` 按需自助配置。

---

## 核心特性 / Features

1. **单账户直连（零账号池 / 零凭据接管）**
   - 直接复用系统已登录 `agy` 账户（不维护多账号池、不接管 OAuth / API Key / AI Credits）。
   - 提供只读版本、配额（`agy usage`）和对话状态查询。
2. **模型目录与原生 `Shift+Tab` 思考级别**
   - 从 `agy models` 自动折叠同系 effort 变体为单模型并生成精确 `thinkingLevelMap`，Pi 原生 `Shift+Tab` 仅在当前模型实际支持的级别间切换。
   - **Orchestrator 模型**（`gemini-pro-orchestrator*`）注册为 `reasoning: false`，避免被 `Shift+Tab` 干扰，并自动沿用控制台配置好的 **Planner / Executor** 席位模型与档位。
3. **浏览器按需管理控制台 (`/agy-console`)**
   - 不常驻占用 Pi TUI 空间：运行 `/agy-console`（或 `/agy console` / `/agy ui`）按需在 `127.0.0.1` 启动单次会话 Token 保护的本地 HTTP + SSE 服务，自动拉起浏览器（SSH / 无 GUI 环境打印 URL 与 `ssh -L` 端口转发提示）。
   - 空闲 `consoleIdleMinutes`（默认 10 分钟）或 Pi 退出时自动关闭。
4. **编排实时窗口（1 行摘要 + `/agy orch` 浮层 + Web 实时面板）**
   - 普通模型零占用；激活 Orchestrator 时，在编辑器上方渲染 1 行紧致摘要（席位、Steps、Todo、Subagent、上下文占比）。
   - 运行 `/agy orch`（或自选配置快捷键后按键）打开可滚动只读详情浮层；Web 控制台 **编排** Tab 提供同一会话的 SSE 实时视图。
5. **零补丁反向 MCP 桥（按需开启、惰性启动、`host-only` 防重）**
   - 开启后仅在切入 Antigravity 模型回合时惰性启动；默认 `mcpBridgeScope: "host-only"` 自动过滤 Pi 与 `agy` 重叠的内置工具（`read`、`write`、`edit`、`bash`、`powershell`、`grep`、`find`、`ls`）以及内部桥接工具，只按你的勾选把第三方扩展工具通过 Pi 原生 `ctx.executeTool()` 暴露给 `agy`。
   - 内置 `mcpSchemaDoctor` 自动修复缺少 `items` 的数组 Schema。
6. **可选搭档扩展：[`pi-fold-kit`](https://github.com/thierrymorel266-ops/pi-fold-kit)**
   - 未安装时使用内置独立兜底渲染，开箱即用；同时安装 `pi-fold-kit` 时，自动通过 `Symbol.for("pi-fold-kit.api.v1")`（加载顺序无关）把 `agy_tool` 按实际调用工具动态分类并展示 split/unified diff。

---

## 环境要求 / Prerequisites

- **Node.js**: `>= 22.0.0`
- **Pi Coding Agent**: `>= 1.8.0`（支持 `thinkingLevelMap`、`prepareLoadout`、`executeTool`）
- **Antigravity CLI (`agy`)**: `>= 1.5.0`，且已在终端完成 `agy` 登录

---

## 安装 / Installation

> 以下命令不会静默修改你的其它配置；如需永久安装请运行 `pi install`，或先用 `pi -e` 试用：

```bash
# 从 npm (Pi Package Marketplace) 安装
pi install npm:pi-agy-bridge

# 或从 GitHub 安装
pi install git:github.com/thierrymorel266-ops/pi-agy-bridge

# 仅本次运行试用（不写入 ~/.pi/agent/settings.json）
pi -e npm:pi-agy-bridge
```

### 可选搭档（推荐同时安装以获得动态工具折叠与自适应 Diff）

```bash
pi install npm:pi-fold-kit
# 或从 GitHub 安装:
pi install git:github.com/thierrymorel266-ops/pi-fold-kit
```

---

## 首次配置与防冲突默认策略 / First-Time Setup & Conservative Defaults

由于不同用户安装了不同的 Pi 插件、自定义斜杠命令与快捷键，**`pi-agy-bridge` 采用保守默认**。安装后建议先运行：

```text
/agy doctor        # 检查 agy CLI、登录状态、Provider ID 与联动状态
/agy-console       # 在浏览器打开设置面板，按自己需求开启可选功能
```

| 配置项 | 公开发布默认值 | 保守原因 | 如何开启 / 调整 |
|---|---|---|---|
| `permissionMode` | `"accept-edits"` | 避免公开用户首次安装即全自动无确认执行 shell/外部操作 | 在 `/agy-console` → 运行与生态切换，或 `/agy mode auto\|skip\|plan` |
| `orchestrationShortcut` | `""`（关闭） | 避免与终端 / tmux / 其他扩展抢占 `Alt+O` 等全局快捷键 | `/agy orch` 始终可用；如需快捷键请在控制台「功能与界面」自选并 `/reload` |
| `btwEnabled` (顶层 `/atw`) | `false` | 避免与 `pi-btw` 等扩展抢占顶层斜杠命令 | 未开启时可用 `/agy btw <问题>`；需要 `/atw` 请在控制台开启并 `/reload` |
| `slashCommandsEnabled` (12 个 `/a*` 命令) | `false` | 避免 `/aplan` 等占满命令面板或与其他扩展冲突 | 在控制台「功能与界面」开启并 `/reload` |
| `askTool` (`agy_ask`) | `false` | 避免向其他非 Antigravity 模型注入额外工具 Schema | 在控制台「功能与界面」开启并 `/reload` |
| `mcpBridge` | `false` | 避免自动将大量未知第三方 MCP/工具反灌进 `agy` 引发冲突 | 在控制台「运行与生态」开启并按工具逐个勾选暴露（开启后仅在 Antigravity 回合惰性启动） |
| `providerId` | `"antigravity"` | 若你已安装其他 Antigravity Provider 插件导致撞名 | 在控制台或配置中改为如 `"agy-bridge"`（或环境变量 `PI_AGY_PROVIDER_ID`）并 `/reload` |

---

## 常用命令 / Commands

- `/model antigravity/<model-id>` — 选择 Antigravity 模型（`Shift+Tab` 切换普通模型思考级别）
- `/agy-console [orchestration|models|features|runtime]` — 打开浏览器控制台（别名 `/agy console`、`/agy ui`）
- `/agy orch` — 打开 TUI 编排实时详情浮层
- `/agy status | quota | models | mcp | mode | transport | sandbox | plugins | skills | agents | conversations | session | btw | doctor` — 状态检查与常用管理
- `/atw <问题>` — 仅当在控制台开启 `btwEnabled` 后注册；或随时使用 `/agy btw <问题>`
- `/aplan` `/agoal` `/agrill` `/aboost` `/aswarm` `/ateamwork` `/aschedule` `/abrowser` `/acmd` `/acompact` `/afork` `/alearn` — 仅当开启 `slashCommandsEnabled` 后注册

---

## 配置文件与环境变量 / Configuration

- 插件配置与状态默认存放在 `~/.pi/agent/pi-agy-bridge/`（可通过 `PI_AGY_STATE_DIR` 覆盖）：
  - `config.json`（推荐通过 `/agy-console` 修改）
  - `sessions.json`（Pi 会话 ↔ `agy` `conversationId` 映射）
  - `context-transfer/` 与 `media/`（跨模型超长上下文 8:2 溢出文件与图片暂存）
- 常用环境变量：
  - `PI_AGY_PROVIDER_ID`、`PI_AGY_BIN`、`PI_AGY_TRANSPORT` (`acp` | `cli`)、`PI_AGY_MODE` (`accept-edits` | `auto` | `skip` | `plan`)
  - `PI_AGY_DEFAULT_EFFORT`、`PI_AGY_ORCHESTRATION_SHORTCUT`、`PI_AGY_MCP_BRIDGE` (`0` | `1`)、`PI_AGY_MCP_SCOPE` (`host-only` | `all`)、`PI_AGY_CONSOLE_PORT`

---

## 灵感来源与致谢 / Inspiration & Acknowledgements

- 本项目的设计与核心交互灵感源自 **[amlyczz/dsh-agy-link](https://github.com/amlyczz/dsh-agy-link)**（MIT License）—— 包括官方 `agy` CLI / ACP 双通道架构、Orchestrator 双席位（Planner / Executor）编排追踪台账、反向 MCP 工具桥接模式，以及独立 Web 控制台的交互理念。
- 面向 **[Pi Coding Agent](https://github.com/earendil-works/pi)** 进行了原生重构：裁剪为单账户本地直连模式、适配 Pi 的 `thinkingLevelMap` / `prepareLoadout` / `ctx.executeTool()` 接口，并与 [`pi-fold-kit`](https://github.com/thierrymorel266-ops/pi-fold-kit) 解耦联动。

---

## 开发与测试 / Development & Verification

```bash
npm run check   # TypeScript strict 类型检查
npm test        # Node 内置 test runner 单元与集成测试
npm run verify  # check + test
```

License: [MIT](./LICENSE)
