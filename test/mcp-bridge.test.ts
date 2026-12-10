import { describe, it } from "node:test";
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
    assert.equal(isOwnBridgeMcpCall("mcp__other_server__foo"), false);
  });
});

describe("ReverseMcpBridge HTTP loopback & active turn relay", () => {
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
