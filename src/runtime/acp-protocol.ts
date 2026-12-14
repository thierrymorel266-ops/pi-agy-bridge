import {
  asRecord,
  type AgyEvent,
  type AvailableCommandInfo,
  type PermissionMode,
  type RawUsage,
} from "../common/types.ts";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface AcpAdvertisedModel {
  slug: string;
  label: string;
}

export interface AcpStreamState {
  accumulatedText: string;
  lastUsage: RawUsage;
  lastContextUsed: number;
  lastContextSize: number;
  toolArgsByCallId: Map<string, { name: string; args: unknown; started: boolean }>;
  rejectedCalls: Set<string>;
}

export function createAcpStreamState(): AcpStreamState {
  return {
    accumulatedText: "",
    lastUsage: {},
    lastContextUsed: 0,
    lastContextSize: 0,
    toolArgsByCallId: new Map(),
    rejectedCalls: new Set(),
  };
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

const ACP_TERMINAL_STATUSES = new Set(["completed", "failed", "error", "cancelled", "canceled"]);
const ACP_CONTENT_MAX_CHARS = 24_000;

export function isAcpTerminalStatus(rawStatus: string | undefined): boolean {
  return rawStatus !== undefined && rawStatus !== "" && ACP_TERMINAL_STATUSES.has(rawStatus);
}

function clipContent(text: string): string {
  const trimmed = text.replace(/\s+$/, "");
  return trimmed.length > ACP_CONTENT_MAX_CHARS ? trimmed.slice(0, ACP_CONTENT_MAX_CHARS) + "\n…" : trimmed;
}

function renderAcpContentBlock(item: unknown): string {
  const it = asRecord(item);
  if (!it) return typeof item === "string" ? item : "";
  const type = typeof it.type === "string" ? it.type : "";
  if (type === "content") {
    const inner = asRecord(it.content);
    if (inner) return renderAcpContentBlock(inner);
  }
  if (type === "text" && typeof it.text === "string") return it.text;
  if (type === "diff") {
    const path = typeof it.path === "string" ? it.path : "";
    const oldText = typeof it.oldText === "string" ? it.oldText : "";
    const newText = typeof it.newText === "string" ? it.newText : "";
    const lines: string[] = [path === "" ? "--- diff ---" : `--- ${path} ---`];
    if (oldText !== "") lines.push(...oldText.split("\n").map((l) => `-${l}`));
    if (newText !== "") lines.push(...newText.split("\n").map((l) => `+${l}`));
    return lines.join("\n");
  }
  if (type === "terminal") {
    const output = typeof it.output === "string" ? it.output : "";
    const exit = num(it.exitCode);
    const head = exit !== undefined && exit !== 0 ? `[exit code ${exit}]\n` : "";
    return head + output;
  }
  if (type === "resource_link" || type === "resource") {
    const name = typeof it.name === "string" ? it.name : typeof it.title === "string" ? it.title : "";
    const uri = typeof it.uri === "string" ? it.uri : "";
    return `[${name || "resource"}]${uri ? " " + uri : ""}`;
  }
  if (type === "image") return "[image]";
  const nested = asRecord(it.content);
  if (nested && typeof nested.text === "string") return nested.text;
  if (typeof it.text === "string") return it.text;
  return "";
}

export function extractAcpToolOutput(update: Record<string, unknown>): string | undefined {
  const rawOutput = update.rawOutput;
  if (typeof rawOutput === "string") return rawOutput;
  const ro = asRecord(rawOutput);
  if (ro) {
    if (typeof ro.output === "string") return ro.output;
    if (typeof ro.text === "string") return ro.text;
    if (typeof ro.result === "string") return ro.result;
  }
  const content = update.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      const rendered = renderAcpContentBlock(item);
      if (rendered !== "") parts.push(clipContent(rendered));
    }
    if (parts.length > 0) return parts.join("\n");
  }
  if (ro) {
    try {
      return JSON.stringify(ro);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extractAcpToolError(update: Record<string, unknown>, status: string): string | undefined {
  const ro = asRecord(update.rawOutput);
  if (typeof ro?.error === "string" && ro.error !== "") return ro.error;
  const errObj = asRecord(ro?.error);
  if (typeof errObj?.message === "string" && errObj.message !== "") return errObj.message;
  if (status === "failed" || status === "error") return extractAcpToolOutput(update) || "tool execution failed";
  if (status === "cancelled" || status === "canceled") return "tool execution canceled";
  return undefined;
}

export function extractAvailableCommands(update: Record<string, unknown>): AvailableCommandInfo[] | null {
  if (update.sessionUpdate !== "available_commands_update") return null;
  const raw = update.availableCommands;
  if (!Array.isArray(raw)) return null;
  const out: AvailableCommandInfo[] = [];
  for (const item of raw) {
    const o = asRecord(item);
    const name = typeof o?.name === "string" ? o.name.trim() : "";
    if (!name) continue;
    const description = typeof o?.description === "string" ? o.description.trim() : undefined;
    const input = asRecord(o?.input);
    const inputHint = typeof input?.hint === "string" && input.hint.trim() !== "" ? input.hint.trim() : undefined;
    out.push({ name, ...(description ? { description } : {}), ...(inputHint ? { inputHint } : {}) });
  }
  return out;
}

export function acpUsageToRawUsage(u: unknown): RawUsage {
  const o = asRecord(u);
  if (!o) return {};
  const out: RawUsage = {};
  const inT = num(o.inputTokens) ?? num(o.input_tokens);
  const outT = num(o.outputTokens) ?? num(o.output_tokens);
  const cr = num(o.cachedReadTokens) ?? num(o.cache_read_tokens) ?? num(o.cached_read_tokens);
  const cw = num(o.cachedWriteTokens) ?? num(o.cache_write_tokens) ?? num(o.cached_write_tokens);
  const th = num(o.thoughtTokens) ?? num(o.thinking_tokens);
  const tot = num(o.totalTokens) ?? num(o.total_tokens);
  if (inT !== undefined) out.input_tokens = inT;
  if (outT !== undefined) out.output_tokens = outT;
  if (cr !== undefined) out.cache_read_tokens = cr;
  if (cw !== undefined) out.cache_write_tokens = cw;
  if (th !== undefined) out.thinking_tokens = th;
  if (tot !== undefined) out.total_tokens = tot;
  return out;
}

export function acpUpdateToEvents(
  update: Record<string, unknown>,
  state: AcpStreamState,
): AgyEvent[] {
  const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
  if (kind === "agent_message_chunk") {
    const content = asRecord(update.content);
    if (content?.type === "text" && typeof content.text === "string" && content.text !== "") {
      state.accumulatedText += content.text;
      return [{ kind: "text_delta", delta: content.text }];
    }
    return [];
  }
  if (kind === "agent_thought_chunk") {
    const content = asRecord(update.content);
    if (content?.type === "text" && typeof content.text === "string" && content.text !== "") {
      return [{ kind: "thought_delta", delta: content.text }];
    }
    return [];
  }
  if (kind === "usage_update") {
    const used = num(update.used);
    const size = num(update.size);
    if (used !== undefined) state.lastContextUsed = used;
    if (size !== undefined) state.lastContextSize = size;
    const detailed = acpUsageToRawUsage(update);
    if (
      detailed.output_tokens !== undefined ||
      detailed.cache_read_tokens !== undefined ||
      detailed.cache_write_tokens !== undefined ||
      detailed.thinking_tokens !== undefined
    ) {
      state.lastUsage = { ...state.lastUsage, ...detailed };
    }
    if (used !== undefined || size !== undefined) {
      return [{ kind: "usage_context", ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) }];
    }
    return [];
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const callId =
      typeof update.toolCallId === "string" && update.toolCallId !== ""
        ? update.toolCallId
        : `acp-tc-${Date.now()}`;
    const prev = state.toolArgsByCallId.get(callId);
    const name =
      typeof update.name === "string" && update.name !== ""
        ? update.name
        : prev?.name ?? (typeof update.title === "string" && update.title !== "" ? update.title : "tool");
    const args = update.rawInput ?? update.args ?? prev?.args ?? {};
    const wasStarted = prev?.started === true;
    state.toolArgsByCallId.set(callId, { name, args, started: true });

    const rawStatus = typeof update.status === "string" ? update.status.toLowerCase() : "";
    const terminal = isAcpTerminalStatus(rawStatus);
    if (!terminal) {
      if (!wasStarted) {
        return [{ kind: "tool_start", callId, name, args }];
      }
      return [{ kind: "tool_update", callId, name, args, ...(rawStatus ? { status: rawStatus } : {}) }];
    }

    const output = extractAcpToolOutput(update);
    let error =
      rawStatus === "failed" || rawStatus === "error" || rawStatus === "cancelled" || rawStatus === "canceled"
        ? extractAcpToolError(update, rawStatus)
        : undefined;
    if (state.rejectedCalls.delete(callId) && rawStatus !== "completed") {
      const reason = "Permission rejected by active policy.";
      error = error ? `${reason}\n\n${error}` : reason;
    }
    const events: AgyEvent[] = [];
    if (!wasStarted) {
      events.push({ kind: "tool_start", callId, name, args });
    }
    events.push({
      kind: "tool_end",
      callId,
      name,
      args,
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
      status: rawStatus === "completed" ? "DONE" : rawStatus === "cancelled" || rawStatus === "canceled" ? "CANCELED" : "ERROR",
    });
    return events;
  }
  if (kind === "plan") {
    const rawEntries = Array.isArray(update.entries) ? update.entries : [];
    const entries = rawEntries
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null)
      .map((item) => {
        const text =
          (typeof item.content === "string" && item.content.trim()) ||
          (typeof item.title === "string" && item.title.trim()) ||
          (typeof item.text === "string" && item.text.trim()) ||
          "";
        const s = typeof item.status === "string" ? item.status.toLowerCase() : "";
        const state: "pending" | "in_progress" | "done" =
          s === "completed" || s === "done"
            ? "done"
            : s === "in_progress" || s === "active" || s === "running"
              ? "in_progress"
              : "pending";
        return { text, state };
      })
      .filter((e) => e.text !== "");
    const text = typeof update.text === "string" && update.text.trim() !== "" ? update.text.trim() : undefined;
    if (entries.length > 0 || text !== undefined) {
      return [{ kind: "plan", ...(entries.length > 0 ? { entries } : {}), ...(text !== undefined ? { text } : {}) }];
    }
    return [];
  }
  if (kind === "available_commands_update") {
    const commands = extractAvailableCommands(update);
    return commands ? [{ kind: "available_commands", commands }] : [];
  }
  if (kind === "current_mode_update" && typeof update.currentModeId === "string" && update.currentModeId.trim() !== "") {
    return [{ kind: "mode", modeId: update.currentModeId.trim() }];
  }
  if (kind === "session_info_update" && typeof update.title === "string" && update.title.trim() !== "") {
    return [{ kind: "title", title: update.title.trim() }];
  }
  return [];
}

export function acpPromptResultToEvent(
  sessionId: string,
  result: Record<string, unknown>,
  accumulatedText: string,
  stateLastUsage: RawUsage,
): Extract<AgyEvent, { kind: "result" }> {
  const stopReason = typeof result.stopReason === "string" ? result.stopReason : "end_turn";
  const isCancelledStop = stopReason === "cancelled" || stopReason === "canceled";
  const rawErr = result.error;
  const errObj = asRecord(rawErr);
  const extractedErr =
    typeof rawErr === "string" && rawErr !== ""
      ? rawErr
      : typeof errObj?.message === "string" && errObj.message !== ""
        ? errObj.message
        : isCancelledStop
          ? "ACP prompt cancelled"
          : undefined;
  const ok = stopReason !== "error" && stopReason !== "refusal" && !isCancelledStop && extractedErr === undefined;
  const resUsage = acpUsageToRawUsage(result.usage);
  const usage: RawUsage = { ...stateLastUsage, ...resUsage };
  return {
    kind: "result",
    conversationId: sessionId,
    ok,
    response: accumulatedText,
    ...(!ok && extractedErr ? { error: extractedErr } : {}),
    ...(Object.keys(usage).length > 0 ? { usage } : {}),
    raw: result,
  };
}

export function collectAdvertisedModels(result: Record<string, unknown>): AcpAdvertisedModel[] {
  const models = asRecord(result.models);
  const avail = models?.availableModels;
  if (!Array.isArray(avail)) return [];
  const out: AcpAdvertisedModel[] = [];
  const seen = new Map<string, number>();
  for (const entry of avail) {
    let rawSlug: unknown;
    let rawLabel: unknown;
    if (typeof entry === "string") {
      rawSlug = entry;
    } else {
      const o = asRecord(entry);
      if (!o) continue;
      rawSlug = o.modelId ?? o.id;
      rawLabel = o.name ?? o.displayName ?? o.display_name ?? o.label ?? o.title;
    }
    const slug = typeof rawSlug === "string" ? rawSlug.trim() : "";
    if (!slug) continue;
    const label = typeof rawLabel === "string" && rawLabel.trim() !== "" ? rawLabel.trim() : slug;
    const idx = seen.get(slug);
    if (idx === undefined) {
      seen.set(slug, out.length);
      out.push({ slug, label });
    } else if (out[idx]!.label === slug && label !== slug) {
      out[idx] = { slug, label };
    }
  }
  return out;
}

export function extractCurrentModelId(result: Record<string, unknown>): string | undefined {
  const models = asRecord(result.models);
  const id = models?.currentModelId;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
}

export type AcpFormValue = string | boolean | number | string[];
export type AcpFormResult =
  | { action: "accept"; content: Record<string, AcpFormValue> }
  | { action: "decline" | "cancel" };

export type AcpPermissionOutcome = { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export function describePermissionRequest(params: Record<string, unknown>): {
  toolName: string;
  callId?: string;
  rawInput?: unknown;
  reason?: string;
} {
  const tc = asRecord(params.toolCall);
  const rawTitle = typeof tc?.title === "string" && tc.title.trim() !== "" ? tc.title.trim() : "";
  const rawName = typeof tc?.name === "string" && tc.name.trim() !== "" ? tc.name.trim() : "";
  const rawKind = typeof tc?.kind === "string" && tc.kind.trim() !== "" ? tc.kind.trim() : "";
  const toolName = rawName || rawTitle || rawKind || "agy_permission";
  const callId = [tc?.toolCallId, tc?.callId, tc?.id]
    .find((v): v is string => typeof v === "string" && v.trim() !== "")
    ?.trim();
  const inputSummary = tc?.rawInput !== undefined ? JSON.stringify(tc.rawInput).slice(0, 320) : "";
  const reasonParts = [
    rawTitle && rawTitle !== toolName ? rawTitle : "",
    inputSummary && inputSummary !== "{}" ? inputSummary : "",
  ].filter(Boolean);
  return {
    toolName,
    ...(callId ? { callId } : {}),
    ...(tc?.rawInput !== undefined ? { rawInput: tc.rawInput } : {}),
    ...(reasonParts.length > 0 ? { reason: reasonParts.join(" — ") } : {}),
  };
}

export function resolvePermissionOutcome(
  params: Record<string, unknown>,
  decision: "allow" | "allow-always" | "deny" | "cancel",
): AcpPermissionOutcome {
  if (decision === "cancel") return { outcome: "cancelled" };
  const options = Array.isArray(params.options) ? params.options : [];
  const parsed = options
    .map((x) => asRecord(x))
    .filter((x): x is Record<string, unknown> => x !== null && typeof x.optionId === "string");
  if (parsed.length === 0) return { outcome: "cancelled" };
  const findKind = (...kinds: string[]) => {
    for (const k of kinds) {
      const hit = parsed.find((o) => o.kind === k);
      if (hit) return hit;
    }
    return undefined;
  };
  if (decision === "deny") {
    const deny = findKind("reject_once", "reject_always", "deny");
    return deny ? { outcome: "selected", optionId: String(deny.optionId) } : { outcome: "cancelled" };
  }
  const allow =
    decision === "allow-always"
      ? findKind("allow_always", "allow_once", "allow")
      : findKind("allow_once", "allow_always", "allow");
  return allow ? { outcome: "selected", optionId: String(allow.optionId) } : { outcome: "cancelled" };
}

export function pickPermissionOption(
  params: Record<string, unknown>,
  mode: PermissionMode,
): AcpPermissionOutcome {
  if (mode === "plan") return resolvePermissionOutcome(params, "deny");
  if (mode === "skip" || mode === "auto") return resolvePermissionOutcome(params, "allow-always");
  return resolvePermissionOutcome(params, "allow");
}
