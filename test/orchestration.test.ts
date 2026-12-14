import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { PROVIDER_ID } from "../src/common/types.ts";
import { OrchestrationHub } from "../src/features/orchestration/ledger.ts";
import {
  formatOrchestrationSummaryLine,
  shouldShowOrchestrationWidget,
} from "../src/features/orchestration/widget.ts";
import { ConversationActivityTailer } from "../src/runtime/transcript-tail.ts";

const PLAIN_THEME = {
  fg: (_c: string, t: string) => t,
  bold: (t: string) => t,
};

describe("OrchestrationHub ledger & 1-line summary widget", () => {
  it("tracks planner/executor seats, todos, plan, subagents, context, and settle state", () => {
    const hub = new OrchestrationHub();
    const events: number[] = [];
    const unsub = hub.subscribe((snap) => events.push(snap.steps.length));

    const ledger = hub.attach("sess-orch", "conv-orch-1", true);
    ledger.beginTurn("gemini-pro-orchestrator-neon");
    ledger.noteSeatResponse({
      role: "planner",
      model: "gemini-4-neon",
      contextTokens: 32_000,
      inputTokens: 1000,
      outputTokens: 300,
    });
    ledger.noteSeatResponse({
      role: "executor",
      model: "gemini-4-hydrogen",
      inputTokens: 800,
      outputTokens: 450,
    });
    ledger.noteContext(32_000, 1_048_576);
    ledger.noteToolStep({
      callId: "tc-plan",
      tool: "exit_plan_mode",
      args: { plan: "1. Edit module\n2. Run verify" },
      seat: "planner",
      state: "DONE",
    });
    ledger.noteToolStep({
      callId: "tc-todo",
      tool: "update_steps",
      args: {
        steps: [
          { title: "Implement change", status: "done" },
          { title: "Verify tests", status: "in_progress" },
        ],
      },
      seat: "planner",
      state: "DONE",
    });
    ledger.noteToolStep({
      callId: "tc-sub",
      tool: "invoke_subagent",
      args: { Role: "Researcher", TypeName: "research" },
      seat: "executor",
      state: "ACTIVE",
    });

    const snapLive = hub.snapshot("sess-orch");
    assert.ok(snapLive);
    assert.equal(snapLive.live, true);
    assert.equal(snapLive.seats.length, 2);
    assert.equal(snapLive.todos.length, 2);
    assert.ok(snapLive.plan?.text.includes("Run verify"));
    assert.equal(snapLive.subagents.length, 1);
    assert.equal(snapLive.subagents[0]?.running, true);

    const lineDefault = formatOrchestrationSummaryLine(snapLive, PLAIN_THEME, "Orchestrator (Neon)");
    assert.ok(lineDefault.includes("Orchestrator (Neon)"));
    assert.ok(lineDefault.includes("[P:"));
    assert.ok(lineDefault.includes("[E:"));
    assert.ok(lineDefault.includes("Todo 1/2"));
    assert.ok(lineDefault.includes("/agy orch"));

    const lineShortcut = formatOrchestrationSummaryLine(snapLive, PLAIN_THEME, "Orchestrator (Neon)", "alt+o");
    assert.ok(lineShortcut.includes("alt+o"));

    const cfg = { enabled: true, showOrchestration: true, orchestrationWidget: true, providerId: PROVIDER_ID };
    const orchCtx = { model: { provider: PROVIDER_ID, id: "gemini-pro-orchestrator-neon" } } as unknown as ExtensionContext;
    const regularCtx = { model: { provider: PROVIDER_ID, id: "gemini-4-hydrogen" } } as unknown as ExtensionContext;
    const customOrchCtx = { model: { provider: "agy-bridge", id: "gemini-pro-orchestrator-neon" } } as unknown as ExtensionContext;
    assert.equal(shouldShowOrchestrationWidget(orchCtx, cfg, snapLive), true);
    assert.equal(shouldShowOrchestrationWidget(regularCtx, cfg, null), false);
    assert.equal(shouldShowOrchestrationWidget(customOrchCtx, { ...cfg, providerId: "agy-bridge" }, null), true);

    ledger.settle();
    assert.equal(hub.snapshot("sess-orch")?.live, false);
    assert.equal(hub.snapshot("sess-orch")?.subagents[0]?.running, false);
    ledger.beginTurn("gemini-pro-orchestrator-neon", false);
    ledger.noteToolStep({ callId: "tc-off", tool: "invoke_subagent", args: { Role: "Scout" } });
    assert.equal(hub.snapshot("sess-orch")?.subagents.length, 0);
    ledger.settle();
    assert.ok(events.length > 0);
    unsub();
  });

  it("tails agy brain transcript.jsonl and task logs", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-agy-tail-"));
    try {
      const convId = "conv-tail-1";
      const logsDir = join(root, "brain", convId, ".system_generated", "logs");
      const tasksDir = join(root, "brain", convId, ".system_generated", "tasks");
      mkdirSync(logsDir, { recursive: true });
      mkdirSync(tasksDir, { recursive: true });

      writeFileSync(
        join(logsDir, "transcript.jsonl"),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon",
          usage: { inputTokens: 1200, cachedReadTokens: 800, outputTokens: 250 },
        }) + "\n",
        "utf8",
      );
      writeFileSync(join(tasksDir, "build.log"), "step 1 ok\nstep 2 ok\n", "utf8");

      const tailer = new ConversationActivityTailer(convId, root);
      const first = tailer.poll();
      assert.equal(first.responses.length, 1);
      assert.equal(first.responses[0]?.model, "gemini-4-neon");
      assert.equal(first.responses[0]?.contextTokens, 2000);
      assert.equal(first.backgroundLogs.length, 1);
      assert.deepEqual(first.backgroundLogs[0]?.lines, ["step 1 ok", "step 2 ok"]);

      // Second poll with no new bytes returns empty
      const second = tailer.poll();
      assert.equal(second.responses.length, 0);
      assert.equal(second.backgroundLogs.length, 0);

      // A resumed turn must not replay every earlier seat and task line.
      const resumed = new ConversationActivityTailer(convId, root, true);
      writeFileSync(join(tasksDir, "build.log"), "step 3 ok\n", { flag: "a" });
      writeFileSync(join(tasksDir, "new.log"), "fresh\n");
      const delta = resumed.poll();
      assert.deepEqual(delta.responses, []);
      assert.deepEqual(delta.backgroundLogs.flatMap((b) => b.lines).sort(), ["fresh", "step 3 ok"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
