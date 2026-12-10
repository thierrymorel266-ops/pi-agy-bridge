import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigStore,
  DEFAULT_CONFIG,
  loadEffectiveConfig,
  normalizeConfigPatch,
} from "../src/common/config.ts";
import {
  DEFAULT_FALLBACK_MODELS,
  parseAgyModelsOutput,
  projectCatalogToPiModels,
  resolveEffortForModel,
  splitEffortSuffix,
  toPiThinkingLevelMap,
} from "../src/common/model-lineup.ts";
import {
  ORCHESTRATOR_ROLE_MODELS,
  buildOrchestratorSettingsObject,
  isOrchestratorModel,
  mergeOrchestratorIntoAgySettings,
} from "../src/common/orchestrator.ts";
import { cleanToolOutput } from "../src/common/tool-output.ts";

describe("model lineup and Shift+Tab thinking levels", () => {
  it("parses agy models output and folds effort suffixes cleanly", () => {
    const stdout = [
      "Fetching models...",
      "MODEL                          DISPLAY NAME",
      "------------------------------ ----------------------------------",
      "gemini-4-hydrogen-low          Gemini 4 Hydrogen (low)",
      "gemini-4-hydrogen-high         Gemini 4 Hydrogen (high)",
      "gemini-4-hydrogen-xhigh        Gemini 4 Hydrogen (xhigh)",
      "gemini-pro-orchestrator-neon   Orchestrator (Neon)",
      "gpt-oss-120b-medium            GPT-OSS 120B (medium)",
    ].join("\n");

    const catalog = parseAgyModelsOutput(stdout);
    assert.equal(catalog.length, 3);

    const hydro = catalog.find((m) => m.id === "gemini-4-hydrogen");
    assert.ok(hydro);
    assert.deepEqual(hydro.efforts, ["low", "high", "xhigh"]);
    assert.equal(hydro.name, "Gemini 4 Hydrogen");

    const orch = catalog.find((m) => m.id === "gemini-pro-orchestrator-neon");
    assert.ok(orch);
    assert.deepEqual(orch.efforts, []);

    const gptOss = catalog.find((m) => m.id === "gpt-oss-120b-medium");
    assert.ok(gptOss);
    assert.equal(splitEffortSuffix("gpt-oss-120b-medium").effort, undefined);
  });

  it("maps exact supported efforts to Pi thinkingLevelMap and disables reasoning on Orchestrator", () => {
    const map = toPiThinkingLevelMap(["low", "medium", "high"]);
    assert.equal(map.off, null);
    assert.equal(map.minimal, null);
    assert.equal(map.low, "low");
    assert.equal(map.medium, "medium");
    assert.equal(map.high, "high");
    assert.equal(map.xhigh, null);

    const piModels = projectCatalogToPiModels(DEFAULT_FALLBACK_MODELS, {
      showOrchestration: true,
      selectedModels: [],
      hiddenModels: [],
    });

    const regular = piModels.find((m) => m.id === "claude-sonnet-5-5");
    assert.ok(regular);
    assert.equal(regular.type, "chat");
    assert.equal(regular.reasoning, true);
    assert.equal(regular.thinkingLevelMap?.xhigh, null);
    assert.equal(regular.thinkingLevelMap?.high, "high");

    const orch = piModels.find((m) => m.id === "gemini-pro-orchestrator-neon");
    assert.ok(orch);
    assert.equal(orch.type, "chat");
    assert.equal(orch.reasoning, false);
    assert.equal(orch.thinkingLevelMap, undefined);
  });

  it("resolves nearest supported effort and returns empty for unsupported/Orchestrator models", () => {
    const carbon = { id: "gemini-4-carbon", efforts: ["low", "medium", "high"] };
    assert.equal(resolveEffortForModel(carbon, "xhigh", "medium"), "high");
    assert.equal(resolveEffortForModel(carbon, "off", "medium"), "");
    assert.equal(resolveEffortForModel(carbon, "high", "medium", new Set(["gemini-4-carbon"])), "");

    const orch = { id: "gemini-pro-orchestrator", efforts: [] };
    assert.equal(resolveEffortForModel(orch, "high", "medium"), "");
  });
});

describe("orchestrator role settings inheritance", () => {
  it("builds and merges planner/executor settings from Web Console config", () => {
    assert.ok(isOrchestratorModel("gemini-pro-orchestrator-neon"));
    assert.ok(!isOrchestratorModel("gemini-4-neon"));
    assert.deepEqual(ORCHESTRATOR_ROLE_MODELS.planner, [
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-argon",
      "claude-opus-5-5",
    ]);

    const obj = buildOrchestratorSettingsObject({
      orchestratorPlannerModel: "gemini-4-neon",
      orchestratorPlannerEffort: "xhigh",
      orchestratorExecutorModel: "claude-sonnet-5-5",
      orchestratorExecutorEffort: "xhigh",
    });
    assert.deepEqual(obj, {
      planner: "gemini-4-neon-xhigh",
      executor: "claude-sonnet-5-5", // xhigh is unsupported for sonnet-5-5 so base model is kept
    });

    const merged = mergeOrchestratorIntoAgySettings('{"customFlag":true}', obj);
    assert.ok(merged);
    const parsed = JSON.parse(merged) as Record<string, unknown>;
    assert.equal(parsed.customFlag, true);
    assert.deepEqual(parsed.orchestrator, obj);
  });
});

describe("tool output normalization & ConfigStore", () => {
  it("strips agy CLI envelopes and extracts command exit code", () => {
    const raw = [
      "Created At: 2026-12-10T10:00:00Z",
      "Completed At: 2026-12-10T10:00:02Z",
      "Command output:",
      "",
      "hello world",
      "Command exited with code 2",
    ].join("\n");

    const cleaned = cleanToolOutput("bash", raw);
    assert.equal(cleaned.body, "hello world");
    assert.equal(cleaned.exitCode, 2);

    const mcpWrapped = cleanToolOutput(
      "mcp_tool",
      JSON.stringify({ content: [{ type: "text", text: "line 1" }, { type: "text", text: "line 2" }] }),
    );
    assert.equal(mcpWrapped.body, "line 1\nline 2");
  });

  it("uses conservative public defaults, validates providerId/shortcut, and persists atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-cfg-"));
    try {
      const file = join(dir, "config.json");
      const store = new ConfigStore(file);
      assert.equal(store.get().providerId, "antigravity");
      assert.equal(store.get().permissionMode, "accept-edits");
      assert.equal(store.get().btwEnabled, false);
      assert.equal(store.get().slashCommandsEnabled, false);
      assert.equal(store.get().orchestrationShortcut, "");
      assert.equal(store.get().askTool, false);
      assert.equal(store.get().mcpBridge, false);
      assert.equal(store.get().mcpBridgeScope, DEFAULT_CONFIG.mcpBridgeScope);
      assert.equal(store.get().consoleIdleMinutes, 10);

      let notifiedKeys: string[] = [];
      store.subscribe((_cfg, keys) => {
        notifiedKeys = keys;
      });

      const res = store.update({
        providerId: "agy-bridge",
        orchestrationShortcut: "alt+o",
        transport: "cli",
        mcpBridgeScope: "all",
        consoleIdleMinutes: 9999,
        orchestratorPlannerModel: "claude-opus-5-5",
      });
      assert.equal(res.config.providerId, "agy-bridge");
      assert.equal(res.config.orchestrationShortcut, "alt+o");
      assert.equal(res.config.transport, "cli");
      assert.equal(res.config.mcpBridgeScope, "all");
      assert.equal(res.config.consoleIdleMinutes, 1440); // clamped max
      assert.ok(notifiedKeys.includes("transport"));

      const reloaded = loadEffectiveConfig(file);
      assert.equal(reloaded.orchestratorPlannerModel, "claude-opus-5-5");
      assert.equal(reloaded.providerId, "agy-bridge");

      const badPatch = normalizeConfigPatch({
        transport: "invalid",
        mcpBridgeScope: "bogus",
        providerId: "BAD SPACE!",
        orchestrationShortcut: "bad key!",
      });
      assert.deepEqual(badPatch, {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
