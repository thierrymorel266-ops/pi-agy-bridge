import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { normalizeContext, type Message, type Model } from "@earendil-works/pi-ai";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { ConfigStore, DEFAULT_CONFIG } from "../src/common/config.ts";
import { ReverseMcpBridge, classifyDiscoveredTools } from "../src/features/mcp-bridge.ts";
import { piToolArguments, hostToolInstructions } from "../src/features/host-tools.ts";
import { OrchestrationHub } from "../src/features/orchestration/ledger.ts";
import { RunRegistry } from "../src/provider/run-registry.ts";
import { SessionBindingStore } from "../src/provider/sessions.ts";
import { createAgyStreamSimple } from "../src/provider/stream.ts";
import type { AcpTurnOptions } from "../src/runtime/acp-client.ts";
import type { AcpPool } from "../src/runtime/acp-pool.ts";

const question = {
  question: { type: "string" }, allowMultiple: { type: "boolean" },
  options: { type: "array", items: { type: "object", properties: { title: { type: "string" }, description: { type: "string" } } } },
};
const task = { type: "object", properties: { agent: { type: "string" }, task: { type: "string" } } };
function tool(name: string, properties: object): ToolInfo {
  return { name, exposure: name === "ask_user" ? "model-only" : "direct", description: name,
    parameters: { type: "object", properties }, sourceInfo: { source: "extension", scope: "user", origin: "top-level", path: name } } as ToolInfo;
}
const tools = [
  tool("ask_user", { ...question, questions: { type: "array", minItems: 2, items: { type: "object", properties: question } } }),
  tool("subagent", { ...task.properties, tasks: { type: "array", items: task }, chain: { type: "array", items: task } }),
];
const model = { api: "agy-link", provider: "antigravity", id: "test" } as Model<"agy-link">;

async function fixture(t: import("node:test").TestContext, prompt: (opts: AcpTurnOptions) => Promise<object>) {
  const dir = mkdtempSync(join(tmpdir(), "pi-host-"));
  const configStore = new ConfigStore(join(dir, "config.json"));
  configStore.get = () => ({ ...DEFAULT_CONFIG, agyBin: process.execPath, mcpBridge: true });
  const runs = new RunRegistry();
  const bridge = new ReverseMcpBridge({ getAllTools: () => tools, getActiveTools: () => [...tools.map(t => t.name), "agy_tool"], getConfig: () => configStore.get(), runs });
  const acpPool = { acquire: () => ({ openSession: async () => ({ sessionId: "test-host" }),
    applySessionConfig: async () => {}, closeSession: async () => {}, prompt }) } as unknown as AcpPool;
  const stream = createAgyStreamSimple({ configStore, sessions: new SessionBindingStore(join(dir, "sessions.json")),
    runs, acpPool, mcpBridge: bridge, orchestration: new OrchestrationHub(), getCurrentSessionKey: () => "test-host",
    getCurrentCwd: () => dir, getCatalog: () => [], getUi: () => undefined, getEffortUnsupported: () => new Set(), onEffortRefused() {} });
  t.after(async () => { runs.cancelAllActiveTurns("end"); await bridge.close(); rmSync(dir, { recursive: true, force: true }); });
  const messages: Message[] = [{ role: "user", content: "start", timestamp: 1 }];
  const next = (signal?: AbortSignal) => stream(model, normalizeContext({ messages, tools }), { signal }).result();
  async function call(name: string, args: object) {
    const response = await fetch(`${bridge.url}/call`, { method: "POST", headers: { Authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ name, route: "test-host", arguments: args }) });
    return await response.json() as { content: { text: string }[]; isError: boolean };
  }
  return { bridge, messages, next, call, runs };
}

describe("Pi tool calls through the provider", { timeout: 5000 }, () => {
  it("keeps the actual user answers and the three Pi subagent modes, without duplicate MCP cards", async (t) => {
    const task = { agent: "scout", task: "inspect" };
    const requests = [
      { name: "ask_user", args: { questions: [{ question: "Q?", options: ["A", { label: "B", description: "beta" }], multi_select: true }] } },
      { name: "subagent", args: task },
      { name: "subagent", args: { tasks: [task, { ...task, cwd: "sub" }] } },
      { name: "subagent", args: { chain: [task, { ...task, task: "review {previous}" }] } },
    ];
    let promptText = "";
    const results: unknown[] = [];
    const f = await fixture(t, async ({ onUpdate, text }) => {
      promptText = text;
      for (const [index, { name, args }] of requests.entries()) {
        const info = { ServerName: f.bridge.serverName, ToolName: name, Arguments: args };
        onUpdate({ sessionUpdate: "tool_call", toolCallId: String(index), name: "call_mcp_tool", rawInput: info });
        results.push(await f.call(name, args));
        onUpdate({ sessionUpdate: "tool_call_update", toolCallId: String(index), status: "completed" });
      }
      onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
      return { stopReason: "end_turn" };
    });
    const answers = ["User answered: A, B", "one", "two", "failed"];
    for (const [index, request] of requests.entries()) {
      const msg = await f.next();
      const tc = msg.content[0];
      assert.ok(tc?.type === "toolCall");
      assert.equal(tc.name, request.name);
      assert.deepEqual(tc.arguments, index === 0
        ? { question: "Q?", options: [{ title: "A" }, { title: "B", description: "beta" }], allowMultiple: true }
        : request.args);
      f.messages.push(msg, { role: "toolResult", toolCallId: tc.id, toolName: tc.name, content: [{ type: "text", text: answers[index]! }], isError: index === 3, timestamp: Date.now() });
    }
    assert.deepEqual((await f.next()).content, [{ type: "text", text: "done" }]);
    assert.deepEqual(results, answers.map((text, i) => ({ ok: true, isError: i === 3, content: [{ type: "text", text }] })));
    assert.ok(promptText.includes(f.bridge.serverName) && promptText.includes("ask_user") && promptText.includes("subagent"));
  });

  it("adapts batch-only ask_user fields to the declared schema and leaves unrelated schedulers alone", () => {
    const batch = tool("ask_user", { questions: { type: "array", items: { type: "object", properties: {
      question: { type: "string" }, multi_select: { type: "boolean" },
      options: { type: "array", items: { type: "object", properties: { label: { type: "string" } } } },
    } } } });
    const other = tool("subagent", { prompt: { type: "string" }, subagent_type: { type: "string" } });
    const { exposed } = classifyDiscoveredTools([batch, other], new Set(["ask_user", "subagent"]), DEFAULT_CONFIG);
    assert.deepEqual(piToolArguments(exposed[0]!, { question: "Pick", options: [{ title: "A" }, "B"], allowMultiple: true }), {
      questions: [{ question: "Pick", options: [{ label: "A" }, { label: "B" }], multi_select: true }],
    });
    const stringChoices = tool("ask_user", { question: { type: "string" }, options: { type: "array", items: { type: "string" } } });
    const [textOnly] = classifyDiscoveredTools([stringChoices], new Set(["ask_user"]), DEFAULT_CONFIG).exposed;
    assert.deepEqual(piToolArguments(textOnly!, { question: "Pick", options: ["A", { label: "B" }] }), {
      question: "Pick", options: ["A", "B"],
    });
    const args = { subagent_type: "custom", prompt: "hello" };
    assert.deepEqual(piToolArguments(exposed[1]!, args), args);
    assert.equal(hostToolInstructions("test", [exposed[1]!]), "");
  });

  it("does not replay an already delivered answer as context in the next prompt", async (t) => {
    const prompts: string[] = [];
    const f = await fixture(t, async ({ text, onUpdate }) => {
      prompts.push(text);
      if (prompts.length === 1) await f.call("ask_user", { question: "Q?" });
      onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
      return {};
    });
    const first = await f.next();
    const tc = first.content[0];
    assert.ok(tc?.type === "toolCall");
    f.messages.push(first, { role: "toolResult", toolCallId: tc.id, toolName: tc.name,
      content: [{ type: "text", text: "answer delivered" }], isError: false, timestamp: 2 });
    const final = await f.next();
    f.messages.push(final, { role: "user", content: "follow-up", timestamp: 3 });
    assert.equal((await f.next()).stopReason, "stop");
    assert.match(prompts[1]!, /follow-up/);
    assert.doesNotMatch(prompts[1]!, /answer delivered/);
  });

  it("does not re-run a prompt if a continuation lost its matching tool result", async (t) => {
    let starts = 0;
    const f = await fixture(t, async () => {
      if (++starts === 1) await f.call("ask_user", { question: "Q?" });
      return {};
    });
    const first = await f.next();
    f.messages.push(first, { role: "toolResult", toolCallId: "wrong", toolName: "ask_user",
      content: [{ type: "text", text: "another answer" }], isError: false, timestamp: 2 });
    const result = await f.next();
    assert.equal(starts, 1);
    assert.equal(result.stopReason, "error");
    assert.equal(f.runs.getActiveTurn("test-host"), undefined);
  });

  it("drops queued calls on abort and starts the next request cleanly", async (t) => {
    let count = 0;
    const f = await fixture(t, async ({ onUpdate }) => {
      if (++count === 1) {
        await Promise.all([f.call("ask_user", { question: "Q?" }), f.call("subagent", { agent: "scout", task: "inspect" })]);
      } else onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "new" } });
      return {};
    });
    const controller = new AbortController();
    assert.equal((await f.next(controller.signal)).stopReason, "toolUse");
    controller.abort();
    f.messages.push({ role: "user", content: "fresh", timestamp: 2 });
    assert.deepEqual((await f.next()).content, [{ type: "text", text: "new" }]);
  });
});
