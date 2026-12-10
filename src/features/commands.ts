import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { ConfigStore } from "../common/config.ts";
import type { CatalogModel } from "../common/model-lineup.ts";
import { PROVIDER_ID, type PermissionMode, type TransportMode } from "../common/types.ts";
import type { ConsoleServer } from "../console/server.ts";
import type { SessionBindingStore } from "../provider/sessions.ts";
import type { AcpPool } from "../runtime/acp-pool.ts";
import { findAgyBinary, probeAgyVersion } from "../runtime/bin.ts";
import { inspectEcosystem, runAgyConversations, toggleAgyPlugin } from "../runtime/ecosystem.ts";
import { buildAgyEnv } from "../runtime/env.ts";
import { fetchAgyModels } from "../runtime/models.ts";
import { fetchAgyUsage } from "../runtime/usage.ts";
import { runBtwSideQuestion } from "./btw.ts";
import type { ReverseMcpBridge } from "./mcp-bridge.ts";
import type { OrchestrationHub } from "./orchestration/ledger.ts";
import { openOrchestrationOverlay } from "./orchestration/overlay.ts";

export interface CommandDeps {
  pi: ExtensionAPI;
  configStore: ConfigStore;
  consoleServer: ConsoleServer;
  sessions: SessionBindingStore;
  acpPool: AcpPool;
  orchestration: OrchestrationHub;
  mcpBridge: ReverseMcpBridge;
  getCatalog: () => readonly CatalogModel[];
  setCatalog: (models: CatalogModel[]) => void;
  onProviderSync: () => void;
  getCurrentSessionKey: (ctx?: ExtensionContext) => string;
}

const AGY_SUBCOMMANDS = [
  "status",
  "console",
  "ui",
  "orch",
  "mode",
  "sandbox",
  "transport",
  "agent",
  "effort",
  "models",
  "quota",
  "plugins",
  "mcp",
  "skills",
  "agents",
  "conversations",
  "session",
  "btw",
  "doctor",
] as const;

export async function openConsoleWithNotify(
  consoleServer: ConsoleServer,
  ctx: ExtensionContext,
  hash = "",
): Promise<void> {
  try {
    const res = await consoleServer.openInBrowser(hash);
    if (res.sshHint) {
      ctx.ui.notify(
        `Antigravity 控制台已启动 (无本地图形界面/SSH): ${res.url}\n端口转发参考: ${res.sshHint}`,
        "info",
      );
      return;
    }
    if (res.openedInBrowser) {
      ctx.ui.notify(`已在浏览器打开 Antigravity 控制台: ${res.url}`, "info");
    } else {
      ctx.ui.notify(`Antigravity 控制台地址: ${res.url}`, "info");
    }
  } catch (err) {
    ctx.ui.notify(`启动控制台失败: ${err instanceof Error ? err.message : String(err)}`, "error");
  }
}

export function registerAgyCommands(deps: CommandDeps): void {
  const { pi, configStore, consoleServer, sessions, orchestration, mcpBridge } = deps;

  pi.registerCommand("agy-console", {
    description: "在浏览器打开 Antigravity 控制台与实时编排窗口 (可选: orchestration|models|features|runtime)",
    getArgumentCompletions(prefix: string): AutocompleteItem[] | null {
      const tabs = ["orchestration", "models", "features", "runtime"];
      const matches = tabs.filter((t) => t.startsWith(prefix.trim().toLowerCase()));
      return matches.length > 0 ? matches.map((t) => ({ value: t, label: t })) : null;
    },
    handler: async (args, ctx) => {
      const hash = args.trim().toLowerCase();
      const target = ["orchestration", "models", "features", "runtime"].includes(hash) ? hash : "models";
      await openConsoleWithNotify(consoleServer, ctx, target);
    },
  });

  pi.registerCommand("agy", {
    description: "Google Antigravity (agy) 状态、配置、编排与管理命令",
    getArgumentCompletions(prefix: string): AutocompleteItem[] | null {
      const trimmed = prefix.trim().toLowerCase();
      if (trimmed.includes(" ")) return null;
      const items = AGY_SUBCOMMANDS.filter((c) => c.startsWith(trimmed)).map((c) => ({
        value: c,
        label: c,
      }));
      return items.length > 0 ? items : null;
    },
    handler: async (rawArgs, ctx) => {
      const parts = rawArgs.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      const rest = parts.slice(1);
      const cfg = configStore.get();
      const bin = findAgyBinary(cfg.agyBin);
      const env = buildAgyEnv(cfg);

      if (!sub || sub === "help") {
        ctx.ui.notify(
          [
            "Antigravity (/agy) 常用命令:",
            "  /agy-console [models|orchestration|features|runtime]  在浏览器打开管理与编排控制台（首次建议先开这里配置）",
            "  /agy orch       打开 TUI 编排详情浮层",
            `  /agy status     查看当前状态 (provider=${cfg.providerId || PROVIDER_ID})、传输通道与 MCP 桥接`,
            "  /agy quota      查看当前登录账号 5h / 7d 配额",
            "  /agy mode <skip|auto|accept-edits|plan>",
            "  /agy transport <acp|cli> · /agy sandbox <on|off> · /agy effort <level|auto>",
            "  /agy models [refresh] · /agy plugins · /agy mcp · /agy conversations · /agy doctor",
          ].join("\n"),
          "info",
        );
        return;
      }

      if (sub === "ui" || sub === "console") {
        const hash = rest[0] && ["orchestration", "models", "features", "runtime"].includes(rest[0]) ? rest[0] : "models";
        await openConsoleWithNotify(consoleServer, ctx, hash);
        return;
      }

      if (sub === "orch") {
        if (!cfg.showOrchestration) {
          ctx.ui.notify("Orchestrator 编排显示已在设置中关闭。请在 /agy-console 中开启。", "warning");
          return;
        }
        const sessionKey = deps.getCurrentSessionKey(ctx);
        if (!ctx.hasUI) {
          ctx.ui.notify(JSON.stringify(orchestration.snapshot(sessionKey), null, 2), "info");
          return;
        }
        await openOrchestrationOverlay({
          ctx,
          hub: orchestration,
          sessionKey,
          onOpenBrowser: () => openConsoleWithNotify(consoleServer, ctx, "orchestration"),
        });
        return;
      }

      if (sub === "status") {
        const ver = bin ? await probeAgyVersion(bin, env) : null;
        const sessionKey = deps.getCurrentSessionKey(ctx);
        const binding = sessions.get(sessionKey);
        const exposedCount = mcpBridge.getExposedTools().length;
        ctx.ui.notify(
          [
            `agy: ${bin ? `${bin} (v${ver ?? "?"})` : "未找到"}`,
            `Provider ID: ${cfg.providerId || PROVIDER_ID} · 传输: ${cfg.transport} · 权限: ${cfg.permissionMode} · 沙箱: ${cfg.sandbox ? "on" : "off"}`,
            `默认思考: ${cfg.defaultEffort || "auto"} · 编排快捷键: ${cfg.orchestrationShortcut || "(disabled)"} · 当前模型: ${ctx.model?.id ?? "未选择"}`,
            `MCP 反向桥: ${cfg.mcpBridge ? (mcpBridge.isRunning() ? `运行中 (${cfg.mcpBridgeScope}, 暴露 ${exposedCount} 个工具)` : `已开启 (按需惰性启动, scope=${cfg.mcpBridgeScope})`) : "默认关闭 (可在 /agy-console 开启)"}`,
            `当前会话绑定: ${binding?.conversationId ?? "未绑定"}`,
          ].join("\n"),
          "info",
        );
        return;
      }

      if (sub === "mode") {
        const m = rest[0] as PermissionMode | undefined;
        if (!m || !["skip", "auto", "accept-edits", "plan"].includes(m)) {
          ctx.ui.notify(`当前权限模式: ${cfg.permissionMode}。可选: skip | auto | accept-edits | plan`, "info");
          return;
        }
        configStore.update({ permissionMode: m });
        ctx.ui.notify(`Antigravity 权限模式已设为: ${m}`, "info");
        return;
      }

      if (sub === "sandbox") {
        const v = rest[0]?.toLowerCase();
        const next = v === "on" ? true : v === "off" ? false : !cfg.sandbox;
        configStore.update({ sandbox: next });
        ctx.ui.notify(`--sandbox 已${next ? "开启" : "关闭"}`, "info");
        return;
      }

      if (sub === "transport") {
        const t = rest[0]?.toLowerCase();
        if (t === "acp" || t === "cli") {
          configStore.update({ transport: t as TransportMode });
          ctx.ui.notify(`传输模式已切换为: ${t}`, "info");
        } else {
          ctx.ui.notify(`当前传输模式: ${cfg.transport} · 活跃 ACP 进程: ${deps.acpPool.status().length}`, "info");
        }
        return;
      }

      if (sub === "agent") {
        const val = rest[0] === "off" ? "" : (rest[0] ?? "");
        if (!rest[0]) {
          ctx.ui.notify(`当前默认 --agent: ${cfg.agent || "(默认)"}`, "info");
          return;
        }
        configStore.update({ agent: val });
        ctx.ui.notify(`默认 --agent 已设为: ${val || "(默认)"}`, "info");
        return;
      }

      if (sub === "effort") {
        const lvl = (rest[0] ?? "").toLowerCase();
        if (!lvl) {
          ctx.ui.notify(`当前默认思考强度: ${cfg.defaultEffort || "auto"}`, "info");
          return;
        }
        const next = lvl === "auto" || lvl === "default" ? "" : lvl;
        configStore.update({ defaultEffort: next });
        ctx.ui.notify(`默认思考强度已设为: ${next || "auto"}`, "info");
        return;
      }

      if (sub === "models") {
        if (rest[0] === "refresh") {
          if (!bin) {
            ctx.ui.notify("未找到 agy CLI", "error");
            return;
          }
          try {
            const fresh = await fetchAgyModels(bin, env);
            deps.setCatalog(fresh);
            deps.onProviderSync();
            ctx.ui.notify(`已刷新 ${fresh.length} 个 Antigravity 模型`, "info");
          } catch (err) {
            ctx.ui.notify(`刷新失败: ${err instanceof Error ? err.message : String(err)}`, "error");
          }
          return;
        }
        const lines = deps.getCatalog().map((m) => `• ${m.id} (${m.efforts.join("/") || "fixed"})`);
        ctx.ui.notify(lines.join("\n"), "info");
        return;
      }

      if (sub === "quota") {
        if (!bin) {
          ctx.ui.notify("未找到 agy CLI", "error");
          return;
        }
        const q = await fetchAgyUsage(bin, env);
        if (!q.signedIn) {
          ctx.ui.notify("当前未登录 agy，请在终端运行 `agy` 完成 Google 账号登录。", "warning");
          return;
        }
        if (!q.ok) {
          ctx.ui.notify(`配额读取失败: ${q.error ?? "unknown"}`, "error");
          return;
        }
        const lines = q.buckets.map(
          (b) => `${b.family} [${b.window}]: ${b.remainingPercent}%${b.resetAt ? ` (reset ${b.resetAt})` : ""}`,
        );
        ctx.ui.notify(lines.join("\n") || q.rawText || "无配额数据", "info");
        return;
      }

      if (sub === "plugins") {
        if (!bin) {
          ctx.ui.notify("未找到 agy CLI", "error");
          return;
        }
        const act = rest[0]?.toLowerCase();
        const pid = rest[1];
        if ((act === "enable" || act === "disable") && pid) {
          const r = await toggleAgyPlugin(bin, pid, act === "enable", env);
          ctx.ui.notify(r.output || (r.ok ? "ok" : "failed"), r.ok ? "info" : "error");
          return;
        }
        const eco = await inspectEcosystem(bin, ctx.cwd, env);
        ctx.ui.notify(
          eco.plugins.map((p) => `• ${p.id}: ${p.enabled ? "enabled" : "disabled"}`).join("\n") || "无 agy plugin",
          "info",
        );
        return;
      }

      if (sub === "mcp") {
        const tools = mcpBridge.inspectTools();
        const exposed = tools.filter((t) => t.status === "exposed").map((t) => t.name);
        const excluded = tools.filter((t) => t.status === "builtin_excluded").map((t) => t.name);
        ctx.ui.notify(
          [
            `反向 MCP 桥 (${cfg.mcpBridge ? "已启用" : "已关闭"}, scope=${cfg.mcpBridgeScope}):`,
            `  已暴露给 agy (${exposed.length}): ${exposed.join(", ") || "无"}`,
            `  已屏蔽内置重复工具 (${excluded.length}): ${excluded.join(", ") || "无"}`,
          ].join("\n"),
          "info",
        );
        return;
      }

      if (sub === "skills" || sub === "agents") {
        const eco = await inspectEcosystem(bin, ctx.cwd, env);
        const list = sub === "skills" ? eco.skills : eco.agents;
        ctx.ui.notify(`${sub}: ${list.join(", ") || "无"}`, "info");
        return;
      }

      if (sub === "conversations") {
        if (!bin) {
          ctx.ui.notify("未找到 agy CLI", "error");
          return;
        }
        const act = rest[0] === "clean" || rest[0] === "compact" ? rest[0] : "list";
        const r = await runAgyConversations(bin, act, env);
        ctx.ui.notify(r.output, r.ok ? "info" : "error");
        return;
      }

      if (sub === "session") {
        const sessionKey = deps.getCurrentSessionKey(ctx);
        if (rest[0] === "clear") {
          sessions.clear(sessionKey);
          ctx.ui.notify("已清除当前会话与 agy 对话 ID 的绑定", "info");
          return;
        }
        const b = sessions.get(sessionKey);
        ctx.ui.notify(b ? `conversationId=${b.conversationId}, msgs=${b.lastMessageCount}` : "当前会话未绑定 agy 对话", "info");
        return;
      }

      if (sub === "btw") {
        await runBtwSideQuestion({
          question: rest.join(" "),
          pi,
          ctx,
          configStore,
          getCatalog: deps.getCatalog,
        });
        return;
      }

      if (sub === "doctor") {
        const ver = bin ? await probeAgyVersion(bin, env) : null;
        const q = bin ? await fetchAgyUsage(bin, env) : null;
        const hasFold = Boolean((globalThis as Record<symbol, unknown>)[Symbol.for("pi-fold-kit.api.v1")]);
        const activeProvider = cfg.providerId || PROVIDER_ID;
        ctx.ui.notify(
          [
            `1. agy CLI: ${bin ? `OK (${bin}, v${ver ?? "?"})` : "MISSING"}`,
            `2. 登录状态: ${q ? (q.signedIn ? "OK (当前系统账户已登录)" : "未登录，请运行 `agy` 登录") : "无法检测"}`,
            `3. Provider & 权限: providerId=${activeProvider} · permissionMode=${cfg.permissionMode} · orchestrationShortcut=${cfg.orchestrationShortcut || "(disabled)"}`,
            `4. MCP 反向桥: ${cfg.mcpBridge ? (mcpBridge.isRunning() ? `运行中 (${mcpBridge.url})` : "已启用（切换至 Antigravity 回合时惰性启动）") : "默认关闭"}`,
            `5. pi-fold-kit 联动: ${hasFold ? "已检测到 pi-fold-kit.api.v1" : "未安装（使用独立兜底渲染）"}`,
            `提示: 运行 /agy-console 在浏览器按需开启快捷命令、快捷键、MCP 桥或调整权限模式。`,
          ].join("\n"),
          "info",
        );
        return;
      }

      ctx.ui.notify(`未知子命令 "${sub}"。使用 /agy help 或 /agy-console`, "warning");
    },
  });

  // Top-level /atw side-question command
  if (configStore.get().btwEnabled) {
    pi.registerCommand("atw", {
      description: "向 Antigravity 发起只读旁路提问（不打断主对话、不进入上下文）",
      handler: async (args, ctx) => {
        await runBtwSideQuestion({
          question: args,
          pi,
          ctx,
          configStore,
          getCatalog: deps.getCatalog,
        });
      },
    });
  }

  // Optional top-level /a* shortcut family
  if (configStore.get().slashCommandsEnabled) {
    const shortcuts: Array<{ name: string; target: string; desc: string }> = [
      { name: "aplan", target: "/plan", desc: "让当前 Antigravity 会话进入只读规划" },
      { name: "agoal", target: "/goal", desc: "向 Antigravity 发送 /goal 指令" },
      { name: "agrill", target: "/grill-me", desc: "向 Antigravity 发送 /grill-me 需求对齐追问" },
      { name: "aboost", target: "/boost", desc: "向 Antigravity 发送 /boost" },
      { name: "aswarm", target: "/swarm", desc: "向 Antigravity 发送 /swarm" },
      { name: "ateamwork", target: "/teamwork", desc: "向 Antigravity 发送 /teamwork" },
      { name: "aschedule", target: "/schedule", desc: "向 Antigravity 发送 /schedule" },
      { name: "abrowser", target: "/browser", desc: "向 Antigravity 发送 /browser" },
      { name: "acmd", target: "", desc: "直接向 Antigravity 主会话发送任意斜杠命令" },
      { name: "acompact", target: "/compact", desc: "让 Antigravity 压缩上下文" },
      { name: "afork", target: "/fork", desc: "向 Antigravity 发送 /fork" },
      { name: "alearn", target: "/learn", desc: "让 Antigravity 沉淀 Skill/Rule" },
    ];

    for (const sc of shortcuts) {
      pi.registerCommand(sc.name, {
        description: sc.desc,
        handler: async (args: string, ctx: ExtensionCommandContext) => {
          const activeProvider = configStore.get().providerId || PROVIDER_ID;
          if (ctx.model?.provider !== activeProvider) {
            ctx.ui.notify(
              `/${sc.name} 仅在 Antigravity 模型会话中可用。请先使用 /model 切换至 ${activeProvider}/* 模型。`,
              "warning",
            );
            return;
          }
          const trimmed = args.trim();
          const msg = sc.target ? (trimmed ? `${sc.target} ${trimmed}` : sc.target) : trimmed;
          if (!msg) {
            ctx.ui.notify(`用法: /${sc.name} <指令内容>`, "info");
            return;
          }
          pi.sendUserMessage(msg);
        },
      });
    }
  }
}
