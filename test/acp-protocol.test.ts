import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AcpProcess } from "../src/runtime/acp-client.ts";
import {
  acpPromptResultToEvent,
  acpUpdateToEvents,
  createAcpStreamState,
  pickPermissionOption,
} from "../src/runtime/acp-protocol.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCliParserState, parseCliNdjsonLine, runAgyCli } from "../src/runtime/cli-runner.ts";
import { parseAgyUsageOutput } from "../src/runtime/usage.ts";

describe("ACP protocol conversion", () => {
  it("streams text/thought/tool/plan events and avoids corrupting input_tokens on usage_update", () => {
    const state = createAcpStreamState();

    const evText = acpUpdateToEvents(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi " } },
      state,
    );
    assert.deepEqual(evText, [{ kind: "text_delta", delta: "Hi " }]);

    const evThought = acpUpdateToEvents(
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking..." } },
      state,
    );
    assert.deepEqual(evThought, [{ kind: "thought_delta", delta: "Thinking..." }]);

    // usage_update reports cumulative context (`used`/`size`), never per-turn input_tokens
    const evUsage = acpUpdateToEvents(
      { sessionUpdate: "usage_update", used: 42_000, size: 1_048_576, inputTokens: 99_999, outputTokens: 120 },
      state,
    );
    assert.deepEqual(evUsage, [{ kind: "usage_context", used: 42_000, size: 1_048_576 }]);
    assert.equal(state.lastContextUsed, 42_000);
    assert.equal(state.lastUsage.output_tokens, 120);

    const tcStart = acpUpdateToEvents(
      {
        sessionUpdate: "tool_call",
        toolCallId: "tc-1",
        name: "read_file",
        rawInput: { Path: "README.md" },
        status: "in_progress",
      },
      state,
    );
    assert.equal(tcStart.length, 1);
    assert.equal(tcStart[0]?.kind, "tool_start");

    const tcEnd = acpUpdateToEvents(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
        rawOutput: { output: "file body" },
      },
      state,
    );
    assert.equal(tcEnd.length, 1);
    assert.equal(tcEnd[0]?.kind, "tool_end");
    if (tcEnd[0]?.kind === "tool_end") {
      assert.equal(tcEnd[0].status, "DONE");
      assert.equal(tcEnd[0].output, "file body");
    }

    const planEv = acpUpdateToEvents(
      {
        sessionUpdate: "plan",
        entries: [{ content: "Inspect tests", status: "in_progress" }],
      },
      state,
    );
    assert.equal(planEv[0]?.kind, "plan");

    const finalEv = acpPromptResultToEvent(
      "conv-123",
      { stopReason: "end_turn", usage: { inputTokens: 300, outputTokens: 150, cachedReadTokens: 200 } },
      state.accumulatedText,
      state.lastUsage,
    );
    assert.equal(finalEv.ok, true);
    assert.equal(finalEv.response, "Hi ");
    assert.equal(finalEv.usage?.input_tokens, 300);
    assert.equal(finalEv.usage?.cache_read_tokens, 200);
  });

  it("reconnects cached sessions only when the attached MCP servers change", async () => {
    const proc = new AcpProcess({ bin: "agy", cwd: "/tmp", permissionMode: "plan" });
    const methods: string[] = [];
    proc.ensureInitialized = async () => ({});
    proc.isAlive = () => true;
    proc.request = async (method) => {
      methods.push(method);
      return { sessionId: "cached" };
    };
    const options = { cwd: "/tmp", requestedSessionId: "cached" };
    const mcpServers = [{ name: "pi-bridge", command: "node", args: [], env: [] }];
    await proc.openSession({ cwd: "/tmp" });
    assert.equal((await proc.openSession(options)).status, "cached");
    assert.equal((await proc.openSession({ ...options, mcpServers })).status, "resumed");
    assert.equal((await proc.openSession({ ...options, mcpServers })).status, "cached");
    assert.equal((await proc.openSession(options)).status, "resumed");
    assert.deepEqual(methods, ["session/new", "session/close", "session/resume", "session/close", "session/resume"]);
  });

  it("maps permission options based on PermissionMode", () => {
    const params = {
      options: [
        { optionId: "opt-allow-once", kind: "allow_once" },
        { optionId: "opt-allow-always", kind: "allow_always" },
        { optionId: "opt-reject", kind: "reject_once" },
      ],
    };

    assert.deepEqual(pickPermissionOption(params, "skip"), { outcome: "selected", optionId: "opt-allow-always" });
    assert.deepEqual(pickPermissionOption(params, "auto"), { outcome: "selected", optionId: "opt-allow-always" });
    assert.deepEqual(pickPermissionOption(params, "accept-edits"), { outcome: "selected", optionId: "opt-allow-once" });
    assert.deepEqual(pickPermissionOption(params, "plan"), { outcome: "selected", optionId: "opt-reject" });
  });
});

describe("CLI NDJSON stream parser & agy usage parser", () => {
  it("parses init, step_update cumulative deltas, tool steps, and result", () => {
    const state = createCliParserState();
    const eInit = parseCliNdjsonLine('{"type":"init","conversation_id":"c-9","model":"gemini-4-hydrogen"}', state, 1);
    assert.equal(eInit[0]?.kind, "init");

    const e1 = parseCliNdjsonLine('{"type":"step_update","step_index":0,"text":"Hello"}', state, 2);
    const e2 = parseCliNdjsonLine('{"type":"step_update","step_index":0,"text":"Hello world"}', state, 3);
    assert.deepEqual(e1.map((e) => (e.kind === "text_delta" ? e.delta : "")), ["Hello"]);
    assert.deepEqual(e2.map((e) => (e.kind === "text_delta" ? e.delta : "")), [" world"]);

    const eTool = parseCliNdjsonLine(
      '{"type":"step_update","step_index":1,"step_type":"tool","call_id":"k1","tool_name":"run_command","status":"DONE","output":"ok"}',
      state,
      4,
    );
    assert.deepEqual(eTool.map((e) => e.kind), ["tool_start", "tool_end"]);

    const eDone = parseCliNdjsonLine(
      '{"type":"result","status":"SUCCESS","usage":{"input_tokens":50,"output_tokens":20}}',
      state,
      5,
    );
    assert.equal(eDone[0]?.kind, "result");
    if (eDone[0]?.kind === "result") {
      assert.equal(eDone[0].response, "Hello world");
      assert.equal(eDone[0].conversationId, "c-9");
    }
  });

  it("streams a CLI final response once even when the last chunk exists only in result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-result-"));
    try {
      const bin = join(dir, "fixture.mjs");
      for (const start of ["", "part", "partial"]) {
        const lines = [
          { event: "step_update", step_update: { step_index: 1, text: start } },
          { event: "result", result: { status: "SUCCESS", response: "partial" } },
        ];
        writeFileSync(bin, lines.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))})`).join("\n"));
        let text = "";
        const result = await runAgyCli({ bin, cwd: dir, prompt: "test", mode: "plan", timeoutMs: 5000,
          onEvent: (ev) => { if (ev.kind === "text_delta") text += ev.delta; },
        });
        assert.equal(result.ok, true);
        assert.equal(text, "partial");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports a silent CLI exit instead of a successful empty answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-empty-"));
    try {
      const bin = join(dir, "empty.mjs");
      writeFileSync(bin, "process.exitCode = 0;");
      const result = await runAgyCli({ bin, cwd: dir, prompt: "test", mode: "plan", timeoutMs: 5000, onEvent() {} });
      assert.equal(result.ok, false);
      assert.match(result.error ?? "", /no output|without a result/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never reports a failed or cancelled CLI result as a successful turn", () => {
    for (const status of ["FAILED", "FAILURE", "CANCELLED", "CANCELED", "TIMEOUT", "ABORTED"]) {
      const line = JSON.stringify({ event: "result", result: { status, response: "partial" } });
      const [ev] = parseCliNdjsonLine(line, createCliParserState(), 1);
      assert.ok(ev?.kind === "result" && !ev.ok && ev.error, status);
    }
    const [ev] = parseCliNdjsonLine('{"type":"result","status":"SUCCESS","error":"broken"}', createCliParserState(), 1);
    assert.ok(ev?.kind === "result" && !ev.ok);
  });

  it("parses agy usage table lines", () => {
    const stdout = [
      "\r⠋ Fetching usage...\rQuota:",
      "Gemini Models          Weekly Limit Remaining     75%   2026-12-16 14:10 CST",
      "Gemini Models          Five Hour Limit Remaining  73%   2026-12-10 19:06 CST",
      "Claude and GPT models  Weekly Limit Remaining     100%  ",
    ].join("\n");
    const buckets = parseAgyUsageOutput(stdout);
    assert.equal(buckets.length, 3);
    assert.deepEqual(buckets[0], {
      family: "Gemini Models",
      window: "7d",
      remainingPercent: 75,
      resetAt: "2026-12-16 14:10 CST",
      rawLabel: "Weekly Limit Remaining",
    });
    assert.equal(buckets[1]?.window, "5h");
    assert.equal(buckets[1]?.remainingPercent, 73);
    assert.equal(buckets[2]?.family, "Claude and GPT models");
    assert.equal(buckets[2]?.remainingPercent, 100);
    assert.equal(buckets[2]?.resetAt, undefined);
  });

  it("throws when ACP cannot select a model and still attempts set_model when advertisedModels is empty", async () => {
    const procFail = new AcpProcess({ bin: "agy", cwd: "/tmp", permissionMode: "accept-edits" });
    const callsFail: Array<{ method: string; params: Record<string, unknown> }> = [];
    (procFail as unknown as { request: (m: string, p: Record<string, unknown>) => Promise<Record<string, unknown>> }).request = async (
      method,
      params,
    ) => {
      callsFail.push({ method, params });
      if (method === "session/set_mode") return {};
      throw new Error("rpc failed");
    };

    await assert.rejects(
      () =>
        procFail.applySessionConfig("sid-1", {
          mode: "accept-edits",
          model: "gemini-4-hydrogen",
          effort: "high",
        }),
      /ACP failed to select model/,
    );
    assert.ok(
      callsFail.some((c) => c.method === "session/set_model" && c.params.modelId === "gemini-4-hydrogen-high"),
      "expected session/set_model attempt with atomicId even when sessionModels is empty",
    );
    assert.ok(
      callsFail.some((c) => c.method === "session/set_model" && c.params.modelId === "gemini-4-hydrogen"),
      "expected fallback session/set_model attempt with base model",
    );
    assert.ok(
      callsFail.some((c) => c.method === "session/set_config_option" && c.params.configId === "model"),
      "expected fallback session/set_config_option attempt",
    );

    const procOk = new AcpProcess({ bin: "agy", cwd: "/tmp", permissionMode: "accept-edits" });
    const callsOk: Array<{ method: string; params: Record<string, unknown> }> = [];
    (procOk as unknown as { request: (m: string, p: Record<string, unknown>) => Promise<Record<string, unknown>> }).request = async (
      method,
      params,
    ) => {
      callsOk.push({ method, params });
      return {};
    };
    await procOk.applySessionConfig("sid-2", {
      mode: "accept-edits",
      model: "gemini-4-hydrogen",
      effort: "high",
    });
    assert.equal(callsOk[1]?.method, "session/set_model");
    assert.equal(callsOk[1]?.params.modelId, "gemini-4-hydrogen-high");
  });

  it("extracts tool_info.parameters/output, ignores user_input, and surfaces headless denied_actions", () => {
    const state = createCliParserState();
    assert.deepEqual(
      parseCliNdjsonLine('{"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input","text":"secret"}}', state, 1),
      [],
    );

    const startEvs = parseCliNdjsonLine(
      '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"package.json"}}}}',
      state,
      2,
    );
    assert.equal(startEvs[0]?.kind, "tool_start");
    if (startEvs[0]?.kind === "tool_start") {
      assert.deepEqual(startEvs[0].args, { Path: "package.json" });
    }

    const doneEvs = parseCliNdjsonLine(
      '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"package.json"},"output":"68 lines"}}}',
      state,
      3,
    );
    assert.equal(doneEvs[0]?.kind, "tool_end");
    if (doneEvs[0]?.kind === "tool_end") {
      assert.deepEqual(doneEvs[0].args, { Path: "package.json" });
      assert.equal(doneEvs[0].output, "68 lines");
    }

    const deniedEvs = parseCliNdjsonLine(
      '{"event":"result","result":{"conversation_id":"c-denied","status":"SUCCESS","response":"","denied_actions":[{"action":"read_file","display_name":"ReadFile"}]}}',
      state,
      4,
    );
    assert.equal(deniedEvs[0]?.kind, "result");
    if (deniedEvs[0]?.kind === "result") {
      assert.equal(deniedEvs[0].ok, false);
      assert.match(deniedEvs[0].error ?? "", /read_file/);
    }
  });
});
