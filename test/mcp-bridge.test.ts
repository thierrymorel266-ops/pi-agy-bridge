import { describe, it } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_CONFIG } from "../src/common/config.ts";
import {
  INTERNAL_AGY_LINK_TOOLS,
  PI_BUILTIN_OVERLAP_TOOLS,
  ReverseMcpBridge,
  classifyDiscoveredTools,
  isOwnBridgeMcpCall,
  sanitizeSchemaForAgy,
} from "../src/features/mcp-bridge.ts";
import { ActiveTurnController, RunRegistry } from "../src/provider/run-registry.ts";

function fakeTool(name: string, opts: { exposure?: "direct" | "hidden"; source?: "builtin" | "extension"; schema?: unknown } = {}): ToolInfo {
  return {
    name,
    description: `${name} tool`,
    parameters: (opts.schema ?? Type.Object({ query: Type.String() })) as ToolInfo["parameters"],
    exposure: opts.exposure ?? "direct",
    sourceInfo: {
      path: `${opts.source ?? "extension"}:${name}`,
      source: opts.source ?? "extension",
      scope: "user",
      origin: "top-level",
    },
  };
}

describe("ReverseMcpBridge tool discovery & schema doctor", () => {
  it("excludes overlapping Pi built-ins and internal agy tools by default (host-only)", () => {
    const allTools: ToolInfo[] = [
      fakeTool("read", { source: "builtin" }),
      fakeTool("write", { source: "builtin" }),
      fakeTool("edit", { source: "builtin" }),
      fakeTool("bash", { source: "builtin" }),
      fakeTool("grep", { source: "builtin" }),
      fakeTool("find", { source: "builtin" }),
      fakeTool("ls", { source: "builtin" }),
      fakeTool("agy_tool"),
      fakeTool("agy_bridge_exec"),
      fakeTool("agy_ask"),
      fakeTool("custom_db_query"),
      fakeTool("custom_disabled_tool"),
    ];

    const hostOnly = classifyDiscoveredTools(allTools, new Set(["custom_db_query", "read"]), {
      ...DEFAULT_CONFIG,
      mcpBridgeScope: "host-only",
      mcpDisabledTools: ["custom_disabled_tool"],
      mcpToolAllowlist: [],
    });

    const statusByName = new Map(hostOnly.catalog.map((t) => [t.name, t.status]));
    for (const builtin of ["read", "write", "edit", "bash", "grep", "find", "ls"]) {
      assert.ok(PI_BUILTIN_OVERLAP_TOOLS.has(builtin));
      assert.equal(statusByName.get(builtin), "builtin_excluded");
    }
    for (const internal of INTERNAL_AGY_LINK_TOOLS) {
      assert.equal(statusByName.get(internal), "internal_excluded");
    }
    assert.equal(statusByName.get("custom_disabled_tool"), "disabled");
    assert.equal(statusByName.get("custom_db_query"), "exposed");
    assert.deepEqual(
      hostOnly.exposed.map((e) => e.name),
      ["custom_db_query"],
    );

    const allowFiltered = classifyDiscoveredTools(allTools, new Set(["read", "custom_db_query"]), {
      ...DEFAULT_CONFIG,
      mcpBridgeScope: "all",
      mcpDisabledTools: [],
      mcpToolAllowlist: ["read"],
    });
    assert.deepEqual(
      allowFiltered.exposed.map((e) => e.name),
      ["read"],
    );
  });

  it("exposes only tools Pi can actually run and keeps interactive tools as top-level calls", () => {
    const tools = [
      { ...fakeTool("ask_user"), exposure: "model-only" as const },
      fakeTool("subagent"),
      { ...fakeTool("lookup"), exposure: "deferred" as const },
    ];
    const inactive = classifyDiscoveredTools(tools, new Set(["agy_bridge_exec"]), DEFAULT_CONFIG);
    assert.deepEqual(inactive.exposed.map((t) => t.name), ["lookup"]);
    const active = classifyDiscoveredTools(tools, new Set(["ask_user", "subagent"]), DEFAULT_CONFIG);
    assert.deepEqual(active.exposed.map((t) => [t.name, t.isDirectActive]), [["ask_user", true], ["subagent", true]]);
  });

  it("repairs array schemas missing items and identifies own bridge calls", () => {
    const dirty = {
      type: "object",
      properties: {
        tags: { type: "array" },
        nested: {
          type: "object",
          properties: {
            ids: { type: "array" },
          },
        },
      },
    };
    const repaired = sanitizeSchemaForAgy(dirty, true) as {
      properties: {
        tags: { items?: unknown };
        nested: { properties: { ids: { items?: unknown } } };
      };
    };
    assert.deepEqual(repaired.properties.tags.items, { type: "string" });
    assert.deepEqual(repaired.properties.nested.properties.ids.items, { type: "string" });

    assert.equal(isOwnBridgeMcpCall("mcp__pi-agy-bridge-4321__custom_db_query"), true);
    assert.equal(isOwnBridgeMcpCall("mcp_pi-agy-bridge-4321_ask_user"), true);
    assert.equal(isOwnBridgeMcpCall("mcp__other_server__foo"), false);
    const own = "pi-agy-bridge-4321";
    assert.equal(isOwnBridgeMcpCall("call_mcp_tool", own, { ServerName: own, ToolName: "ask_user" }), true);
    assert.equal(isOwnBridgeMcpCall("call_mcp_tool", own, { ServerName: "other", ToolName: "ask_user" }), false);
    assert.equal(isOwnBridgeMcpCall(`mcp__${own}9__ask_user`, own), false);
    assert.equal(isOwnBridgeMcpCall(`mcp__other__${own}`, own), false);
  });
});

describe("ReverseMcpBridge HTTP loopback & active turn relay", () => {
  it("isolates CLI MCP settings for simultaneous parent and child sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-routes-"));
    const bridge = new ReverseMcpBridge({
      getAllTools: () => [fakeTool("subagent")], getActiveTools: () => ["subagent"],
      getConfig: () => ({ ...DEFAULT_CONFIG, mcpBridge: true }), runs: new RunRegistry(),
    });
    try {
      await bridge.start();
      const parent = bridge.ensureCliAddDir(dir, "parent")!;
      const child = bridge.ensureCliAddDir(dir, "子会话")!;
      assert.notEqual(parent, child);
      for (const [path, route] of [[parent, "parent"], [child, "子会话"]]) {
        const cfg = JSON.parse(readFileSync(join(path!, ".agents", "mcp_config.json"), "utf8"));
        assert.equal(cfg.mcpServers[bridge.serverName].env.PI_AGY_MCP_ROUTE, route);
      }
      await bridge.close();
      assert.ok(!existsSync(parent) && !existsSync(child));
    } finally {
      await bridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses each route's tool list and rejects a disconnected client's pending call", { timeout: 3000 }, async () => {
    const runs = new RunRegistry();
    const turn = new ActiveTurnController("child", "test", runs.createRecording("test", process.cwd(), false), new AbortController());
    turn.declaredTools = new Set(["subagent"]);
    runs.setActiveTurn("child", turn);
    const bridge = new ReverseMcpBridge({
      getAllTools: () => [fakeTool("subagent"), fakeTool("ask_user")],
      getActiveTools: () => ["subagent", "ask_user"], getConfig: () => ({ ...DEFAULT_CONFIG, mcpBridge: true }), runs,
    });
    await Promise.all([bridge.start(), bridge.start()]);
    const headers = { Authorization: `Bearer ${bridge.token}` };
    try {
      const response = await fetch(`${bridge.url}/tools?route=child`, { headers });
      const { tools } = await response.json() as { tools: Array<{ name: string }> };
      assert.deepEqual(tools.map((t) => t.name), ["subagent"]);
      const post = (name: string) => fetch(`${bridge.url}/call`, { method: "POST", headers, body: JSON.stringify({ route: "child", name }) });
      assert.equal((await post("ask_user")).status, 404);
      const call = post("subagent");
      const event = await turn.nextEvent();
      assert.equal(event.kind, "bridge_tool");
      const closing = bridge.close();
      const result = await (await call).json() as { isError: boolean };
      assert.equal(result.isError, true);
      await closing;
    } finally {
      runs.cancelAllActiveTurns("cleanup");
      await bridge.close();
    }
  });

  it("enforces Bearer auth, serves /tools, and relays /call through ActiveTurnController", async () => {
    const runs = new RunRegistry();
    const rec = runs.createRecording("run-bridge", process.cwd(), false);
    const turn = new ActiveTurnController("sess-bridge", "run-bridge", rec, new AbortController());
    runs.setActiveTurn("sess-bridge", turn);

    const bridge = new ReverseMcpBridge({
      getAllTools: () => [fakeTool("custom_lookup")],
      getActiveTools: () => ["custom_lookup"],
      getConfig: () => ({ ...DEFAULT_CONFIG, mcpBridge: true }),
      runs,
    });

    await bridge.start();
    try {
      const unauth = await fetch(`${bridge.url}/tools`);
      assert.equal(unauth.status, 401);

      const toolsRes = await fetch(`${bridge.url}/tools`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      assert.equal(toolsRes.status, 200);
      const toolsJson = (await toolsRes.json()) as { tools: Array<{ name: string }> };
      assert.deepEqual(
        toolsJson.tools.map((t) => t.name),
        ["custom_lookup"],
      );

      const callPromise = fetch(`${bridge.url}/call`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "custom_lookup",
          arguments: { query: "abc" },
          route: "sess-bridge",
        }),
      });

      const queued = await turn.nextEvent();
      assert.equal(queued.kind, "bridge_tool");
      if (queued.kind === "bridge_tool") {
        assert.equal(queued.bridgeCall.piToolName, "custom_lookup");
        assert.deepEqual(queued.bridgeCall.rawArgs, { query: "abc" });
        turn.resolveBridgeResult(queued.bridgeCall.callId, {
          ok: true,
          text: "lookup ok",
          isError: false,
        });
      }

      const callRes = await callPromise;
      assert.equal(callRes.status, 200);
      const callJson = (await callRes.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
        isError: boolean;
      };
      assert.equal(callJson.ok, true);
      assert.equal(callJson.isError, false);
      assert.equal(callJson.content[0]?.text, "lookup ok");
    } finally {
      await bridge.close();
    }
  });
});
