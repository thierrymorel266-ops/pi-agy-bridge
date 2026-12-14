import { randomUUID } from "node:crypto";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type JsonObject,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { stateDir, type ConfigStore } from "../common/config.ts";
import { resolveEffortForModel, type CatalogModel } from "../common/model-lineup.ts";
import {
  buildOrchestratorSettingsObject,
  isOrchestratorModel,
  mergeOrchestratorIntoAgySettings,
} from "../common/orchestrator.ts";
import { seatForModel } from "../common/seat.ts";
import {
  CUSTOM_API_ID,
  looksLikeEffortRefusal,
  PROVIDER_ID,
  type AgyEvent,
  type RawUsage,
  type SeatRole,
} from "../common/types.ts";
import { hostToolInstructions } from "../features/host-tools.ts";
import { promptQuestionViaPiUi } from "../features/ask-question.ts";
import { isOwnBridgeMcpCall, type ReverseMcpBridge } from "../features/mcp-bridge.ts";
import type { OrchestrationHub } from "../features/orchestration/ledger.ts";
import type { AcpPool } from "../runtime/acp-pool.ts";
import {
  acpPromptResultToEvent,
  acpUpdateToEvents,
  createAcpStreamState,
} from "../runtime/acp-protocol.ts";
import { findAgyBinary } from "../runtime/bin.ts";
import { runAgyCli } from "../runtime/cli-runner.ts";
import { buildAgyEnv } from "../runtime/env.ts";
import { ConversationActivityTailer } from "../runtime/transcript-tail.ts";
import { BRIDGE_EXEC_TOOL_NAME, MIRROR_TOOL_NAME } from "./mirror-tool.ts";
import { buildPromptPlan, defaultMediaDir, stageImagesToDisk } from "./prompt-plan.ts";
import {
  ActiveTurnController,
  type RunRegistry,
} from "./run-registry.ts";
import type { SessionBindingStore } from "./sessions.ts";

export interface StreamDependencies {
  configStore: ConfigStore;
  sessions: SessionBindingStore;
  runs: RunRegistry;
  acpPool: AcpPool;
  orchestration: OrchestrationHub;
  getCatalog: () => readonly CatalogModel[];
  getEffortUnsupported: () => ReadonlySet<string>;
  onEffortRefused: (modelId: string) => void;
  getCurrentSessionKey: () => string;
  getCurrentCwd: () => string;
  getActiveTools?: () => readonly string[];
  getUi: () => import("@earendil-works/pi-coding-agent").ExtensionUIContext | undefined;
  mcpBridge?: ReverseMcpBridge;
}

function zeroUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function toPiUsage(raw: RawUsage | undefined, contextSizeFallback?: number): Usage {
  if (!raw) return zeroUsage();
  const input = raw.input_tokens ?? 0;
  const output = raw.output_tokens ?? 0;
  const cacheRead = raw.cache_read_tokens ?? 0;
  const cacheWrite = raw.cache_write_tokens ?? 0;
  const reasoning = raw.thinking_tokens;
  const totalTokens = raw.total_tokens ?? input + output + cacheRead + cacheWrite;
  const effectiveInput = input > 0 ? input : contextSizeFallback ?? 0;
  return {
    input: effectiveInput,
    output,
    cacheRead,
    cacheWrite,
    ...(reasoning !== undefined ? { reasoning } : {}),
    totalTokens: totalTokens > 0 ? totalTokens : effectiveInput + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function findToolResult(context: TranscriptContext, toolCallId: string) {
  for (let i = context.messages.length - 1; i >= 0; i--) {
    const m = context.messages[i]!;
    if (m.role === "assistant") break;
    if (m.role !== "toolResult" || m.toolCallId !== toolCallId) continue;
    const text = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    return { toolCallId, text, isError: m.isError, messageCount: i + 1 };
  }
  return undefined;
}

function mergeUsageSum(target: RawUsage, add: RawUsage | undefined): void {
  if (!add) return;
  if (add.input_tokens !== undefined) target.input_tokens = add.input_tokens;
  if (add.cache_read_tokens !== undefined) target.cache_read_tokens = add.cache_read_tokens;
  if (add.output_tokens !== undefined) {
    target.output_tokens = (target.output_tokens ?? 0) + add.output_tokens;
  }
  if (add.thinking_tokens !== undefined) {
    target.thinking_tokens = (target.thinking_tokens ?? 0) + add.thinking_tokens;
  }
  if (add.cache_write_tokens !== undefined) {
    target.cache_write_tokens = (target.cache_write_tokens ?? 0) + add.cache_write_tokens;
  }
}

export function createAgyStreamSimple(deps: StreamDependencies) {
  return function agyStreamSimple(
    model: Model<typeof CUSTOM_API_ID>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    const fail = (reason: string) => {
      const error = emptyAssistantMessage(model, options, "error", reason);
      stream.push({ type: "error", reason: "error", error });
      stream.end(error);
      return stream;
    };
    const sessionKey = (options?.sessionId?.trim() || deps.getCurrentSessionKey() || "default").trim();
    const activeTurn = deps.runs.getActiveTurn(sessionKey);

    // Only an answer to the call we emitted can resume a suspended stream.
    if (activeTurn?.awaitingToolCallId) {
      const result = findToolResult(context, activeTurn.awaitingToolCallId);
      if (result) {
        activeTurn.awaitingToolCallId = undefined;
        activeTurn.messageWatermark = result.messageCount;
        activeTurn.watchAbort(options?.signal);
        activeTurn.resolveBridgeResult(result.toolCallId, {
          ok: !result.isError, text: result.text, isError: result.isError,
        });
        void pumpActiveTurnToStream({ stream, model, options, turn: activeTurn, deps });
        return stream;
      }
      const reason = "Pi did not return the pending tool result";
      activeTurn.cancelAllPending(reason);
      // A fresh user message can start a new turn. Never replay the previous
      // prompt for an orphaned or mismatched tool result.
      if (context.messages.findLast((m) => m.role !== "system")?.role !== "user") return fail(reason);
    } else if (activeTurn) {
      return fail("Another Antigravity request is running for this Pi session.");
    }

    const cfg = deps.configStore.get();
    if (!cfg.enabled) return fail("pi-agy-bridge is disabled in config.");
    const bin = findAgyBinary(cfg.agyBin);
    if (!bin) return fail("Google Antigravity `agy` CLI was not found. Install agy >= 1.5 and sign in via `agy` in terminal.");

    const cwd = cfg.workspaceRoot.trim() || deps.getCurrentCwd() || process.cwd();
    const isOrch = isOrchestratorModel(model.id);
    const runId = `run_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    const recording = deps.runs.createRecording(runId, cwd, isOrch);
    const turnAbort = new AbortController();
    const turn = new ActiveTurnController(sessionKey, runId, recording, turnAbort);
    deps.runs.setActiveTurn(sessionKey, turn);

    turn.watchAbort(options?.signal);
    if (!turnAbort.signal.aborted) {
      void executeAgyTurn({ turn, bin, cwd, model, context, options, deps }).catch((err) => {
        // Setup failures, including MCP startup or staging, must also wake the stream.
        turn.enqueue({ kind: "turn_done", ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    }
    void pumpActiveTurnToStream({ stream, model, options, turn, deps });

    return stream;
  };
}

function emptyAssistantMessage(
  model: Model<typeof CUSTOM_API_ID>,
  options: SimpleStreamOptions | undefined,
  stopReason: AssistantMessage["stopReason"],
  errorMessage?: string,
): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    ...(options?.reasoning ? { thinkingLevel: options.reasoning } : {}),
    usage: zeroUsage(),
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: Date.now(),
  };
}

/** Background producer: runs ACP (or CLI fallback) and pushes events into ActiveTurnController. */
async function executeAgyTurn(params: {
  turn: ActiveTurnController;
  bin: string;
  cwd: string;
  model: Model<typeof CUSTOM_API_ID>;
  context: TranscriptContext;
  options?: SimpleStreamOptions;
  deps: StreamDependencies;
}): Promise<void> {
  const { turn, bin, cwd, model, context, options, deps } = params;
  const cfg = deps.configStore.get();
  const env = buildAgyEnv(cfg);
  const binding = deps.sessions.get(turn.sessionKey);
  const currentLeaf = deps.sessions.getCurrentLeaf(turn.sessionKey);
  // Pi's official subagent can start a worker with --tools read, which removes
  // even our hidden replay tool. Never emit a call Pi cannot execute.
  const canMirror = deps.getActiveTools?.().includes(MIRROR_TOOL_NAME) ?? true;
  const bridge = cfg.mcpBridge ? deps.mcpBridge : undefined;
  if (context.messages.some((m) => m.role === "system" && (m.toolsAdded || m.toolsRemoved))) {
    turn.declaredTools = new Set(getCurrentTools(context.messages).map((tool) => tool.name));
  }
  if (bridge && !bridge.isRunning()) await bridge.start();
  if (turn.abortController.signal.aborted) return;
  bridge?.noteToolsChanged();
  const exposed = bridge?.getExposedTools(turn.sessionKey) ?? [];
  const ownBridgeServerName = exposed.length ? bridge?.serverName : undefined;
  const plan = buildPromptPlan({
    messages: context.messages,
    binding,
    currentLeafId: currentLeaf,
    promptMaxBytes: cfg.promptMaxBytes,
    cloakSystemPrompt: cfg.cloakSystemPrompt,
    providerId: cfg.providerId || PROVIDER_ID,
    systemPrompt: getCurrentSystemPrompt(context.messages),
    hostToolInstructions: ownBridgeServerName ? hostToolInstructions(ownBridgeServerName, exposed) : undefined,
  });

  turn.messageWatermark = plan.messageWatermark;
  const isOrch = isOrchestratorModel(model.id);
  const catalogEntry = deps.getCatalog().find((m) => m.id === model.id);
  const effort = isOrch
    ? ""
    : resolveEffortForModel(
        catalogEntry,
        options?.reasoning,
        cfg.defaultEffort,
        deps.getEffortUnsupported(),
      );

  const orchSettings = isOrch
    ? buildOrchestratorSettingsObject(cfg, (id) => deps.getCatalog().find((m) => m.id === id)?.efforts)
    : undefined;
  const mergedSettings = mergeOrchestratorIntoAgySettings(cfg.agySettings, orchSettings);
  const useCliOnly = cfg.transport === "cli" || Boolean(mergedSettings);

  const ledger = deps.orchestration.attach(
    turn.sessionKey,
    plan.conversationId ?? "",
    isOrch,
  );
  ledger.beginTurn(isOrch ? model.id : undefined, cfg.nativeSubagents);
  let successful = false;

  const tailUsage: RawUsage = {};
  turn.conversationId = plan.conversationId;
  let tailer: ConversationActivityTailer | null = plan.conversationId
    ? new ConversationActivityTailer(plan.conversationId, undefined, true)
    : null;

  const syncTailer = (convId?: string) => {
    if (convId && (!tailer || convId !== turn.conversationId)) {
      turn.conversationId = convId;
      ledger.setConversationId(convId);
      tailer = new ConversationActivityTailer(convId);
    }
    if (!tailer) return;
    const polled = tailer.poll();
    for (const r of polled.responses) {
      if (r.model) {
        const seat = seatForModel(r.model);
        turn.activeSeat = seat;
        turn.activeModel = r.model;
        ledger.noteSeatResponse({
          role: seat,
          model: r.model,
          contextTokens: r.contextTokens,
          cacheReadTokens: r.usage?.cache_read_tokens,
          inputTokens: r.usage?.input_tokens,
          outputTokens: r.usage?.output_tokens,
        });
      }
      mergeUsageSum(tailUsage, r.usage);
    }
    for (const bg of polled.backgroundLogs) {
      ledger.noteBackground(bg.taskId, bg.lines, bg.skipped);
    }
  };

  const pollTimer = setInterval(() => syncTailer(turn.conversationId), 500);
  pollTimer.unref?.();

  const addDirs = [...cfg.addDirs];
  if (plan.contextTransferDir) addDirs.push(plan.contextTransferDir);

  let bridgeDir: string | null = null;
  const ui = cfg.askQuestionBridge ? deps.getUi() : undefined;

  const handleAgyEvent = (ev: AgyEvent) => {
    if (ev.kind === "init") {
      if (ev.conversationId) syncTailer(ev.conversationId);
      return;
    }
    if (ev.kind === "usage_context") {
      ledger.noteContext(ev.used, ev.size);
      return;
    }
    if (ev.kind === "plan") {
      if (ev.entries && ev.entries.length > 0) ledger.notePlanEntries(ev.entries);
      if (ev.text) ledger.notePlan(ev.text);
      return;
    }
    if (ev.kind === "mode") {
      ledger.noteMode(ev.modeId);
      return;
    }
    if (ev.kind === "title") {
      ledger.noteTitle(ev.title);
      return;
    }
    if (ev.kind === "text_delta" || ev.kind === "thought_delta") {
      if (ev.model) {
        turn.activeModel = ev.model;
        turn.activeSeat = seatForModel(ev.model);
      }
      turn.enqueue({
        kind: "stream_chunk",
        chunkKind: ev.kind === "text_delta" ? "text" : "thought",
        delta: ev.delta,
      });
      return;
    }
    if (ev.kind === "tool_start") {
      const seat = ev.seat ?? (ev.model ? seatForModel(ev.model) : turn.activeSeat);
      const mdl = ev.model ?? (turn.activeModel || model.id);
      if (canMirror && !isOwnBridgeMcpCall(ev.name, ownBridgeServerName, ev.args)) {
        turn.recording.noteStart({
          callId: ev.callId,
          name: ev.name,
          args: ev.args,
          seat,
          model: mdl,
        });
      }
      ledger.noteToolStep({
        callId: ev.callId,
        tool: ev.name,
        args: ev.args,
        seat,
        model: mdl,
        state: "ACTIVE",
      });
      return;
    }
    if (ev.kind === "tool_update") {
      const seat = ev.seat ?? turn.activeSeat;
      ledger.noteToolStep({
        callId: ev.callId,
        tool: ev.name ?? "tool",
        args: ev.args,
        seat,
        state: ev.status ?? "ACTIVE",
      });
      return;
    }
    if (ev.kind === "tool_end") {
      const seat = ev.seat ?? (ev.model ? seatForModel(ev.model) : turn.activeSeat);
      const mdl = ev.model ?? (turn.activeModel || model.id);
      ledger.noteToolStep({
        callId: ev.callId,
        tool: ev.name,
        args: ev.args,
        seat,
        model: mdl,
        state: ev.status ?? "DONE",
      });
      // Suppress emitting a duplicate `agy_tool` mirror card for our own reverse MCP bridge tools
      if (!canMirror || isOwnBridgeMcpCall(ev.name, ownBridgeServerName, ev.args)) {
        return;
      }
      const rec = turn.recording.noteFinish({
        callId: ev.callId,
        name: ev.name,
        args: ev.args,
        output: ev.output,
        error: ev.error,
        status: ev.status,
        seat,
        model: mdl,
      });
      turn.enqueue({ kind: "mirror_tool", stepIndex: rec.stepIndex, step: rec });
      return;
    }
  };

  try {
    let outcome: { ok: boolean; conversationId?: string; error?: string; usage?: RawUsage } | null = null;
    let streamStarted = false;

    const trackedHandleEvent = (ev: AgyEvent) => {
      if (ev.kind === "text_delta" || ev.kind === "thought_delta" || ev.kind === "tool_start" || ev.kind === "tool_end") {
        streamStarted = true;
      }
      handleAgyEvent(ev);
    };

    await options?.onPayload?.(
      {
        provider: cfg.providerId || PROVIDER_ID,
        model: model.id,
        effort,
        transport: useCliOnly ? "cli" : cfg.transport,
        resumedConversation: Boolean(plan.conversationId),
        promptBytes: Buffer.byteLength(plan.prompt, "utf8"),
      },
      model,
    );

    if (!useCliOnly) {
      let acquiredProc: ReturnType<typeof deps.acpPool.acquire> | undefined;
      let openedSessionId: string | undefined;
      try {
        const mcpSrv = bridge?.acpMcpServer(turn.sessionKey);
        const proc = deps.acpPool.acquire({
          bin,
          cwd,
          env,
          permissionMode: cfg.permissionMode,
          formElicitation: Boolean(ui),
          sandbox: cfg.sandbox,
          agent: cfg.agent,
          addDirs,
        });
        acquiredProc = proc;
        const opened = await proc.openSession({
          requestedSessionId: plan.conversationId,
          cwd,
          addDirs,
          mcpServers: mcpSrv ? [mcpSrv] : [],
          signal: turn.abortController.signal,
        });
        openedSessionId = opened.sessionId;
        syncTailer(opened.sessionId);

        await proc.applySessionConfig(
          opened.sessionId,
          { mode: cfg.permissionMode, model: model.id, effort },
          turn.abortController.signal,
        );

        const acpState = createAcpStreamState();
        const promptRes = await proc.prompt({
          sessionId: opened.sessionId,
          text: plan.prompt,
          images: plan.images,
          timeoutMs: cfg.timeoutMs,
          longToolIdleMs: cfg.longToolIdleMinutes * 60_000,
          signal: turn.abortController.signal,
          onElicitation: ui ? (params, signal) => {
            streamStarted = true;
            return promptQuestionViaPiUi(ui, params, signal);
          } : undefined,
          onUpdate: (update) => {
            for (const ev of acpUpdateToEvents(update, acpState)) {
              trackedHandleEvent(ev);
            }
          },
        });
        const finalEv = acpPromptResultToEvent(
          opened.sessionId,
          promptRes,
          acpState.accumulatedText,
          acpState.lastUsage,
        );
        outcome = {
          ok: finalEv.ok,
          conversationId: finalEv.conversationId,
          error: finalEv.error,
          usage: finalEv.usage,
        };
      } catch (err) {
        if (openedSessionId && acquiredProc && !streamStarted && !turn.hasBridgedTool) {
          void acquiredProc.closeSession(openedSessionId);
        }
        if (turn.abortController.signal.aborted || streamStarted || turn.hasBridgedTool) {
          throw err;
        }
        // Pre-stream ACP failure falls back seamlessly to CLI -p
      }
    }

    if (!outcome) {
      const mediaDir = defaultMediaDir(stateDir());
      const stagedPaths = stageImagesToDisk(plan.images, mediaDir);
      const cliAddDirs = [...addDirs];
      if (stagedPaths.length > 0 && !cliAddDirs.includes(mediaDir)) {
        cliAddDirs.push(mediaDir);
      }
      bridgeDir = bridge?.ensureCliAddDir(stateDir(), turn.sessionKey) ?? null;
      if (bridgeDir) cliAddDirs.push(bridgeDir);

      const promptWithImages =
        stagedPaths.length > 0
          ? `${plan.prompt}\n\n[Attached Image Files]\n${stagedPaths.map((p) => `- ${p}`).join("\n")}`
          : plan.prompt;

      const runCliOnce = (eff: string) =>
        runAgyCli({
          bin,
          cwd,
          env,
          prompt: promptWithImages,
          model: model.id,
          effort: eff,
          mode: cfg.permissionMode,
          sandbox: cfg.sandbox,
          agent: cfg.agent,
          agySettings: mergedSettings,
          conversationId: plan.conversationId,
          addDirs: cliAddDirs,
          extraArgs: cfg.extraArgs,
          timeoutMs: cfg.timeoutMs,
          signal: turn.abortController.signal,
          onEvent: trackedHandleEvent,
        });

      let cliRes = await runCliOnce(effort);
      const canRetry = !streamStarted && !turn.hasBridgedTool && !turn.abortController.signal.aborted;
      if (!cliRes.ok && canRetry && effort && (cliRes.effortRefused || looksLikeEffortRefusal(cliRes.error ?? ""))) {
        deps.onEffortRefused(model.id);
        cliRes = await runCliOnce("");
      }
      outcome = {
        ok: cliRes.ok,
        conversationId: cliRes.conversationId,
        error: cliRes.error,
        usage: cliRes.usage,
      };
    }

    if (turn.abortController.signal.aborted) return;
    syncTailer(outcome.conversationId);
    const mergedUsage: RawUsage = {
      ...tailUsage,
      ...(outcome.usage ?? {}),
    };
    if ((mergedUsage.output_tokens ?? 0) === 0 && (tailUsage.output_tokens ?? 0) > 0) {
      mergedUsage.output_tokens = tailUsage.output_tokens;
    }

    if (outcome.ok && outcome.conversationId) {
      try {
        await deps.sessions.set(turn.sessionKey, {
          conversationId: outcome.conversationId,
          lastLeafId: currentLeaf,
          lastMessageCount: turn.messageWatermark + 1,
          updatedAt: Date.now(),
        }, turn.abortController.signal);
      } catch (err) {
        // The remote turn already completed. A local cache error must not cause Pi to repeat it.
        if (turn.abortController.signal.aborted) return;
        deps.getUi()?.notify(`Antigravity 会话绑定保存失败，下一轮可能无法续接。${String(err)}`, "warning");
      }
    }

    successful = outcome.ok;
    turn.finalUsage = mergedUsage;
    turn.enqueue({
      kind: "turn_done",
      ok: outcome.ok,
      conversationId: outcome.conversationId,
      error: outcome.error,
      usage: mergedUsage,
    });
  } finally {
    if (bridgeDir) bridge?.releaseCliAddDir(bridgeDir);
    clearInterval(pollTimer);
    // A new request may already have replaced an aborted turn of this session.
    const active = deps.runs.getActiveTurn(turn.sessionKey);
    if (!active || active === turn) {
      ledger.settle(turn.abortController.signal.aborted ? "CANCELED" : successful ? "DONE" : "ERROR");
    }
  }
}

async function pumpActiveTurnToStream(params: {
  stream: AssistantMessageEventStream;
  model: Model<typeof CUSTOM_API_ID>;
  options?: SimpleStreamOptions;
  turn: ActiveTurnController;
  deps: StreamDependencies;
}): Promise<void> {
  const { stream, model, options, turn, deps } = params;
  const content: (TextContent | ThinkingContent | ToolCall)[] = [];
  let openBlockType: "text" | "thinking" | null = null;
  let openIndex = -1;
  let openText = "";

  const partial = (
    stopReason: AssistantMessage["stopReason"] = "stop",
    errorMessage?: string,
    includeUsage = false,
  ): AssistantMessage => ({
    role: "assistant",
    content: [...content],
    api: model.api,
    provider: model.provider,
    model: model.id,
    ...(options?.reasoning ? { thinkingLevel: options.reasoning } : {}),
    usage: includeUsage ? toPiUsage(turn.finalUsage) : zeroUsage(),
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: Date.now(),
  });

  const closeOpenBlock = () => {
    if (openBlockType === null || openIndex < 0) return;
    if (openBlockType === "thinking") {
      stream.push({ type: "thinking_end", contentIndex: openIndex, content: openText, partial: partial() });
    } else {
      stream.push({ type: "text_end", contentIndex: openIndex, content: openText, partial: partial() });
    }
    openBlockType = null;
    openIndex = -1;
    openText = "";
  };

  const pushChunk = (kind: "text" | "thought", delta: string) => {
    if (!delta) return;
    const targetType = kind === "thought" ? "thinking" : "text";
    if (openBlockType !== targetType) {
      closeOpenBlock();
      openBlockType = targetType;
      openIndex = content.length;
      openText = "";
      if (targetType === "thinking") {
        content.push({ type: "thinking", thinking: "" });
        stream.push({ type: "thinking_start", contentIndex: openIndex, partial: partial() });
      } else {
        content.push({ type: "text", text: "" });
        stream.push({ type: "text_start", contentIndex: openIndex, partial: partial() });
      }
    }
    openText += delta;
    if (targetType === "thinking") {
      (content[openIndex] as ThinkingContent).thinking = openText;
      stream.push({ type: "thinking_delta", contentIndex: openIndex, delta, partial: partial() });
    } else {
      (content[openIndex] as TextContent).text = openText;
      stream.push({ type: "text_delta", contentIndex: openIndex, delta, partial: partial() });
    }
  };

  const emitToolCall = (tc: ToolCall) => {
    closeOpenBlock();
    turn.awaitingToolCallId = tc.id;
    const contentIndex = content.length;
    content.push(tc);
    const message = partial("toolUse");
    stream.push({ type: "toolcall_start", contentIndex, partial: message });
    stream.push({ type: "toolcall_end", contentIndex, toolCall: tc, partial: message });
    stream.push({ type: "done", reason: "toolUse", message });
    stream.end(message);
  };

  stream.push({ type: "start", partial: partial() });

  while (true) {
    const ev = await turn.nextEvent();

    if (ev.kind === "stream_chunk") {
      pushChunk(ev.chunkKind, ev.delta);
      continue;
    }

    if (ev.kind === "mirror_tool") {
      const tc: ToolCall = {
        type: "toolCall",
        id: `agytc_${turn.runId}_${ev.stepIndex}`,
        name: MIRROR_TOOL_NAME,
        arguments: {
          run: turn.runId,
          step: ev.stepIndex,
          tool: ev.step.name,
          input: (ev.step.args && typeof ev.step.args === "object" ? ev.step.args : {}) as JsonObject,
          seat: ev.step.seat ?? "unknown",
          isOrchestrator: turn.recording.isOrchestrator,
        },
      };
      return emitToolCall(tc);
    }

    if (ev.kind === "bridge_tool") {
      const b = ev.bridgeCall;
      const tc: ToolCall = b.isDirectActive
        ? {
            type: "toolCall",
            id: b.callId,
            name: b.piToolName,
            arguments: b.rawArgs as JsonObject,
          }
        : {
            type: "toolCall",
            id: b.callId,
            name: BRIDGE_EXEC_TOOL_NAME,
            arguments: { tool: b.piToolName, args: b.rawArgs as JsonObject },
          };
      return emitToolCall(tc);
    }

    if (ev.kind === "turn_abort") {
      closeOpenBlock();
      deps.runs.clearActiveTurn(turn.sessionKey, turn);
      const msg = partial("aborted", ev.reason, true);
      stream.push({ type: "error", reason: "aborted", error: msg });
      stream.end(msg);
      return;
    }

    if (ev.kind === "turn_done") {
      closeOpenBlock();
      deps.runs.clearActiveTurn(turn.sessionKey, turn);
      if (!ev.ok) {
        const isAborted = options?.signal?.aborted || /abort|cancelled|canceled/i.test(ev.error ?? "");
        const stopReason = isAborted ? "aborted" : "error";
        const msg = partial(stopReason, ev.error ?? "Antigravity turn failed", true);
        stream.push({ type: "error", reason: stopReason, error: msg });
        stream.end(msg);
        return;
      }
      const msg = partial("stop", undefined, true);
      stream.push({ type: "done", reason: "stop", message: msg });
      stream.end(msg);
      return;
    }
  }
}
