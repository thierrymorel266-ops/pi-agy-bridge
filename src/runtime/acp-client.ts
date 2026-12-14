import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "../common/config.ts";
import {
  asRecord,
  looksLikeAuthFailure,
  raceAbort,
  sleepWithAbort,
  type PermissionMode,
} from "../common/types.ts";
import { isCmdShim, killTree, preemptAgyAutoUpdate, windowsQuote } from "./bin.ts";
import { nodeScriptEnv } from "./env.ts";
import {
  collectAdvertisedModels,
  describePermissionRequest,
  extractCurrentModelId,
  pickPermissionOption,
  type AcpFormResult,
  type JsonRpcResponse,
} from "./acp-protocol.ts";

const STDERR_MAX_CHARS = 256 * 1024;
const STDOUT_LINE_MAX_CHARS = 32 * 1024 * 1024;

export interface AcpStdioMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export interface AcpProcessOptions {
  bin: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  permissionMode: PermissionMode;
  sandbox?: boolean;
  agent?: string;
  addDirs?: readonly string[];
  formElicitation?: boolean;
  logDir?: string;
  log?: (msg: string) => void;
}

export interface AcpSessionConfigState {
  mode: string;
  model: string;
  effort: string;
}

export class AcpRpcError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "AcpRpcError";
    if (code !== undefined) this.code = code;
  }
}

interface PendingRpc {
  resolve: (res: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
  cleanup?: () => void;
  method: string;
  sessionId?: string;
}

export interface AcpTurnOptions {
  sessionId: string;
  text: string;
  images?: readonly { data: string; mimeType: string }[];
  timeoutMs: number;
  longToolIdleMs?: number;
  signal?: AbortSignal;
  onUpdate: (update: Record<string, unknown>) => void;
  onElicitation?: (params: Record<string, unknown>, signal: AbortSignal) => Promise<AcpFormResult | undefined>;
}

export class AcpProcess extends EventEmitter {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly sessionListeners = new Map<string, Set<(u: Record<string, unknown>) => void>>();
  private readonly forms = new Map<string, (params: Record<string, unknown>) => Promise<AcpFormResult | undefined>>();
  private readonly openSessions = new Map<string, string>();
  private readonly sessionConfigs = new Map<string, AcpSessionConfigState>();
  private readonly sessionModels = new Map<string, Set<string>>();
  private readonly sessionCurrentModels = new Map<string, string>();
  private buffer = "";
  private droppingOversizedLine = false;
  private stderrBuffer = "";
  private alive = false;
  private exited = true;
  private supportsInlineImages = false;
  private supportsSessionFork = false;
  private activePrompts = 0;
  private initPromise: Promise<Record<string, unknown>> | null = null;
  lastUsedAt = Date.now();
  readonly opts: AcpProcessOptions;

  constructor(opts: AcpProcessOptions) {
    super();
    this.opts = opts;
  }

  isAlive(): boolean {
    return this.alive && this.child !== null && !this.exited;
  }

  hasActivePrompt(): boolean {
    return this.activePrompts > 0;
  }

  stderrTail(maxChars = 4000): string {
    return this.stderrBuffer.slice(-maxChars).trim();
  }

  private buildSpawnArgs(logFile: string): string[] {
    const args = ["acp", "--disable-telemetry"];
    if (this.opts.permissionMode === "skip") args.push("--dangerously-skip-permissions");
    if (this.opts.sandbox) args.push("--sandbox");
    if (this.opts.agent && this.opts.agent.trim() !== "") args.push("--agent", this.opts.agent.trim());
    for (const rawDir of this.opts.addDirs ?? []) {
      const dir = rawDir.trim();
      if (!dir) continue;
      try {
        mkdirSync(dir, { recursive: true });
        args.push("--add-dir", dir);
      } catch {
        // ignore unwritable add-dir
      }
    }
    try {
      mkdirSync(dirname(logFile), { recursive: true });
      args.push("--log-file", logFile);
    } catch {
      // ignore
    }
    return args;
  }

  private spawnChild(): ChildProcess {
    preemptAgyAutoUpdate();
    const logDir = this.opts.logDir || join(stateDir(), "logs");
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const logFile = join(logDir, `acp-${stamp}-${Math.random().toString(36).slice(2, 7)}.log`);
    const args = this.buildSpawnArgs(logFile);
    const env = this.opts.env ?? process.env;
    const isWin = process.platform === "win32";
    const detached = !isWin;
    if (isWin && isCmdShim(this.opts.bin)) {
      return spawn(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/s", "/c", [this.opts.bin, ...args].map(windowsQuote).join(" ")],
        {
          cwd: this.opts.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsVerbatimArguments: true,
          windowsHide: true,
        },
      );
    }
    if (/\.(?:m?js|cjs)$/i.test(this.opts.bin)) {
      return spawn(process.execPath, [this.opts.bin, ...args], {
        cwd: this.opts.cwd,
        env: nodeScriptEnv(env),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached,
      });
    }
    return spawn(this.opts.bin, args, {
      cwd: this.opts.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached,
    });
  }

  async ensureInitialized(signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.initPromise && this.isAlive()) {
      return raceAbort(this.initPromise, signal, "ACP initialize aborted");
    }
    if (this.isAlive()) return {};

    this.stderrBuffer = "";
    this.buffer = "";
    this.exited = false;
    this.alive = true;

    const child = this.spawnChild();
    this.child = child;
    this.wireChildStreams(child);

    const init = (async () => {
      const res = await this.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            ...(this.opts.formElicitation ? { elicitation: { form: {} } } : {}),
          },
          clientInfo: { name: "pi-agy-bridge", version: "0.1.0" },
        },
        30_000,
      );
      const agentCaps = asRecord(res.agentCapabilities);
      const promptCaps = asRecord(agentCaps?.promptCapabilities);
      const sessionCaps = asRecord(agentCaps?.sessionCapabilities);
      this.supportsInlineImages = promptCaps?.image === true;
      this.supportsSessionFork = sessionCaps?.fork !== undefined && sessionCaps?.fork !== false;
      return res;
    })();
    this.initPromise = init;
    init.catch(() => {
      if (this.initPromise === init) this.initPromise = null;
    });
    return raceAbort(init, signal, "ACP initialize aborted");
  }

  private wireChildStreams(child: ChildProcess): void {
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (chunk: string) => {
      if (this.droppingOversizedLine) {
        const nl = chunk.indexOf("\n");
        if (nl === -1) return;
        this.droppingOversizedLine = false;
        this.buffer = chunk.slice(nl + 1);
      } else {
        this.buffer += chunk;
      }
      if (this.buffer.length > STDOUT_LINE_MAX_CHARS) {
        this.buffer = "";
        this.droppingOversizedLine = true;
        return;
      }
      while (true) {
        const nl = this.buffer.indexOf("\n");
        if (nl === -1) break;
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        this.handleStdoutLine(line);
      }
    });

    child.stderr?.on("data", (chunk: string) => {
      this.stderrBuffer += chunk;
      if (this.stderrBuffer.length > STDERR_MAX_CHARS) {
        this.stderrBuffer = this.stderrBuffer.slice(-STDERR_MAX_CHARS);
      }
    });

    child.on("close", (code, sig) => {
      this.alive = false;
      this.exited = true;
      this.initPromise = null;
      const errMsg = `agy acp exited (code=${code ?? "null"}, signal=${sig ?? "null"})${this.stderrTail() ? `: ${this.stderrTail(800)}` : ""}`;
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.cleanup?.();
        p.reject(new Error(errMsg));
      }
      this.pending.clear();
      this.openSessions.clear();
      this.emit("exit", code, sig);
    });

    child.on("error", (err) => {
      this.alive = false;
      this.exited = true;
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.cleanup?.();
        p.reject(err);
      }
      this.pending.clear();
    });
  }

  private handleStdoutLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    // Response to our request
    if (typeof msg.id === "number" && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      p.cleanup?.();
      const resp = msg as unknown as JsonRpcResponse;
      if (resp.error) {
        p.reject(new AcpRpcError(resp.error.message || "ACP error", resp.error.code));
      } else {
        p.resolve(resp.result ?? {});
      }
      return;
    }

    // Incoming JSON-RPC request from agy (e.g. session/request_permission)
    if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
      void this.handleIncomingRequest(msg.id as number | string, msg.method, asRecord(msg.params) ?? {});
      return;
    }

    // Notification
    if (msg.method === "session/update") {
      const params = asRecord(msg.params);
      const sid = typeof params?.sessionId === "string" ? params.sessionId : "";
      const update = asRecord(params?.update);
      if (!sid || !update) return;
      const listeners = this.sessionListeners.get(sid);
      if (listeners) {
        for (const fn of [...listeners]) {
          try {
            fn(update);
          } catch {
            // isolate listener errors
          }
        }
      }
    }
  }

  private writeJsonRpc(payload: Record<string, unknown>): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new Error("ACP stdin is closed");
    }
    stdin.write(JSON.stringify(payload) + "\n");
  }

  private async handleIncomingRequest(
    id: number | string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const sid = typeof params.sessionId === "string" ? params.sessionId : "";
    let response: Record<string, unknown>;
    if (method === "session/request_permission") {
      // A permission option just authorizes execution. In particular, the actual
      // ask_user tool still has to run in Pi, and owns the dialog and its answer.
      const desc = describePermissionRequest(params);
      this.opts.log?.(`[acp] resolving permission for ${desc.toolName} (${this.opts.permissionMode})`);
      response = { result: { outcome: pickPermissionOption(params, this.opts.permissionMode) } };
    } else if (method === "elicitation/create" && this.opts.formElicitation) {
      const handler = this.forms.get(sid);
      if ((params.mode ?? "form") !== "form") {
        response = { error: { code: -32602, message: "Only form elicitation is supported" } };
      } else if (!handler) {
        response = { result: { action: "cancel" } };
      } else {
        const result = await handler(params).catch(() => ({ action: "cancel" }));
        // Malformed/unsupported schemas are protocol errors, never a user refusal.
        response = result ? { result } : { error: { code: -32602, message: "Unsupported ACP form schema" } };
      }
    } else {
      response = { error: { code: -32601, message: `Unsupported client RPC method: ${method}` } };
    }
    try {
      this.writeJsonRpc({ jsonrpc: "2.0", id, ...response });
    } catch {
      // The process may already have exited while a dialog was open.
    }
  }

  subscribeSession(sessionId: string, listener: (u: Record<string, unknown>) => void): () => void {
    let set = this.sessionListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.sessionListeners.delete(sessionId);
    };
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!this.isAlive()) {
      return Promise.reject(new Error(`ACP process not alive for ${method}`));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error(`ACP request ${method} aborted`));
    }
    const id = this.nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const entry: PendingRpc = {
        resolve,
        reject,
        method,
        ...(typeof params.sessionId === "string" ? { sessionId: params.sessionId } : {}),
      };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          entry.cleanup?.();
          reject(new Error(`ACP ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        entry.timer.unref?.();
      }
      if (signal) {
        const onAbort = () => {
          this.pending.delete(id);
          if (entry.timer) clearTimeout(entry.timer);
          reject(new Error(`ACP ${method} aborted`));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, entry);
      try {
        this.writeJsonRpc({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        entry.cleanup?.();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  cancelSession(sessionId: string): void {
    if (!this.isAlive()) return;
    try {
      this.writeJsonRpc({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    } catch {
      // ignore
    }
  }

  private rememberModels(sid: string, result: Record<string, unknown>): void {
    const advertised = collectAdvertisedModels(result);
    if (advertised.length > 0) {
      this.sessionModels.set(sid, new Set(advertised.map((m) => m.slug)));
    }
    const current = extractCurrentModelId(result);
    if (current) this.sessionCurrentModels.set(sid, current);
  }

  async openSession(opts: {
    requestedSessionId?: string;
    cwd: string;
    addDirs?: readonly string[];
    mcpServers?: readonly AcpStdioMcpServer[];
    signal?: AbortSignal;
  }): Promise<{ sessionId: string; status: "cached" | "resumed" | "loaded" | "created"; resumeFailed: boolean }> {
    await this.ensureInitialized(opts.signal);
    const reqId = opts.requestedSessionId?.trim();
    const servers = JSON.stringify(opts.mcpServers ?? []);
    if (reqId && this.openSessions.has(reqId)) {
      if (this.openSessions.get(reqId) === servers) {
        this.lastUsedAt = Date.now();
        return { sessionId: reqId, status: "cached", resumeFailed: false };
      }
      // ACP attaches MCP servers at session creation/resume, not per prompt.
      await this.closeSession(reqId);
    }

    const baseParams: Record<string, unknown> = {
      cwd: opts.cwd,
      mcpServers: opts.mcpServers ?? [],
      ...(opts.addDirs && opts.addDirs.length > 0 ? { additionalDirectories: [...opts.addDirs] } : {}),
    };

    let resumeFailed = false;
    if (reqId) {
      const restored = await this.tryRestoreSession(reqId, baseParams, opts.signal);
      if (restored) {
        this.openSessions.set(restored.sessionId, servers);
        this.lastUsedAt = Date.now();
        return { ...restored, resumeFailed: false };
      }
      resumeFailed = true;
    }

    const created = await this.request("session/new", baseParams, 30_000, opts.signal);
    const sid = typeof created.sessionId === "string" && created.sessionId.trim() !== "" ? created.sessionId.trim() : "";
    if (!sid) throw new Error("ACP session/new returned empty sessionId");
    this.rememberModels(sid, created);
    this.openSessions.set(sid, servers);
    this.lastUsedAt = Date.now();
    return { sessionId: sid, status: "created", resumeFailed };
  }

  private async tryRestoreSession(
    sessionId: string,
    baseParams: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ sessionId: string; status: "resumed" | "loaded" } | null> {
    const params = { ...baseParams, sessionId };
    try {
      const r = await this.request("session/resume", params, 30_000, signal);
      const sid = typeof r.sessionId === "string" && r.sessionId.trim() !== "" ? r.sessionId.trim() : sessionId;
      this.rememberModels(sid, r);
      return { sessionId: sid, status: "resumed" };
    } catch (err) {
      if (signal?.aborted || looksLikeAuthFailure(String(err))) throw err;
      if (err instanceof AcpRpcError && err.code === -32002) return null;
    }

    let replayed = 0;
    const unsub = this.subscribeSession(sessionId, (u) => {
      const k = typeof u.sessionUpdate === "string" ? u.sessionUpdate : "";
      if (
        k === "agent_message_chunk" ||
        k === "agent_thought_chunk" ||
        k === "user_message_chunk" ||
        k === "tool_call" ||
        k === "tool_call_update" ||
        k === "usage_update"
      ) {
        replayed += 1;
      }
    });
    try {
      const r = await this.request("session/load", params, 30_000, signal);
      const sid = typeof r.sessionId === "string" && r.sessionId.trim() !== "" ? r.sessionId.trim() : sessionId;
      this.rememberModels(sid, r);
      let waited = 0;
      while (replayed === 0 && waited < 1200) {
        await sleepWithAbort(100, signal);
        waited += 100;
      }
      if (replayed === 0) {
        void this.closeSession(sid);
        return null;
      }
      return { sessionId: sid, status: "loaded" };
    } catch (err) {
      if (signal?.aborted || looksLikeAuthFailure(String(err))) throw err;
      return null;
    } finally {
      unsub();
    }
  }

  async applySessionConfig(
    sessionId: string,
    opts: { mode: PermissionMode; model: string; effort: string },
    signal?: AbortSignal,
  ): Promise<void> {
    const prev = this.sessionConfigs.get(sessionId);
    const { mode, model, effort } = opts;

    let appliedMode = prev?.mode ?? "";
    if (prev?.mode !== mode) {
      if (mode !== "skip") {
        const ok = await this.request("session/set_mode", { sessionId, modeId: mode }, 15_000, signal)
          .then(() => true)
          .catch(() => false);
        if (!ok && mode === "plan") {
          throw new Error("ACP plan mode could not be enabled (session/set_mode failed); refusing write permissions");
        }
        if (ok) appliedMode = mode;
      } else if (prev?.mode && prev.mode !== "skip") {
        const ok = await this.request("session/set_mode", { sessionId, modeId: "default" }, 15_000, signal)
          .then(() => true)
          .catch(() => false);
        if (ok) appliedMode = "skip";
      } else {
        appliedMode = "skip";
      }
    }

    const modelChanged = model !== "" && prev?.model !== model;
    let appliedAtomically = false;
    let appliedModel = prev?.model ?? "";

    if (modelChanged || (effort !== "" && prev?.effort !== effort)) {
      const atomicId = effort !== "" && !model.endsWith(`-${effort}`) ? `${model}-${effort}` : model;
      const advertised = this.sessionModels.get(sessionId);
      const hasAdvertised = advertised !== undefined && advertised.size > 0;
      if (!hasAdvertised || advertised.has(atomicId)) {
        appliedAtomically = await this.request("session/set_model", { sessionId, modelId: atomicId }, 15_000, signal)
          .then(() => true)
          .catch(() => false);
        if (appliedAtomically) {
          appliedModel = model;
        }
      }
      if (!appliedAtomically && model !== "" && atomicId !== model && (!hasAdvertised || advertised.has(model))) {
        const ok = await this.request("session/set_model", { sessionId, modelId: model }, 15_000, signal)
          .then(() => true)
          .catch(() => false);
        if (ok) appliedModel = model;
      }
      if (!appliedAtomically && modelChanged && appliedModel !== model) {
        const ok = await this.request("session/set_config_option", { sessionId, configId: "model", value: model }, 15_000, signal)
          .then(() => true)
          .catch(() => false);
        if (ok) appliedModel = model;
      }
    }

    if (modelChanged && appliedModel !== model) {
      const current = this.sessionCurrentModels.get(sessionId);
      const atomicId = effort !== "" && !model.endsWith(`-${effort}`) ? `${model}-${effort}` : model;
      if (current === atomicId || (effort === "" && current === model)) {
        appliedModel = model;
        if (current === atomicId && effort !== "") appliedAtomically = true;
      } else {
        const advertisedCount = this.sessionModels.get(sessionId)?.size ?? 0;
        throw new Error(
          `ACP failed to select model "${model}"${effort ? ` (effort=${effort})` : ""} (advertisedModels=${advertisedCount})`,
        );
      }
    }

    const effortToSend = effort !== "" ? effort : modelChanged ? "" : prev?.effort ?? "";
    let appliedEffort = appliedAtomically ? effortToSend : modelChanged ? "" : prev?.effort ?? "";
    if (!appliedAtomically && effortToSend !== "" && (modelChanged || prev?.effort !== effortToSend)) {
      const ok = await this.request(
        "session/set_config_option",
        { sessionId, configId: "thought_level", value: effortToSend },
        15_000,
        signal,
      )
        .then(() => true)
        .catch(() => false);
      if (ok) appliedEffort = effortToSend;
    }

    this.sessionConfigs.set(sessionId, { mode: appliedMode, model: appliedModel, effort: appliedEffort });
  }

  async forkSession(opts: {
    sessionId: string;
    cwd: string;
    addDirs?: readonly string[];
    mcpServers?: readonly AcpStdioMcpServer[];
    signal?: AbortSignal;
  }): Promise<string | null> {
    if (!this.supportsSessionFork) return null;
    try {
      const r = await this.request(
        "session/fork",
        {
          sessionId: opts.sessionId,
          cwd: opts.cwd,
          mcpServers: opts.mcpServers ?? [],
          ...(opts.addDirs && opts.addDirs.length > 0 ? { additionalDirectories: [...opts.addDirs] } : {}),
        },
        30_000,
        opts.signal,
      );
      const forked = typeof r.sessionId === "string" && r.sessionId.trim() !== "" ? r.sessionId.trim() : "";
      if (!forked) return null;
      this.rememberModels(forked, r);
      this.openSessions.set(forked, JSON.stringify(opts.mcpServers ?? []));
      return forked;
    } catch {
      return null;
    }
  }

  async prompt(opts: AcpTurnOptions): Promise<Record<string, unknown>> {
    const images = this.supportsInlineImages ? opts.images : undefined;
    this.activePrompts++;
    try {
      return await this.runTurn({ ...opts, images });
    } finally {
      this.activePrompts--;
      this.lastUsedAt = Date.now();
    }
  }

  private runTurn(opts: AcpTurnOptions): Promise<Record<string, unknown>> {
    const activeTools = new Set<string>();
    const promptLifetime = new AbortController();
    let waitingForInput = false;
    let idleTimer: NodeJS.Timeout | null = null;
    let settled = false;
    let rejectPrompt: ((err: Error) => void) | null = null;

    const clearTimers = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const failWith = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      this.cancelSession(opts.sessionId);
      rejectPrompt?.(err);
    };

    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      const ms = waitingForInput || activeTools.size > 0 ? (opts.longToolIdleMs ?? opts.timeoutMs) : opts.timeoutMs;
      if (ms <= 0) return;
      idleTimer = setTimeout(() => {
        failWith(new Error(`ACP session/prompt idle timed out after ${ms}ms`));
      }, ms);
      idleTimer.unref?.();
    };

    if (opts.onElicitation) {
      const show = opts.onElicitation;
      this.forms.set(opts.sessionId, async (params) => {
        if (settled || waitingForInput) return { action: "cancel" };
        waitingForInput = true;
        armIdle();
        try {
          const result = await show(params, promptLifetime.signal);
          return settled ? { action: "cancel" } : result;
        } finally {
          waitingForInput = false;
          if (!settled) armIdle();
        }
      });
    }

    const unsub = this.subscribeSession(opts.sessionId, (update) => {
      const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
      if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
        activeTools.clear();
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        const tcId = typeof update.toolCallId === "string" ? update.toolCallId : "";
        const status = typeof update.status === "string" ? update.status.toLowerCase() : "";
        if (tcId) {
          if (["completed", "failed", "error", "cancelled", "canceled"].includes(status)) {
            activeTools.delete(tcId);
          } else {
            activeTools.add(tcId);
          }
        }
      }
      armIdle();
      opts.onUpdate(update);
    });

    const onAbort = () => failWith(new Error("ACP session/prompt aborted"));
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const promptBlocks: Array<Record<string, unknown>> =
      opts.images && opts.images.length > 0
        ? [
            ...opts.images.map((img) => ({ type: "image", data: img.data, mimeType: img.mimeType })),
            { type: "text", text: opts.text },
          ]
        : [{ type: "text", text: opts.text }];

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      rejectPrompt = reject;
      if (opts.signal?.aborted) return onAbort();
      armIdle();
      this.request("session/prompt", { sessionId: opts.sessionId, prompt: promptBlocks }, 0, promptLifetime.signal).then(
        (res) => {
          if (settled) return;
          settled = true;
          clearTimers();
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimers();
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    }).finally(() => {
      clearTimers();
      this.forms.delete(opts.sessionId);
      promptLifetime.abort();
      opts.signal?.removeEventListener("abort", onAbort);
      unsub();
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.openSessions.delete(sessionId);
    this.sessionConfigs.delete(sessionId);
    this.sessionModels.delete(sessionId);
    this.sessionCurrentModels.delete(sessionId);
    this.sessionListeners.delete(sessionId);
    this.forms.delete(sessionId);
    if (!this.isAlive()) return;
    await this.request("session/close", { sessionId }, 8_000).catch(() => undefined);
  }

  async closeGracefully(timeoutMs = 2000): Promise<void> {
    if (!this.isAlive()) {
      this.close();
      return;
    }
    try {
      this.child?.stdin?.end();
    } catch {
      // ignore
    }
    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
      this.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!exited) this.close();
  }

  close(): void {
    this.alive = false;
    const c = this.child;
    this.child = null;
    this.initPromise = null;
    if (!c) return;
    try {
      c.stdin?.end();
    } catch {
      // ignore
    }
    killTree(c);
  }
}
