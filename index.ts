import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { ConfigStore, stateDir } from "./src/common/config.ts";
import { projectCatalogToPiModels, type CatalogModel } from "./src/common/model-lineup.ts";
import { CUSTOM_API_ID, PROVIDER_ID } from "./src/common/types.ts";
import { ConsoleServer } from "./src/console/server.ts";
import { createAgyAskTool } from "./src/features/ask-tool.ts";
import { registerBtwEntryRenderer } from "./src/features/btw.ts";
import { openConsoleWithNotify, registerAgyCommands } from "./src/features/commands.ts";
import { ReverseMcpBridge } from "./src/features/mcp-bridge.ts";
import { OrchestrationHub } from "./src/features/orchestration/ledger.ts";
import { openOrchestrationOverlay } from "./src/features/orchestration/overlay.ts";
import { ORCHESTRATION_WIDGET_KEY, syncOrchestrationWidget } from "./src/features/orchestration/widget.ts";
import { createAgyBridgeExecTool, createAgyMirrorTool } from "./src/provider/mirror-tool.ts";
import { defaultContextTransferDir, defaultMediaDir, sweepExpiredFiles } from "./src/provider/prompt-plan.ts";
import { RunRegistry } from "./src/provider/run-registry.ts";
import { SessionBindingStore } from "./src/provider/sessions.ts";
import { createAgyStreamSimple } from "./src/provider/stream.ts";
import { AcpPool } from "./src/runtime/acp-pool.ts";
import { findAgyBinary } from "./src/runtime/bin.ts";
import { buildAgyEnv } from "./src/runtime/env.ts";
import {
  fetchAgyModels,
  loadInitialModels,
  readEffortUnsupported,
  rememberEffortUnsupported,
} from "./src/runtime/models.ts";

function resolveSessionKey(ctx: ExtensionContext | undefined): string {
  if (!ctx) return "default";
  return (
    // Pi passes getSessionId() to the provider, including for persisted sessions.
    ctx.sessionManager.getSessionId()?.trim() ||
    ctx.sessionManager.getSessionFile()?.trim() ||
    ctx.cwd ||
    "default"
  );
}

export default async function piAgyLinkExtension(pi: ExtensionAPI): Promise<void> {
  const configStore = new ConfigStore();
  const initialCfg = configStore.get();
  const providerId = initialCfg.providerId || PROVIDER_ID;
  const initialLoaded = loadInitialModels();
  let catalog: CatalogModel[] = initialLoaded.models;
  let effortUnsupported = readEffortUnsupported();

  const sessions = new SessionBindingStore();
  const runs = new RunRegistry();
  const acpPool = new AcpPool();
  const orchestration = new OrchestrationHub();

  let currentCtx: ExtensionContext | undefined;
  let currentSessionKey = "default";
  let currentCwd = process.cwd();
  let currentModelId = "";
  let backgroundRefreshStarted = false;

  const mcpBridge = new ReverseMcpBridge({
    getAllTools: () => pi.getAllTools(),
    getActiveTools: () => pi.getActiveTools(),
    getConfig: () => configStore.get(),
    runs,
  });

  const syncProvider = () => {
    const cfg = configStore.get();
    const models = projectCatalogToPiModels(catalog, cfg, effortUnsupported);
    pi.registerProvider(providerId, {
      name: "Antigravity (agy CLI)",
      baseUrl: "agy-link://antigravity",
      apiKey: "agy-cli-session",
      api: CUSTOM_API_ID,
      models,
      streamSimple: createAgyStreamSimple({
        configStore,
        sessions,
        runs,
        acpPool,
        orchestration,
        getCatalog: () => catalog,
        getEffortUnsupported: () => effortUnsupported,
        onEffortRefused: (modelId) => {
          effortUnsupported = rememberEffortUnsupported(modelId);
          syncProvider();
        },
        getCurrentSessionKey: () => currentSessionKey,
        getCurrentCwd: () => currentCwd,
        getActiveTools: () => pi.getActiveTools(),
        getUi: () => currentCtx?.hasUI ? currentCtx.ui : undefined,
        mcpBridge,
      }) as unknown as import("@earendil-works/pi-coding-agent").ProviderConfig["streamSimple"],
      refreshModels: async ({ allowNetwork, signal }) => {
        const curCfg = configStore.get();
        // Pi awaits the cache-only refresh phase during startup.
        const curBin = allowNetwork && findAgyBinary(curCfg.agyBin);
        if (!curBin) return projectCatalogToPiModels(catalog, curCfg, effortUnsupported);
        try {
          catalog = await fetchAgyModels(curBin, buildAgyEnv(curCfg), signal);
        } catch {
          // keep current catalog on offline/transient error
        }
        return projectCatalogToPiModels(catalog, curCfg, effortUnsupported);
      },
    });
  };

  syncProvider();

  const consoleServer = new ConsoleServer({
    configStore,
    acpPool,
    orchestration,
    mcpBridge,
    getCatalog: () => catalog,
    setCatalog: (next) => {
      catalog = next;
    },
    getCurrentModel: () => currentModelId,
    getCurrentSessionKey: () => currentSessionKey,
    getCurrentCwd: () => currentCwd,
    onConfigChanged: () => {
      syncProvider();
      syncOrchestrationWidget(currentCtx, configStore.get(), orchestration, currentSessionKey);
    },
  });

  // Register tools (agy_tool and agy_bridge_exec stay hidden from LLM schemas via prepareLoadout)
  pi.registerTool(createAgyMirrorTool(runs));
  pi.registerTool(createAgyBridgeExecTool());
  pi.registerTool(createAgyAskTool({ configStore, getCatalog: () => catalog }));

  // Renderers & commands & shortcuts
  registerBtwEntryRenderer(pi);
  registerAgyCommands({
    pi,
    configStore,
    consoleServer,
    sessions,
    acpPool,
    orchestration,
    mcpBridge,
    getCatalog: () => catalog,
    setCatalog: (next) => {
      catalog = next;
    },
    onProviderSync: syncProvider,
    getCurrentSessionKey: (ctx) => resolveSessionKey(ctx ?? currentCtx),
  });

  const configuredShortcut = initialCfg.orchestrationShortcut.trim();
  if (configuredShortcut !== "") {
    try {
      pi.registerShortcut(configuredShortcut as KeyId, {
        description: "打开 Antigravity Orchestrator 编排详情浮层",
        handler: async (ctx) => {
          if (!configStore.get().showOrchestration) {
            ctx.ui.notify("Orchestrator 编排显示已在设置中关闭。", "info");
            return;
          }
          await openOrchestrationOverlay({
            ctx,
            hub: orchestration,
            sessionKey: resolveSessionKey(ctx),
            onOpenBrowser: () => openConsoleWithNotify(consoleServer, ctx, "orchestration"),
          });
        },
      });
    } catch {
      // Ignore invalid user-supplied shortcut strings so extension loading never breaks
    }
  }

  const unsubOrchWidget = orchestration.subscribe((snap) => {
    if (snap.session === currentSessionKey) {
      syncOrchestrationWidget(currentCtx, configStore.get(), orchestration, currentSessionKey);
    }
  });

  const refreshContextPointer = (ctx: ExtensionContext) => {
    currentCtx = ctx;
    currentCwd = ctx.cwd || process.cwd();
    currentSessionKey = resolveSessionKey(ctx);
    sessions.noteSessionFile(currentSessionKey, ctx.sessionManager.getSessionFile());
    currentModelId = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "";
    sessions.setCurrentLeaf(currentSessionKey, ctx.sessionManager.getLeafId() ?? undefined);
  };

  pi.on("session_start", async (_event, ctx) => {
    refreshContextPointer(ctx);
    const cfg = configStore.get();
    sweepExpiredFiles(defaultMediaDir(stateDir()));
    sweepExpiredFiles(defaultContextTransferDir(stateDir()));

    syncOrchestrationWidget(ctx, cfg, orchestration, currentSessionKey);

    if (initialLoaded.stale && !backgroundRefreshStarted) {
      backgroundRefreshStarted = true;
      const curBin = findAgyBinary(cfg.agyBin);
      if (curBin) {
        void fetchAgyModels(curBin, buildAgyEnv(cfg))
          .then((fresh) => {
            catalog = fresh;
            syncProvider();
          })
          .catch(() => undefined);
      }
    }
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    refreshContextPointer(ctx);
  });

  pi.on("model_select", async (event, ctx) => {
    refreshContextPointer(ctx);
    currentModelId = `${event.model.provider}/${event.model.id}`;
    syncOrchestrationWidget(ctx, configStore.get(), orchestration, currentSessionKey);
  });

  pi.on("session_tree", async (event, ctx) => {
    refreshContextPointer(ctx);
    sessions.setCurrentLeaf(currentSessionKey, event.newLeafId ?? undefined);
    await sessions.markBranchChanged(currentSessionKey);
  });

  pi.on("session_before_fork", async (_event, ctx) => {
    refreshContextPointer(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    refreshContextPointer(ctx);
    await sessions.markBranchChanged(currentSessionKey);
  });

  pi.on("agent_end", async (_event, ctx) => {
    refreshContextPointer(ctx);
    syncOrchestrationWidget(ctx, configStore.get(), orchestration, currentSessionKey);
  });

  pi.on("agent_settled", async (event, ctx) => {
    refreshContextPointer(ctx);
    const turn = runs.getActiveTurn(currentSessionKey);
    if (turn && (event.aborted || turn.awaitingToolCallId)) {
      turn.cancelAllPending(event.aborted ? "Agent run aborted" : "Pi ended before returning the tool result");
    }
    syncOrchestrationWidget(ctx, configStore.get(), orchestration, currentSessionKey);
  });

  pi.on("session_shutdown", async () => {
    unsubOrchWidget();
    runs.cancelAllActiveTurns("Session shutdown");
    currentCtx?.ui.setWidget(ORCHESTRATION_WIDGET_KEY, undefined);
    acpPool.dispose();
    await mcpBridge.close();
    await consoleServer.stop();
    orchestration.clear();
  });
}
