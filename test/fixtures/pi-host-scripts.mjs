// These functions are serialized into the test's private temporary directory.
// The fake executable only ever responds locally; it never invokes a model.
function fakeAgy() {
  const { spawn } = require("node:child_process");
  const fs = require("node:fs");
  const readline = require("node:readline");
  const log = (event, data = {}) => fs.appendFileSync(process.env.TEST_LOG, JSON.stringify({ event, pid: process.pid, ...data }) + "\n");
  // The bridge clears NODE_OPTIONS for a JS-based CLI. Restore the test guard here and for its MCP shim.
  require("./network-guard.cjs");
  process.env.NODE_OPTIONS = `--require="${require.resolve("./network-guard.cjs")}"`;
  if (process.argv[2] !== "acp") process.exit(2);
  const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const sid = `test-${process.pid}`;
  let server, requestId = 0, mcpChild;
  const pending = new Map();
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = `request-${++requestId}`;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  const result = (id, value = {}) => send({ id, result: value });
  const update = (value) => send({ method: "session/update", params: { sessionId: sid, update: value } });
  function mcpClient(config) {
    const env = { ...process.env, ...Object.fromEntries(config.env.map((e) => [e.name, e.value])) };
    const child = mcpChild = spawn(config.command, config.args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let seq = 0;
    const waiting = new Map();
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const p = waiting.get(msg.id);
      if (!p) return;
      waiting.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    });
    child.stderr.on("data", (chunk) => log("mcp_stderr", { text: String(chunk) }));
    child.on("close", (code) => {
      for (const p of waiting.values()) p.reject(new Error(`MCP exited ${code}`));
      waiting.clear();
    });
    const write = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    return {
      request(method, params = {}) {
        return new Promise((resolve, reject) => {
          const id = ++seq;
          waiting.set(id, { resolve, reject });
          write({ id, method, params });
        });
      },
      notify(method) { write({ method }); },
      close() { child.stdin.end(); },
    };
  }
  async function prompt(id, params) {
    const child = JSON.stringify(params.prompt).includes("SUBAGENT_TASK_MARKER");
    log("prompt", { child, previous: JSON.stringify(params.prompt).includes("CHILD_RESULT_OK") });
    if (process.env.TEST_CASE === "native-form") {
      const answer = await request("elicitation/create", {
        sessionId: sid, mode: "form", message: "Native form",
        requestedSchema: { type: "object", properties: { target: { type: "string", title: "Question A?" } }, required: ["target"] },
      });
      log("form", { answer });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FORM_OK" } });
      result(id, { stopReason: "end_turn" });
      return;
    }
    if (child) {
      update({ sessionUpdate: "tool_call", name: "read_file", toolCallId: "read", status: "completed", rawOutput: "ok" });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "CHILD_RESULT_OK" } });
      result(id, { stopReason: "end_turn" });
      return;
    }
    if (!server) throw new Error("ACP session did not receive the reverse MCP server");
    const mcp = mcpClient(server);
    try {
      await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      mcp.notify("notifications/initialized");
      const list = await mcp.request("tools/list");
      log("tools", { names: list.tools.map((t) => t.name) });
      const args = process.env.TEST_CASE === "permission-batch"
        ? { questions: [{ question: "Question A?" }, { question: "Question B?" }] }
        : process.env.TEST_CASE === "permission-single"
          ? { questions: [{ question: "Question A?", options: [{ label: "ANSWER_A_FIRST" }, "Other"], multi_select: false, allowFreeform: false }] }
          : { question: "Question A?" };
      const name = `mcp_${server.name}_ask_user`;
      update({ sessionUpdate: "tool_call", toolCallId: "ask", name, rawInput: args, status: "in_progress" });
      if (process.env.TEST_CASE !== "direct") {
        const permission = await request("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "ask", name, rawInput: args },
          options: [{ optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
        });
        log("permission", { result: permission });
      }
      const answer = await mcp.request("tools/call", { name: "ask_user", arguments: args });
      log("ask_result", { result: answer });
      update({ sessionUpdate: "tool_call_update", toolCallId: "ask", status: "completed", rawOutput: answer });
      const first = { agent: "worker", task: "SUBAGENT_TASK_MARKER" };
      const subArgs = process.env.TEST_CASE === "permission-single"
        ? { tasks: [first, first] }
        : process.env.TEST_CASE === "permission-batch"
          ? { chain: [first, { ...first, task: "SUBAGENT_TASK_MARKER review {previous}" }] }
          : first;
      update({ sessionUpdate: "tool_call", toolCallId: "sub", name: `mcp__${server.name}__subagent`, rawInput: subArgs, status: "in_progress" });
      const sub = await mcp.request("tools/call", { name: "subagent", arguments: subArgs });
      log("sub_result", { result: sub });
      update({ sessionUpdate: "tool_call_update", toolCallId: "sub", status: "completed", rawOutput: sub });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "MAIN_RESULT_OK" } });
      result(id, { stopReason: "end_turn" });
    } finally {
      mcp.close();
    }
  }
  const input = readline.createInterface({ input: process.stdin });
  input.on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id != null && !msg.method) {
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p.resolve(msg.result); }
      return;
    }
    if (msg.id == null) return;
    if (msg.method === "initialize") {
      log("initialize", { elicitation: msg.params.clientCapabilities.elicitation });
      return result(msg.id, { protocolVersion: 1, agentCapabilities: {} });
    }
    if (msg.method === "session/new") {
      server = msg.params.mcpServers?.[0];
      log("session_new", { hasServer: !!server });
      return result(msg.id, { sessionId: sid });
    }
    if (msg.method === "session/prompt") {
      void prompt(msg.id, msg.params).catch((err) => {
        log("error", { message: err.stack });
        result(msg.id, { stopReason: "error", error: err.message });
      });
      return;
    }
    result(msg.id, {});
  });
  input.on("close", () => { mcpChild?.stdin.end(); process.exit(0); });
}

function networkGuard() {
  const net = require("node:net");
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = options && typeof options === "object" ? (options.host || options.hostname) : args[1];
    if (host !== "127.0.0.1" && host !== "::1") throw new Error(`Test blocked network connection to ${String(host)}`);
    return original.apply(this, args);
  };
  require("node:dgram").Socket.prototype.send = () => { throw new Error("Test blocked UDP"); };
  const dns = require("node:dns");
  const lookup = dns.lookup;
  dns.lookup = (host, ...args) => {
    if (!net.isIP(host)) throw new Error("Test blocked DNS");
    return lookup(host, ...args);
  };
  for (const name of Object.keys(dns)) {
    if (/^(lookupService|resolve|reverse)/.test(name) && typeof dns[name] === "function") {
      dns[name] = () => { throw new Error("Test blocked DNS"); };
    }
  }
  for (const name of Object.keys(dns.promises)) {
    if (/^(lookup|resolve|reverse)/.test(name) && typeof dns.promises[name] === "function") {
      dns.promises[name] = () => { throw new Error("Test blocked DNS"); };
    }
  }
  require("node:module").syncBuiltinESMExports();
}

export const fakeAgySource = `(${fakeAgy.toString()})();\n`;
export const networkGuardSource = `(${networkGuard.toString()})();\n`;
