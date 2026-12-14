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
   - 开启后仅在切入 Antigravity 模型回合时惰性启动。默认 `mcpBridgeScope: "host-only"` 过滤 Pi 与 `agy` 重叠的内置工具（`read`、`write`、`edit`、`bash`、`powershell`、`grep`、`find`、`ls`）以及内部桥接工具。已激活的工具由 Pi 直接执行，保留扩展自己的权限检查、交互界面和结果。只有可嵌套调用的未激活工具才通过 `ctx.executeTool()` 转发。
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

已通过旧 npm 包安装的用户，请先运行 `pi remove npm:pi-agy-bridge`，再安装新包，避免重复加载。通过 GitHub 安装的用户无需迁移。

```bash
# 从 npm 安装
pi install npm:@thierrymorel266/pi-agy-bridge

# 或从 GitHub 安装
pi install git:github.com/thierrymorel266-ops/pi-agy-bridge

# 仅本次运行试用（不写入 ~/.pi/agent/settings.json）
pi -e npm:@thierrymorel266/pi-agy-bridge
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

## 在 Pi 中提问和派发子任务 / Questions and delegation

建议使用 `/agy transport acp`。以下两种提问方式可以同时启用。

- **Antigravity 原生提问**由 `askQuestionBridge` 控制，默认开启。交互模式下，Pi 会按 ACP 表单显示问题，支持单选、多选、文本、数字和布尔值。提交前可核对、修改或拒绝。取消不会发送已填的部分答案。此功能无需另装提问扩展，也无需开启反向 MCP。
- **Pi 的 `ask_user` 扩展**使用反向 MCP。先在 Pi 中加载并激活提供该工具的扩展，再到 `/agy-console runtime` 开启反向 MCP，勾选 `ask_user`。扩展负责展示问题，模型收到扩展返回的文本和错误状态。桥接层依据当前工具声明适配常见的字符串选项、`title` / `label` 和多选字段，不注册同名工具。工具权限仍按当前模式处理。

**Pi 的 `subagent`** 随 Pi 1.8 和 1.9 的 `examples/extensions/subagent` 示例提供。需要先按该示例的说明加载扩展并配置可用的代理，再启用反向 MCP 并勾选 `subagent`。每次调用选择一种模式，调度、项目代理确认和取消均由 Pi 扩展负责。

| 模式 | 调用参数示例 |
|---|---|
| 单任务 | `{"agent":"scout","task":"定位测试入口"}` |
| 并行 | `{"tasks":[{"agent":"scout","task":"检查配置"},{"agent":"reviewer","task":"检查测试"}]}` |
| 串行 | `{"chain":[{"agent":"scout","task":"定位入口"},{"agent":"planner","task":"根据 {previous} 制订计划"}]}` |

示例中的代理名需要在本地可用。若另一个扩展也注册了 `subagent`，请只加载你打算使用的实现。其他调度器沿用通用工具转发，桥接层不转换它们的后台任务、等待或恢复协议。`nativeSubagents` 只控制编排面板对 `agy` 原生子代理的记录。

若只需这两个 Pi 工具，可以合并以下配置。`mcpToolAllowlist` 为空时，所有符合当前作用域且未禁用的可用工具都可被转发。

```json
{
  "transport": "acp",
  "mcpBridge": true,
  "mcpToolAllowlist": ["ask_user", "subagent"]
}
```

用 `/agy mcp` 检查 Pi 端允许转发的工具。`agy -p` 没有 ACP 表单通道，CLI 能否调用 Pi 工具取决于它是否加载附加目录中的 MCP 配置。若使用 CLI 或从 ACP 回退后看不到工具，请检查实际传输方式及 `agy` 是否加载了桥接服务器。插件不会改写全局 MCP 配置。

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

集成测试默认使用项目依赖中的 Pi、随包的 `subagent` 示例和仓库内的 `ask_user` 测试扩展。测试在临时目录中运行，使用模拟的 `agy`，无需登录或个人配置。若需额外验证兼容性，可设置 `PI_HOST_PI_CLI` 指向另一份 Pi 的 JavaScript 启动入口，或设置 `PI_HOST_ASK_USER` 指向实现 `question` 和 `questions` 的可信扩展入口，再运行 `npm test`。

License: [MIT](./LICENSE)
