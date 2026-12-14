import type { IncomingMessage, ServerResponse } from "node:http";
import type { ConfigStore } from "../common/config.ts";
import type { CatalogModel } from "../common/model-lineup.ts";
import { ORCHESTRATOR_ROLE_MODELS } from "../common/orchestrator.ts";
import type { ReverseMcpBridge } from "../features/mcp-bridge.ts";
import type { OrchestrationHub } from "../features/orchestration/ledger.ts";
import type { AcpPool } from "../runtime/acp-pool.ts";
import { findAgyBinary, probeAgyVersion } from "../runtime/bin.ts";
import { inspectEcosystem, runAgyConversations, toggleAgyPlugin } from "../runtime/ecosystem.ts";
import { buildAgyEnv } from "../runtime/env.ts";
import { fetchAgyModels } from "../runtime/models.ts";
import { fetchAgyUsage, type QuotaReport } from "../runtime/usage.ts";
import { renderConsoleHtml } from "./ui-html.ts";

export interface ConsoleBackendDeps {
  token: string;
  configStore: ConfigStore;
  acpPool: AcpPool;
  orchestration: OrchestrationHub;
  mcpBridge?: ReverseMcpBridge;
  getCatalog: () => readonly CatalogModel[];
  setCatalog: (models: CatalogModel[]) => void;
  getCurrentModel: () => string;
  getCurrentSessionKey: () => string;
  getCurrentCwd: () => string;
  onConfigChanged?: () => void;
  onShutdownRequest: () => void;
  onTouch: () => void;
  onSseClientChange: (delta: number) => void;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const txt = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(txt),
    "Cache-Control": "no-store",
  });
  res.end(txt);
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 1024 * 1024) {
        req.destroy(new Error("Body too large"));
        return;
      }
      chunks.push(c);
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
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function createConsoleRequestHandler(deps: ConsoleBackendDeps) {
  let cachedQuota: QuotaReport | null = null;
  let cachedVersion: string | null = null;
  const sseStreams = new Set<ServerResponse>();

  const broadcastSse = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of [...sseStreams]) {
      try {
        s.write(msg);
      } catch {
        sseStreams.delete(s);
      }
    }
  };

  const unsubOrch = deps.orchestration.subscribe((snap) => {
    if (snap.session === deps.getCurrentSessionKey()) broadcastSse("orchestration", snap);
  });
  const unsubCfg = deps.configStore.subscribe((cfg) => {
    broadcastSse("config", cfg);
  });

  const closeAll = () => {
    unsubOrch();
    unsubCfg();
    for (const s of [...sseStreams]) {
      try {
        s.end();
      } catch {
        // ignore
      }
    }
    sseStreams.clear();
  };

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    deps.onTouch();
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && u.pathname === "/") {
      const html = renderConsoleHtml(deps.token);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (method === "GET" && u.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`event: orchestration\ndata: ${JSON.stringify(deps.orchestration.snapshot(deps.getCurrentSessionKey()))}\n\n`);
      sseStreams.add(res);
      deps.onSseClientChange(1);

      const keepalive = setInterval(() => {
        try {
          res.write(": keepalive\n\n");
        } catch {
          // handled on close
        }
      }, 15_000);
      keepalive.unref?.();

      req.on("close", () => {
        clearInterval(keepalive);
        if (sseStreams.delete(res)) {
          deps.onSseClientChange(-1);
        }
      });
      return;
    }

    const cfg = deps.configStore.get();
    const bin = findAgyBinary(cfg.agyBin);
    const env = buildAgyEnv(cfg);

    if (method === "GET" && u.pathname === "/api/status") {
      if (bin && !cachedVersion) {
        cachedVersion = await probeAgyVersion(bin, env);
      }
      if (bin && !cachedQuota) {
        cachedQuota = await fetchAgyUsage(bin, env).catch(() => null);
      }
      sendJson(res, 200, {
        ok: true,
        agyBin: bin,
        agyVersion: cachedVersion,
        quota: cachedQuota,
        config: cfg,
        catalog: deps.getCatalog(),
        orchestratorRoles: ORCHESTRATOR_ROLE_MODELS,
        acpProcesses: deps.acpPool.status(),
        currentModel: deps.getCurrentModel(),
        currentSessionKey: deps.getCurrentSessionKey(),
      });
      return;
    }

    if (method === "POST" && u.pathname === "/api/quota/refresh") {
      if (!bin) {
        sendJson(res, 404, { ok: false, error: "agy CLI not found" });
        return;
      }
      cachedQuota = await fetchAgyUsage(bin, env);
      broadcastSse("status", { quota: cachedQuota });
      sendJson(res, 200, { ok: true, quota: cachedQuota });
      return;
    }

    if (method === "POST" && u.pathname === "/api/models/refresh") {
      if (!bin) {
        sendJson(res, 404, { ok: false, error: "agy CLI not found" });
        return;
      }
      try {
        const models = await fetchAgyModels(bin, env);
        deps.setCatalog(models);
        deps.onConfigChanged?.();
        broadcastSse("status", { catalog: models });
        sendJson(res, 200, { ok: true, catalog: models });
      } catch (err) {
        sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (method === "PATCH" && u.pathname === "/api/config") {
      try {
        const body = await readJson(req);
        const updated = deps.configStore.update(body);
        deps.mcpBridge?.noteToolsChanged();
        deps.onConfigChanged?.();
        sendJson(res, 200, { ok: true, ...updated });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (method === "GET" && u.pathname === "/api/mcp-tools") {
      sendJson(res, 200, {
        ok: true,
        tools: deps.mcpBridge?.inspectTools() ?? [],
      });
      return;
    }

    if (method === "GET" && u.pathname === "/api/ecosystem") {
      const eco = await inspectEcosystem(bin, deps.getCurrentCwd(), env);
      sendJson(res, 200, { ok: true, ...eco });
      return;
    }

    if (method === "POST" && u.pathname === "/api/ecosystem/plugin") {
      if (!bin) {
        sendJson(res, 404, { ok: false, error: "agy CLI not found" });
        return;
      }
      const body = await readJson(req);
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const enable = body.enable === true;
      if (!id) {
        sendJson(res, 400, { ok: false, error: "plugin id required" });
        return;
      }
      const r = await toggleAgyPlugin(bin, id, enable, env);
      sendJson(res, r.ok ? 200 : 500, r);
      return;
    }

    if (method === "GET" && u.pathname === "/api/conversations") {
      if (!bin) {
        sendJson(res, 404, { ok: false, error: "agy CLI not found" });
        return;
      }
      const r = await runAgyConversations(bin, "list", env);
      sendJson(res, r.ok ? 200 : 500, r);
      return;
    }

    if (method === "POST" && u.pathname === "/api/conversations/action") {
      if (!bin) {
        sendJson(res, 404, { ok: false, error: "agy CLI not found" });
        return;
      }
      const body = await readJson(req);
      const action = body.action === "clean" || body.action === "compact" ? body.action : "list";
      const r = await runAgyConversations(bin, action, env);
      sendJson(res, r.ok ? 200 : 500, r);
      return;
    }

    if (method === "GET" && u.pathname === "/api/orchestration") {
      sendJson(res, 200, {
        ok: true,
        orchestration: deps.orchestration.snapshot(deps.getCurrentSessionKey()),
      });
      return;
    }

    if (method === "POST" && u.pathname === "/api/heartbeat") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "POST" && u.pathname === "/api/shutdown") {
      sendJson(res, 200, { ok: true });
      queueMicrotask(() => deps.onShutdownRequest());
      return;
    }

    sendJson(res, 404, { ok: false, error: "not found" });
  };

  return { handler, closeAll };
}
