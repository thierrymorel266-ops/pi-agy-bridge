import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeAgySource, networkGuardSource } from "./fixtures/pi-host-scripts.mjs";

// By default use only the project's Pi dependency, its bundled example and our fixture.
const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const sdk = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const cli = realpathSync(process.env.PI_HOST_PI_CLI || join(dirname(sdk), "bundle", "cli.js"));
const piRoot = dirname(dirname(dirname(cli)));
const subagent = join(piRoot, "examples", "extensions", "subagent", "index.ts");
const askExtension = process.env.PI_HOST_ASK_USER
  ? resolve(process.env.PI_HOST_ASK_USER)
  : join(projectRoot, "test", "fixtures", "ask-user.ts");
const unavailable = !existsSync(subagent) && "Pi's subagent example is unavailable";

type RecordValue = Record<string, any>;

async function runScenario(scenario: string) {
  const dir = mkdtempSync(join(tmpdir(), "pi-host-integration-"));
  const agentDir = join(dir, "agent");
  const stateDir = join(dir, "state");
  const logPath = join(dir, "agy.jsonl");
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(dir, "agy.cjs"), fakeAgySource);
  writeFileSync(join(stateDir, "models-cache.json"), JSON.stringify({
    fetchedAt: Date.now(),
    models: [{ id: "local-test", name: "Local Test", efforts: [], contextWindow: 32000, maxTokens: 4096 }],
  }));
  writeFileSync(join(dir, "network-guard.cjs"), networkGuardSource);
  writeFileSync(join(agentDir, "agents", "worker.md"), "---\nname: worker\ndescription: test worker\ntools: read\n---\n\nTest worker.\n");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "antigravity",
    defaultModel: "local-test",
    extensions: [join(projectRoot, "index.ts"), ...(scenario === "native-form" ? [] : [askExtension, subagent]), "-builtin:mcp"],
    enableAnalytics: false,
  }));
  writeFileSync(join(stateDir, "config.json"), JSON.stringify({
    mcpBridge: scenario !== "native-form",
    mcpToolAllowlist: ["ask_user", "subagent"],
    showOrchestration: false,
    orchestrationWidget: false,
  }));
  // No inherited credentials, settings or proxies. Every Node process is restricted to loopback.
  const env = {
    HOME: dir,
    TMPDIR: dir,
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_CACHE_HOME: join(dir, "cache"),
    PATH: dirname(process.execPath),
    ...(process.platform === "win32" ? { USERPROFILE: dir, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir } : {}),
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGY_STATE_DIR: stateDir,
    PI_AGY_BIN: join(dir, "agy.cjs"),
    PI_OFFLINE: "1",
    NODE_OPTIONS: `--require="${join(dir, "network-guard.cjs")}"`,
    TEST_LOG: logPath,
    TEST_CASE: scenario,
  };
  const proc = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session", "--model", "antigravity/local-test", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp"], {
    cwd: dir, env, stdio: ["pipe", "pipe", "pipe"],
  });
  const events: RecordValue[] = [];
  const dialogs: RecordValue[] = [];
  let stderr = "";
  let questionACount = 0;
  let timedOut = false;
  proc.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  proc.stdin.on("error", () => { /* A failed child is reported by its exit status. */ });
  createInterface({ input: proc.stdout }).on("line", (line) => {
    let event: RecordValue;
    try { event = JSON.parse(line) as RecordValue; } catch { stderr += `Invalid Pi JSON: ${line}\n`; return; }
    events.push(event);
    if (event.type === "extension_ui_request" && ["input", "select", "confirm", "editor"].includes(event.method)) {
      dialogs.push({ method: event.method, title: event.title });
      let value = "UNEXPECTED_DIALOG";
      if (String(event.title).includes("Question A?")) value = ++questionACount === 1 ? "ANSWER_A_FIRST" : "ANSWER_A_DUPLICATE";
      if (String(event.title).includes("Question B?")) value = "ANSWER_B";
      if (event.method === "select") {
        value = event.options.find((label: string) => label.includes(value) || label === "提交") ?? value;
      }
      const response = event.method === "confirm" ? { confirmed: true } : { value };
      proc.stdin.write(JSON.stringify({ type: "extension_ui_response", id: event.id, ...response }) + "\n");
    }
    if (event.type === "agent_settled") proc.stdin.end();
  });
  try {
    const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, 20_000);
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code, signal) => resolve({ code, signal }));
    });
    proc.stdin.write(JSON.stringify({ id: "start", type: "prompt", message: "START_MAIN" }) + "\n");
    const status = await exit.finally(() => clearTimeout(timer));
    const log: RecordValue[] = existsSync(logPath)
      ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as RecordValue)
      : [];
    assert.equal(timedOut, false, `Pi timed out; stderr=${stderr}; log=${JSON.stringify(log)}`);
    assert.equal(status.code, 0, `Pi exited ${JSON.stringify(status)}; stderr=${stderr}; log=${JSON.stringify(log)}`);
    return { events, dialogs, log, stderr };
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}

test("real Pi ACP form works without the reverse MCP bridge or question extensions", async () => {
  const { log, dialogs } = await runScenario("native-form");
  assert.deepEqual(log.find((e) => e.event === "initialize")?.elicitation, { form: {} });
  assert.equal(log.find((e) => e.event === "session_new")?.hasServer, false);
  assert.deepEqual(log.find((e) => e.event === "form")?.answer, { action: "accept", content: { target: "ANSWER_A_FIRST" } });
  assert.deepEqual(dialogs.map((d) => d.method), ["input", "select"]);
});

for (const scenario of ["direct", "permission-single", "permission-batch"]) {
  test(`real Pi reverse MCP: ${scenario}`, { skip: unavailable, timeout: 25_000 }, async (t) => {
    const { events, dialogs, log, stderr } = await runScenario(scenario);
    const entry = (name: string) => log.find((e) => e.event === name);
    const ask = entry("ask_result")?.result;
    const sub = entry("sub_result")?.result;
    const text = (result: RecordValue | undefined) => (result?.content ?? []).map((item: RecordValue) => item.text ?? "").join("\n");
    const toolEnds = events.filter((e) => e.type === "tool_execution_end");
    const subEnd = toolEnds.find((e) => e.toolName === "subagent");
    t.diagnostic(`dialogs=${JSON.stringify(dialogs)}; MCP ask=${JSON.stringify(text(ask))}`);
    assert.ok(entry("tools"), `MCP discovery failed: stderr=${stderr}; log=${JSON.stringify(log)}`);
    assert.deepEqual(entry("tools")?.names?.sort(), ["ask_user", "subagent"]);
    assert.deepEqual(toolEnds.map((e) => e.toolName), ["ask_user", "subagent"], `unexpected tool executions: ${stderr}`);
    assert.equal(ask?.isError, undefined, JSON.stringify(ask));
    assert.equal(sub?.isError, undefined, JSON.stringify(sub));
    const mode = scenario === "direct" ? "single" : scenario === "permission-single" ? "parallel" : "chain";
    assert.match(text(sub), /CHILD_RESULT_OK/);
    assert.equal(subEnd?.result?.details?.mode, mode);
    const workers = subEnd?.result?.details?.results;
    assert.equal(workers?.length, mode === "single" ? 1 : 2);
    for (const worker of workers) {
      assert.equal(worker.status, "completed");
      assert.ok(!worker.messages.some((m: RecordValue) => m.role === "toolResult" && m.isError), "restricted worker received a missing tool");
    }
    assert.equal(log.filter((e) => e.event === "prompt" && e.child === true).length, workers.length);
    if (mode === "chain") assert.ok(log.some((e) => e.child && e.previous), "Pi did not substitute {previous}");
    assert.ok(events.some((e) => e.type === "agent_settled" && !e.aborted), `Pi did not settle: ${stderr}`);
    if (scenario !== "direct") assert.deepEqual(entry("permission")?.result?.outcome, { outcome: "selected", optionId: "allow" });
    if (scenario === "permission-single") {
      const call = events.find((e) => e.type === "tool_execution_start" && e.toolName === "ask_user");
      assert.equal(call?.args.allowMultiple, false);
      assert.deepEqual(call?.args.options, [{ title: "ANSWER_A_FIRST" }, { title: "Other" }]);
      assert.equal(dialogs[0]?.method, "select");
    }
    const batch = scenario === "permission-batch";
    assert.deepEqual({
      dialogs: dialogs.length,
      questionA: dialogs.filter((d) => String(d.title).includes("Question A?")).length,
      questionB: dialogs.filter((d) => String(d.title).includes("Question B?")).length,
      firstAnswerReturned: text(ask).includes("ANSWER_A_FIRST"),
      secondAnswerReturned: !batch || text(ask).includes("ANSWER_B"),
    }, {
      dialogs: batch ? 2 : 1,
      questionA: 1,
      questionB: batch ? 1 : 0,
      firstAnswerReturned: true,
      secondAnswerReturned: true,
    });
  });
}
