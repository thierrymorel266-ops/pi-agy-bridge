import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ConfigStore } from "../src/common/config.ts";
import { DEFAULT_FALLBACK_MODELS } from "../src/common/model-lineup.ts";
import { ConsoleServer } from "../src/console/server.ts";
import { ReverseMcpBridge } from "../src/features/mcp-bridge.ts";
import { OrchestrationHub } from "../src/features/orchestration/ledger.ts";
import { RunRegistry } from "../src/provider/run-registry.ts";
import { AcpPool } from "../src/runtime/acp-pool.ts";

describe("Browser ConsoleServer HTTP & SSE endpoints", () => {
  it("enforces token/Origin security, serves SPA/status/config/mcp/orchestration, pushes SSE, and shuts down", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-console-"));
    const configStore = new ConfigStore(join(dir, "config.json"));
    const acpPool = new AcpPool();
    const orchestration = new OrchestrationHub();
    const runs = new RunRegistry();
    const fakeCustomTool: ToolInfo = {
      name: "demo_mcp_tool",
      description: "Demo tool",
      parameters: Type.Object({ q: Type.String() }) as unknown as ToolInfo["parameters"],
      exposure: "direct",
      sourceInfo: { path: "ext:demo", source: "extension", scope: "user", origin: "top-level" },
    };
    const mcpBridge = new ReverseMcpBridge({
      getAllTools: () => [fakeCustomTool],
      getActiveTools: () => ["demo_mcp_tool"],
      getConfig: () => configStore.get(),
      runs,
    });

    let configChangedCount = 0;
    const server = new ConsoleServer({
      configStore,
      acpPool,
      orchestration,
      mcpBridge,
      getCatalog: () => DEFAULT_FALLBACK_MODELS,
      setCatalog: () => {},
      getCurrentModel: () => "antigravity/gemini-pro-orchestrator-neon",
      getCurrentSessionKey: () => "sess-console",
      getCurrentCwd: () => dir,
      onConfigChanged: () => {
        configChangedCount += 1;
      },
    });

    try {
      const started = await server.ensureStarted();
      const parsedUrl = new URL(started.url);
      const token = parsedUrl.searchParams.get("token");
      assert.ok(token);
      const base = `http://127.0.0.1:${started.port}`;

      // Auth & CORS Origin checks
      const unauth = await fetch(`${base}/api/status`);
      assert.equal(unauth.status, 401);

      const evilOrigin = await fetch(`${base}/api/status?token=${token}`, {
        headers: { Origin: "https://evil.example" },
      });
      assert.equal(evilOrigin.status, 403);

      // HTML SPA check
      const htmlRes = await fetch(`${base}/?token=${token}`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes(token));
      assert.ok(html.includes("pi-agy-bridge"));

      // GET /api/orchestration
      const ledger = orchestration.attach("sess-console", "conv-c1", true);
      ledger.beginTurn("gemini-pro-orchestrator-neon");
      const orchRes = await fetch(`${base}/api/orchestration`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(orchRes.status, 200);
      const orchJson = (await orchRes.json()) as { ok: boolean; orchestration: { live: boolean } | null };
      assert.equal(orchJson.ok, true);
      assert.equal(orchJson.orchestration?.live, true);

      // PATCH /api/config
      const patchRes = await fetch(`${base}/api/config`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orchestratorPlannerModel: "gemini-4-neon",
          orchestrationShortcut: "alt+o",
          providerId: "agy-custom",
          mcpDisabledTools: ["demo_mcp_tool"],
        }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(configStore.get().orchestratorPlannerModel, "gemini-4-neon");
      assert.equal(configStore.get().orchestrationShortcut, "alt+o");
      assert.equal(configStore.get().providerId, "agy-custom");
      assert.equal(configChangedCount, 1);

      // GET /api/mcp-tools reflects disabled status
      const mcpRes = await fetch(`${base}/api/mcp-tools`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(mcpRes.status, 200);
      const mcpJson = (await mcpRes.json()) as { tools: Array<{ name: string; status: string }> };
      assert.equal(mcpJson.tools[0]?.status, "disabled");

      // GET /api/events SSE stream
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${base}/api/events?token=${token}`, { signal: sseAbort.signal });
      assert.equal(sseRes.status, 200);
      const reader = sseRes.body!.getReader();
      const firstChunk = await reader.read();
      const firstText = new TextDecoder().decode(firstChunk.value);
      assert.ok(firstText.includes("event: orchestration"));

      orchestration.attach("other-session", "other", false).noteTitle("Unrelated session");
      ledger.noteTitle("Console SSE Check");
      const secondChunk = await reader.read();
      const secondText = new TextDecoder().decode(secondChunk.value);
      assert.ok(secondText.includes("Console SSE Check"));
      assert.ok(!secondText.includes("Unrelated session"));
      await reader.cancel();
      sseAbort.abort();

      // POST /api/shutdown
      const shutRes = await fetch(`${base}/api/shutdown`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(shutRes.status, 200);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(server.isRunning(), false);
    } finally {
      await server.stop();
      acpPool.dispose();
      await mcpBridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
