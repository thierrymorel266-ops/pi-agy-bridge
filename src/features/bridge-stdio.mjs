#!/usr/bin/env node
// Zero-dependency stdio MCP server shim for pi-agy-bridge reverse MCP bridge.
import { request as httpRequest } from "node:http";
import process from "node:process";
import { createInterface } from "node:readline";

const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const URL_BASE = process.env.PI_AGY_MCP_URL || "";
const TOKEN = process.env.PI_AGY_MCP_TOKEN || "";
const ROUTE = process.env.PI_AGY_MCP_ROUTE || "";
const calls = new Map();
const PROTOCOL = "2024-11-05";

function postJson(path, body, signal, timeoutMs = 600_000) {
  return new Promise((resolve, reject) => {
    if (!URL_BASE || !TOKEN) {
      reject(new Error("pi-agy-bridge MCP bridge missing PI_AGY_MCP_URL or PI_AGY_MCP_TOKEN"));
      return;
    }
    const payload = JSON.stringify(body);
    const u = new URL(URL_BASE);
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port || 80,
        method: "POST",
        path,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Authorization: `Bearer ${TOKEN}`,
        },
        ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
        ...(signal ? { signal } : {}),
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.once("error", reject);
        res.once("aborted", () => reject(new Error("bridge response aborted")));
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy();
            reject(new Error("bridge response exceeds 32 MiB"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          if (!raw.trim()) {
            resolve({ status: res.statusCode ?? 500, body: null, raw });
            return;
          }
          try {
            resolve({ status: res.statusCode ?? 500, body: JSON.parse(raw), raw });
          } catch {
            resolve({ status: res.statusCode ?? 500, body: null, raw });
          }
        });
      },
    );
    if (timeoutMs === 0) req.setTimeout(0);
    if (timeoutMs > 0) req.on("timeout", () => req.destroy(new Error("bridge request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

let toolsEpoch = -1;
let watching = false;
const watchAbort = new AbortController();
let lastToolsJson = "";

async function fetchTools(signal) {
  const res = await postJson(`/tools?route=${encodeURIComponent(ROUTE)}`, {}, signal, 15_000);
  if (res.status !== 200 || !res.body || !Array.isArray(res.body.tools)) {
    throw new Error(`bridge /tools failed: HTTP ${res.status}`);
  }
  return {
    tools: res.body.tools,
    epoch: typeof res.body.epoch === "number" ? res.body.epoch : 0,
  };
}

async function watchToolChanges() {
  while (!watchAbort.signal.aborted) {
    try {
      const res = await postJson(`/tools/wait?epoch=${toolsEpoch}`, {}, watchAbort.signal, 60_000);
      if (watchAbort.signal.aborted) break;
      if (res.status === 200 && res.body && typeof res.body.epoch === "number") {
        const nextEpoch = res.body.epoch;
        if (toolsEpoch === -1) {
          toolsEpoch = nextEpoch;
          continue;
        }
        if (nextEpoch !== toolsEpoch) {
          toolsEpoch = nextEpoch;
          const snap = await fetchTools(watchAbort.signal);
          const nextJson = JSON.stringify(snap.tools);
          if (nextJson !== lastToolsJson) {
            lastToolsJson = nextJson;
            send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
          }
        }
        continue;
      }
    } catch {
      // retry after brief pause
    }
    if (watchAbort.signal.aborted) break;
    await new Promise((r) => {
      const t = setTimeout(r, 2000);
      t.unref?.();
    });
  }
}

async function handle(id, method, params) {
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "pi-agy-bridge-mcp", version: "0.1.0" },
      },
    });
    if (!watching) {
      watching = true;
      void watchToolChanges();
    }
    return;
  }
  if (method === "notifications/cancelled") calls.get(params?.requestId)?.abort();
  if (method.startsWith("notifications/")) return;
  if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (method === "tools/list") {
    const snap = await fetchTools();
    toolsEpoch = snap.epoch;
    lastToolsJson = JSON.stringify(snap.tools);
    send({ jsonrpc: "2.0", id, result: { tools: snap.tools } });
    return;
  }
  if (method === "tools/call") {
    const name = params && typeof params.name === "string" ? params.name : "";
    const args = params && params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    const controller = new AbortController();
    calls.set(id, controller);
    try {
      const res = await postJson("/call", { name, arguments: args, route: ROUTE }, controller.signal, 0);
      if (res.status !== 200 || !res.body || res.body.ok !== true) {
        const errText =
          (res.body && typeof res.body.error === "string" && res.body.error) ||
          res.raw ||
          `HTTP ${res.status}`;
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: `ERROR: ${errText}` }], isError: true },
        });
        return;
      }
      const content = Array.isArray(res.body.content)
        ? res.body.content
        : [{ type: "text", text: typeof res.body.text === "string" ? res.body.text : "" }];
      send({
        jsonrpc: "2.0",
        id,
        result: { content, ...(res.body.isError ? { isError: true } : {}) },
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `ERROR: ${err instanceof Error ? err.message : String(err)}` }],
          isError: true,
        },
      });
    } finally {
      calls.delete(id);
    }
    return;
  }
  if (id !== null && id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return;
  void handle(msg.id ?? null, msg.method, msg.params).catch((err) => {
    if (msg.id !== undefined && msg.id !== null) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      });
    }
  });
});
rl.on("close", () => {
  watchAbort.abort();
  for (const controller of calls.values()) controller.abort();
});
