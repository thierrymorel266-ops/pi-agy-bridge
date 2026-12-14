import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { asRecord, looksLikeEffortRefusal, type AgyEvent, type PermissionMode, type RawUsage } from "../common/types.ts";
import { isCmdShim, killTree, preemptAgyAutoUpdate, windowsQuote } from "./bin.ts";
import { nodeScriptEnv } from "./env.ts";

export interface CliRunOptions {
  bin: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  prompt: string;
  model?: string;
  effort?: string;
  mode: PermissionMode;
  sandbox?: boolean;
  agent?: string;
  agySettings?: string;
  conversationId?: string;
  addDirs?: readonly string[];
  extraArgs?: readonly string[];
  disableSlashCommands?: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
  onEvent: (event: AgyEvent) => void;
}

export interface CliStreamParserState {
  stepTextLengths: Map<string, number>;
  stepThoughtLengths: Map<string, number>;
  openTools: Map<string, { name: string; args?: unknown; started: boolean }>;
  accumulatedText: string;
  conversationId?: string;
}

export function createCliParserState(): CliStreamParserState {
  return {
    stepTextLengths: new Map(),
    stepThoughtLengths: new Map(),
    openTools: new Map(),
    accumulatedText: "",
  };
}

function pickStr(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function parseRawUsage(raw: unknown): RawUsage {
  const o = asRecord(raw);
  if (!o) return {};
  const out: RawUsage = {};
  const inp = num(o.input_tokens) ?? num(o.inputTokens) ?? num(o.prompt_tokens) ?? num(o.promptTokens);
  const outp = num(o.output_tokens) ?? num(o.outputTokens) ?? num(o.completion_tokens) ?? num(o.completionTokens);
  const cr = num(o.cache_read_tokens) ?? num(o.cachedReadTokens) ?? num(o.cacheReadTokens);
  const cw = num(o.cache_write_tokens) ?? num(o.cachedWriteTokens) ?? num(o.cacheWriteTokens);
  const th = num(o.thinking_tokens) ?? num(o.thoughtTokens) ?? num(o.thinkingTokens);
  const tot = num(o.total_tokens) ?? num(o.totalTokens);
  if (inp !== undefined) out.input_tokens = inp;
  if (outp !== undefined) out.output_tokens = outp;
  if (cr !== undefined) out.cache_read_tokens = cr;
  if (cw !== undefined) out.cache_write_tokens = cw;
  if (th !== undefined) out.thinking_tokens = th;
  if (tot !== undefined) out.total_tokens = tot;
  return out;
}

function extractStepText(step: Record<string, unknown>): { text: string; isFragment: boolean } {
  const frag = pickStr(step, ["delta", "text_delta", "textDelta", "chunk"]);
  if (frag !== undefined) return { text: frag, isFragment: true };
  const full = pickStr(step, ["text", "content", "response", "message", "output"]);
  if (full !== undefined) return { text: full, isFragment: false };
  return { text: "", isFragment: false };
}

export function parseCliNdjsonLine(line: string, state: CliStreamParserState, seqFallback: number): AgyEvent[] {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];

  const evType = (pickStr(obj, ["event", "type"]) ?? "").toLowerCase();
  if (evType === "init" || evType === "initialized") {
    const inner = asRecord(obj.init) ?? {};
    const convId =
      pickStr(obj, ["conversation_id", "conversationId", "session_id", "sessionId"]) ??
      pickStr(inner, ["conversation_id", "conversationId"]);
    const model = pickStr(obj, ["model", "model_name", "modelName"]) ?? pickStr(inner, ["model", "model_name", "modelName"]);
    if (convId) state.conversationId = convId;
    return [{ kind: "init", ...(convId ? { conversationId: convId } : {}), ...(model ? { model } : {}), raw: obj }];
  }

  if (evType === "step_update" || evType === "step" || evType === "stepupdate") {
    const inner = asRecord(obj.step_update) ?? asRecord(obj.stepUpdate) ?? asRecord(obj.step);
    const step = inner && Object.keys(inner).length > 0 ? inner : obj;
    const rawKey = step.step_index ?? step.stepIndex ?? step.idx ?? step.index ?? step.id ?? step.step_id ?? step.stepId ?? seqFallback;
    const stepKey = String(rawKey);
    const stepType = (pickStr(step, ["step_type", "stepType", "type"]) ?? "").toLowerCase();
    const model = pickStr(step, ["model", "model_name", "modelName"]);

    if (stepType === "user_input") {
      return [];
    }

    if (stepType === "thinking" || stepType === "thought" || stepType === "reasoning") {
      const { text, isFragment } = extractStepText(step);
      if (!text) return [];
      if (isFragment) return [{ kind: "thought_delta", delta: text, ...(model ? { model } : {}) }];
      const prevLen = state.stepThoughtLengths.get(stepKey) ?? 0;
      const delta = text.length > prevLen ? text.slice(prevLen) : "";
      if (text.length > prevLen) state.stepThoughtLengths.set(stepKey, text.length);
      return delta ? [{ kind: "thought_delta", delta, ...(model ? { model } : {}) }] : [];
    }

    if (stepType === "tool" || stepType === "tool_call" || stepType === "tool_use" || step.tool_name || step.toolName) {
      const callId = pickStr(step, ["call_id", "callId", "toolCallId", "id"]) ?? `cli-tc-${stepKey}`;
      const prev = state.openTools.get(callId);
      const toolInfo = asRecord(step.tool_info) ?? asRecord(step.toolInfo);
      const name =
        pickStr(step, ["tool_name", "toolName", "name", "tool"]) ??
        (toolInfo ? pickStr(toolInfo, ["name", "tool_name", "toolName"]) : undefined) ??
        prev?.name ??
        "tool";
      const args =
        step.args ??
        step.arguments ??
        step.input ??
        step.rawInput ??
        toolInfo?.parameters ??
        toolInfo?.args ??
        toolInfo?.input ??
        prev?.args ??
        {};
      const rawState = (pickStr(step, ["state", "status"]) ?? "").toUpperCase();
      const isDone = rawState === "DONE" || rawState === "COMPLETED" || rawState === "SUCCESS";
      const isErr = rawState === "ERROR" || rawState === "FAILED" || rawState === "CANCELED" || rawState === "CANCELLED";
      const output =
        pickStr(step, ["output", "result", "text", "content"]) ??
        (toolInfo ? pickStr(toolInfo, ["output", "result", "text", "content"]) : undefined);
      const error = isErr
        ? pickStr(step, ["error", "errorMessage", "error_message"]) ??
          (toolInfo ? pickStr(toolInfo, ["error", "errorMessage", "error_message"]) : undefined) ??
          (output || "tool execution failed")
        : undefined;

      if (!isDone && !isErr) {
        const first = !prev?.started;
        state.openTools.set(callId, { name, args, started: true });
        if (first) {
          return [{ kind: "tool_start", callId, name, args, ...(model ? { model } : {}) }];
        }
        return [{ kind: "tool_update", callId, name, args, ...(output ? { output } : {}), status: rawState || "RUNNING", ...(model ? { model } : {}) }];
      }

      const events: AgyEvent[] = [];
      if (!prev?.started) {
        events.push({ kind: "tool_start", callId, name, args, ...(model ? { model } : {}) });
      }
      state.openTools.set(callId, { name, args, started: true });
      events.push({
        kind: "tool_end",
        callId,
        name,
        args,
        ...(output !== undefined ? { output } : {}),
        ...(error !== undefined ? { error } : {}),
        status: isDone ? "DONE" : rawState === "CANCELED" || rawState === "CANCELLED" ? "CANCELED" : "ERROR",
        ...(model ? { model } : {}),
      });
      return events;
    }

    if (stepType === "title" || stepType === "session_title") {
      const title = pickStr(step, ["title", "text"]);
      return title ? [{ kind: "title", title }] : [];
    }

    // Default: text step
    const { text, isFragment } = extractStepText(step);
    if (!text) return [];
    let delta = "";
    if (isFragment) {
      delta = text;
    } else {
      const prevLen = state.stepTextLengths.get(stepKey) ?? 0;
      if (text.length > prevLen) {
        delta = text.slice(prevLen);
        state.stepTextLengths.set(stepKey, text.length);
      }
    }
    if (!delta) return [];
    state.accumulatedText += delta;
    return [{ kind: "text_delta", delta, ...(model ? { model } : {}) }];
  }

  if (evType === "result" || evType === "done" || evType === "final" || (obj.usage && (obj.status !== undefined || obj.response !== undefined))) {
    const inner = asRecord(obj.result) ?? obj;
    const convId = pickStr(inner, ["conversation_id", "conversationId"]) ?? state.conversationId;
    const status = pickStr(inner, ["status"]);
    const response = pickStr(inner, ["response", "text", "content"]) ?? state.accumulatedText;
    const rawDenied = Array.isArray(inner.denied_actions)
      ? inner.denied_actions
      : Array.isArray(inner.deniedActions)
        ? inner.deniedActions
        : [];
    const deniedLabels = rawDenied
      .map((item) => {
        if (typeof item === "string") return item.trim();
        const rec = asRecord(item);
        return (
          (typeof rec?.action === "string" && rec.action.trim()) ||
          (typeof rec?.display_name === "string" && rec.display_name.trim()) ||
          (typeof rec?.displayName === "string" && rec.displayName.trim()) ||
          ""
        );
      })
      .filter(Boolean);
    let error = pickStr(inner, ["error", "error_message", "errorMessage"]) ?? pickStr(asRecord(inner.error) ?? {}, ["message"]);
    if (!error && status && /^(?:error|failed|failure|cancelled|canceled|aborted|timeout|timed_out)$/i.test(status)) {
      error = `Antigravity CLI returned ${status}`;
    }
    let ok = !error;
    if (deniedLabels.length > 0 && response.trim() === "" && !error) {
      ok = false;
      error = `Antigravity headless mode denied tool permission (${deniedLabels.join(", ")}). Switch permissionMode to "auto" or "skip" (or configure addDirs) in /agy-console.`;
    }
    const usage = parseRawUsage(inner.usage);
    return [
      {
        kind: "result",
        ...(convId ? { conversationId: convId } : {}),
        ok,
        response,
        ...(error ? { error } : {}),
        ...(Object.keys(usage).length > 0 ? { usage } : {}),
        raw: obj,
      },
    ];
  }

  return [];
}

export function buildCliArgs(opts: CliRunOptions): string[] {
  const timeoutMinutes = Math.max(1, Math.ceil(opts.timeoutMs / 60_000));
  const args = ["--output-format", "stream-json", "--print-timeout", `${timeoutMinutes}m`];
  if (opts.mode === "skip") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--mode", opts.mode === "auto" ? "auto" : opts.mode === "accept-edits" ? "accept-edits" : "plan");
  }
  if (opts.sandbox) args.push("--sandbox");
  if (opts.agent && opts.agent.trim() !== "") args.push("--agent", opts.agent.trim());
  if (opts.model && opts.model.trim() !== "") args.push("--model", opts.model.trim());
  if (opts.effort && opts.effort.trim() !== "") args.push("--effort", opts.effort.trim());
  if (opts.agySettings && opts.agySettings.trim() !== "") args.push("--settings", opts.agySettings.trim());
  if (opts.conversationId && opts.conversationId.trim() !== "") args.push("--conversation", opts.conversationId.trim());
  if (opts.disableSlashCommands) args.push("--disable-slash-commands");
  for (const dir of opts.addDirs ?? []) {
    if (dir.trim() !== "") args.push("--add-dir", dir.trim());
  }
  for (const extra of opts.extraArgs ?? []) {
    if (extra.trim() !== "") args.push(extra.trim());
  }
  args.push("-p", opts.prompt);
  return args;
}

export async function runAgyCli(opts: CliRunOptions): Promise<{
  ok: boolean;
  conversationId?: string;
  response: string;
  error?: string;
  effortRefused?: boolean;
  usage?: RawUsage;
}> {
  if (opts.signal?.aborted) return { ok: false, response: "", error: "Request aborted" };
  preemptAgyAutoUpdate();
  const args = buildCliArgs(opts);
  const env = opts.env ?? process.env;
  const isWin = process.platform === "win32";
  const detached = !isWin;

  const child =
    isWin && isCmdShim(opts.bin)
      ? spawn(
          process.env.ComSpec ?? "cmd.exe",
          ["/d", "/s", "/c", [opts.bin, ...args].map(windowsQuote).join(" ")],
          { cwd: opts.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: true, windowsHide: true },
        )
      : /\.(?:m?js|cjs)$/i.test(opts.bin)
        ? spawn(process.execPath, [opts.bin, ...args], {
            cwd: opts.cwd,
            env: nodeScriptEnv(env),
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            detached,
          })
        : spawn(opts.bin, args, {
            cwd: opts.cwd,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            detached,
          });

  const parserState = createCliParserState();
  let seq = 0;
  let stderr = "";
  let finalResult: Extract<AgyEvent, { kind: "result" }> | null = null;
  let timedOut = false;
  let aborted = false;

  const timer =
    opts.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, opts.timeoutMs)
      : null;
  timer?.unref?.();

  const onAbort = () => {
    aborted = true;
    killTree(child);
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    seq += 1;
    const events = parseCliNdjsonLine(trimmed, parserState, seq);
    if (events.length === 0 && !trimmed.startsWith("{")) {
      const prefix = parserState.accumulatedText ? "\n" : "";
      parserState.accumulatedText += prefix + trimmed;
      opts.onEvent({ kind: "text_delta", delta: prefix + trimmed });
      return;
    }
    for (const ev of events) {
      if (ev.kind === "result") {
        finalResult = ev;
        // Some CLI versions send all or the tail of the final answer only in result.
        if (ev.ok && ev.response.startsWith(parserState.accumulatedText)) {
          const delta = ev.response.slice(parserState.accumulatedText.length);
          if (delta) opts.onEvent({ kind: "text_delta", delta });
          parserState.accumulatedText = ev.response;
        }
      }
      opts.onEvent(ev);
    }
  });

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
    if (stderr.length > 64 * 1024) stderr = stderr.slice(-64 * 1024);
  });

  const exitCode = await new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
    child.on("error", () => resolve(1));
  });

  if (timer) clearTimeout(timer);
  opts.signal?.removeEventListener("abort", onAbort);
  rl.close();

  if (aborted) {
    return {
      ok: false,
      conversationId: parserState.conversationId,
      response: parserState.accumulatedText,
      error: "Request aborted",
    };
  }
  if (timedOut) {
    return {
      ok: false,
      conversationId: parserState.conversationId,
      response: parserState.accumulatedText,
      error: `agy CLI timed out after ${opts.timeoutMs}ms`,
    };
  }

  const res = finalResult as Extract<AgyEvent, { kind: "result" }> | null;
  if (res) {
    const stderrTrim = stderr.trim();
    const noOutputDenied = res.ok && res.response.trim() === "" && /jetski:\s*no output produced/i.test(stderrTrim);
    const ok = !noOutputDenied && res.ok && (exitCode === 0 || res.response.trim() !== "");
    const errText =
      res.error ??
      (noOutputDenied ? stderrTrim : undefined) ??
      (!ok && stderrTrim ? stderrTrim : undefined);
    return {
      ok,
      conversationId: res.conversationId ?? parserState.conversationId,
      response: res.response || parserState.accumulatedText,
      ...(errText ? { error: errText, effortRefused: looksLikeEffortRefusal(errText) } : {}),
      ...(res.usage ? { usage: res.usage } : {}),
    };
  }

  const errMsg = stderr.trim();
  if (exitCode !== 0 || !parserState.accumulatedText.trim()) {
    const msg = errMsg || (exitCode === 0 ? "agy CLI exited without a result or any output" : `agy CLI exited with code ${exitCode}`);
    return {
      ok: false,
      conversationId: parserState.conversationId,
      response: parserState.accumulatedText,
      error: msg,
      effortRefused: looksLikeEffortRefusal(msg),
    };
  }

  return {
    ok: true,
    conversationId: parserState.conversationId,
    response: parserState.accumulatedText,
  };
}
