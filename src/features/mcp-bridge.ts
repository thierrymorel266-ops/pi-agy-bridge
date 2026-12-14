import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import type { PiAgyConfig } from "../common/config.ts";
import { BRIDGE_EXEC_TOOL_NAME, MIRROR_TOOL_NAME } from "../provider/mirror-tool.ts";
import { unwrapAgyMcpName } from "../provider/mirror-present.ts";
import { piToolArguments } from "./host-tools.ts";
import type { RunRegistry } from "../provider/run-registry.ts";
import type { AcpStdioMcpServer } from "../runtime/acp-client.ts";

export const PI_BUILTIN_OVERLAP_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "powershell",
  "grep",
  "find",
  "ls",
]);

export const INTERNAL_AGY_LINK_TOOLS = new Set([
  MIRROR_TOOL_NAME,
  BRIDGE_EXEC_TOOL_NAME,
  "agy_ask",
]);

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface DiscoveredMcpToolStatus {
  name: string;
  description: string;
  exposure: string;
  source: string;
  status: "exposed" | "disabled" | "builtin_excluded" | "internal_excluded" | "not_allowlisted" | "inactive";
}

export interface ExposedMcpTool {
  name: string;
  piName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  isDirectActive: boolean;
}

export function mcpServerKey(port: number): string {
  return `pi-agy-bridge-${port}`;
}

export function isOwnBridgeMcpCall(rawToolName: string, bridgeServerName?: string, args?: unknown): boolean {
  const { server } = unwrapAgyMcpName(rawToolName, args);
  if (server) return bridgeServerName ? server === bridgeServerName : /^pi-agy-bridge-\d+$/i.test(server);
  // ACP can use a human-readable title rather than a namespaced tool name.
  return !!bridgeServerName && rawToolName.split(/[^a-zA-Z0-9-]+/).includes(bridgeServerName);
}

/**
 * Recursively sanitize JSON Schema so Google Antigravity never rejects
 * arrays missing `items` (`400 INVALID_ARGUMENT: missing field: items`).
 */
export function sanitizeSchemaForAgy(schema: unknown, enabled = true): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const clone = structuredClone(schema) as Record<string, unknown>;
  if (!enabled) return clone;

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.type === "array" && (obj.items === undefined || obj.items === null)) {
      obj.items = { type: "string" };
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") walk(val);
    }
  };
  walk(clone);
  if (clone.type === undefined) clone.type = "object";
  return clone;
}

export function classifyDiscoveredTools(
  allTools: readonly ToolInfo[],
  activeToolNames: ReadonlySet<string>,
  cfg: Pick<PiAgyConfig, "mcpBridgeScope" | "mcpDisabledTools" | "mcpToolAllowlist" | "mcpSchemaDoctor">,
): {
  catalog: DiscoveredMcpToolStatus[];
  exposed: ExposedMcpTool[];
} {
  const disabledSet = new Set(cfg.mcpDisabledTools.map((s) => s.trim()).filter(Boolean));
  const allowSet = new Set(cfg.mcpToolAllowlist.map((s) => s.trim()).filter(Boolean));
  const catalog: DiscoveredMcpToolStatus[] = [];
  const exposed: ExposedMcpTool[] = [];

  for (const t of allTools) {
    const source = t.sourceInfo?.source || "extension";
    const exposure = String(t.exposure ?? "direct");
    if (INTERNAL_AGY_LINK_TOOLS.has(t.name) || exposure === "hidden") {
      catalog.push({
        name: t.name,
        description: t.description ?? "",
        exposure,
        source,
        status: "internal_excluded",
      });
      continue;
    }
    if (cfg.mcpBridgeScope === "host-only" && PI_BUILTIN_OVERLAP_TOOLS.has(t.name)) {
      catalog.push({
        name: t.name,
        description: t.description ?? "",
        exposure,
        source,
        status: "builtin_excluded",
      });
      continue;
    }
    if (allowSet.size > 0 && !allowSet.has(t.name)) {
      catalog.push({
        name: t.name,
        description: t.description ?? "",
        exposure,
        source,
        status: "not_allowlisted",
      });
      continue;
    }
    if (disabledSet.has(t.name)) {
      catalog.push({
        name: t.name,
        description: t.description ?? "",
        exposure,
        source,
        status: "disabled",
      });
      continue;
    }

    // A model-only tool such as ask_user cannot be nested inside ctx.executeTool().
    const isDirectActive = activeToolNames.has(t.name);
    const callable = (exposure === "codemode" || exposure === "deferred") && activeToolNames.has(BRIDGE_EXEC_TOOL_NAME);
    const status = isDirectActive || callable ? "exposed" : "inactive";
    catalog.push({ name: t.name, description: t.description ?? "", exposure, source, status });
    if (status === "inactive") continue;
    exposed.push({
      name: t.name,
      piName: t.name,
      description: t.description ?? t.name,
      inputSchema: sanitizeSchemaForAgy(t.parameters, cfg.mcpSchemaDoctor),
      isDirectActive,
    });
  }

  return { catalog, exposed };
}

function bearerMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    // A completed long poll or tool call must not keep a shutting-down bridge alive.
    Connection: "close",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

export class ReverseMcpBridge {
  private readonly deps: {
    getAllTools: () => ToolInfo[];
    getActiveTools: () => string[];
    getConfig: () => PiAgyConfig;
    runs: RunRegistry;
    bridgeScript?: string;
  };
  readonly token = randomBytes(32).toString("hex");
  readonly bridgeScript: string;
  private server: Server | null = null;
  private portValue = 0;
  private epoch = 0;
  private waiters = new Set<() => void>();
  private readonly cliDirs = new Set<string>();
  private readonly pending = new Set<() => void>();
  private starting?: Promise<void>;

  constructor(
    deps: {
      getAllTools: () => ToolInfo[];
      getActiveTools: () => string[];
      getConfig: () => PiAgyConfig;
      runs: RunRegistry;
      bridgeScript?: string;
    },
  ) {
    this.deps = deps;
    this.bridgeScript =
      deps.bridgeScript ?? fileURLToPath(new URL("./bridge-stdio.mjs", import.meta.url));
  }

  get port(): number {
    return this.portValue;
  }

  get url(): string {
    return `http://127.0.0.1:${this.portValue}`;
  }

  get serverName(): string {
    return mcpServerKey(this.portValue);
  }

  isRunning(): boolean {
    return this.server !== null && this.portValue > 0;
  }

  noteToolsChanged(): void {
    this.epoch += 1;
    const list = [...this.waiters];
    this.waiters.clear();
    for (const wake of list) wake();
  }

  inspectTools(): DiscoveredMcpToolStatus[] {
    const cfg = this.deps.getConfig();
    return classifyDiscoveredTools(
      this.deps.getAllTools(),
      new Set(this.deps.getActiveTools()),
      cfg,
    ).catalog;
  }

  getExposedTools(route?: string): ExposedMcpTool[] {
    const cfg = this.deps.getConfig();
    if (!cfg.enabled || !cfg.mcpBridge) return [];
    const declared = route ? this.deps.runs.getActiveTurn(route)?.declaredTools : undefined;
    const active = this.deps.getActiveTools().filter((name) => !declared || declared.has(name) || INTERNAL_AGY_LINK_TOOLS.has(name));
    return classifyDiscoveredTools(this.deps.getAllTools(), new Set(active), cfg).exposed;
  }

  acpMcpServer(route: string): AcpStdioMcpServer | null {
    if (!this.isRunning() || this.getExposedTools(route).length === 0) return null;
    return {
      name: this.serverName,
      command: process.execPath,
      args: [this.bridgeScript],
      env: [
        { name: "PI_AGY_MCP_URL", value: this.url },
        { name: "PI_AGY_MCP_TOKEN", value: this.token },
        { name: "PI_AGY_MCP_ROUTE", value: route },
      ],
    };
  }

  /** Each CLI invocation needs its own route even when a second session starts concurrently. */
  ensureCliAddDir(stateBaseDir: string, route: string): string | null {
    if (!this.isRunning() || this.getExposedTools(route).length === 0) return null;
    mkdirSync(stateBaseDir, { recursive: true });
    const rootDir = mkdtempSync(join(stateBaseDir, `mcp-cli-${process.pid}-`));
    this.cliDirs.add(rootDir);
    const agentsDir = join(rootDir, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    const cfgFile = join(agentsDir, "mcp_config.json");
    writeFileSync(
      cfgFile,
      JSON.stringify(
        {
          mcpServers: {
            [this.serverName]: {
              type: "stdio",
              command: process.execPath,
              args: [this.bridgeScript],
              env: {
                PI_AGY_MCP_URL: this.url,
                PI_AGY_MCP_TOKEN: this.token,
                PI_AGY_MCP_ROUTE: route,
              },
            },
          },
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );
    return rootDir;
  }

  releaseCliAddDir(dir: string): void {
    if (!this.cliDirs.has(dir)) return;
    try {
      rmSync(dir, { recursive: true, force: true });
      this.cliDirs.delete(dir);
    } catch {
      // Retry when the bridge closes, e.g. if a CLI child still has the file open.
    }
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.starting ??= this.listen().finally(() => { this.starting = undefined; });
    await this.starting;
  }

  private async listen(): Promise<void> {
    const srv = createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        if (!res.headersSent && !res.destroyed) sendJson(res, 500, { ok: false, error: String(err) });
        else res.destroy();
      });
    });
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        srv.off("error", reject);
        const addr = srv.address();
        this.portValue = typeof addr === "object" && addr ? addr.port : 0;
        this.server = srv;
        resolve();
      });
    });
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization ?? "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!provided || !bearerMatches(provided, this.token)) {
      sendJson(res, 401, { ok: false, error: "unauthorized" });
      return;
    }

    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/tools") {
      const route = u.searchParams.get("route") ?? undefined;
      const exposed = this.getExposedTools(route).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      sendJson(res, 200, { ok: true, tools: exposed, epoch: this.epoch });
      return;
    }

    if (u.pathname === "/tools/wait") {
      const clientEpoch = Number(u.searchParams.get("epoch") ?? "-1");
      if (clientEpoch !== this.epoch) {
        sendJson(res, 200, { ok: true, epoch: this.epoch });
        return;
      }
      const timeoutMs = Math.min(60_000, Math.max(1000, Number(u.searchParams.get("timeoutMs") ?? "30000")));
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        timer.unref?.();
        this.waiters.add(done);
        res.once("close", done);
      });
      if (!res.writableEnded) {
        sendJson(res, 200, { ok: true, epoch: this.epoch });
      }
      return;
    }

    if (u.pathname === "/call") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "bad body" });
        return;
      }
      const requestedName = typeof body.name === "string" ? body.name.trim() : "";
      const args =
        body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
          ? (body.arguments as Record<string, unknown>)
          : {};
      const route =
        (typeof body.route === "string" && body.route.trim()) ||
        (typeof req.headers["x-pi-route"] === "string" && req.headers["x-pi-route"].trim()) ||
        "";

      const exposed = this.getExposedTools(route).find((t) => t.name === requestedName);
      if (!exposed) {
        sendJson(res, 404, { ok: false, error: `Tool not exposed: ${requestedName}` });
        return;
      }

      const turn = route ? this.deps.runs.getActiveTurn(route) : undefined;
      if (!turn || turn.finished) {
        sendJson(res, 409, {
          ok: false,
          error: `No active Pi turn available to execute bridged tool "${requestedName}"`,
        });
        return;
      }

      const callId = `agybridge_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
      const cancel = () => turn.rejectBridgeCall(callId, "MCP client disconnected");
      res.once("close", cancel);
      this.pending.add(cancel);
      try {
        const result = await new Promise<{ ok: boolean; text: string; isError: boolean }>((resolve, reject) => {
          turn.registerBridgeCall(callId, {
            callId,
            piToolName: exposed.piName,
            rawArgs: piToolArguments(exposed, args),
            isDirectActive: exposed.isDirectActive,
            resolve,
            reject,
          });
        });
        sendJson(res, 200, {
          ok: true,
          content: [{ type: "text", text: result.text }],
          isError: result.isError,
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        });
      } finally {
        this.pending.delete(cancel);
        res.off("close", cancel);
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: "not found" });
  }

  async close(): Promise<void> {
    for (const wake of [...this.waiters]) wake();
    this.waiters.clear();
    if (this.starting) await this.starting.catch(() => undefined);
    for (const cancel of this.pending) cancel();
    for (const dir of this.cliDirs) this.releaseCliAddDir(dir);
    const srv = this.server;
    this.server = null;
    this.portValue = 0;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }
}
