import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { buildPromptPlan } from "../src/provider/prompt-plan.ts";
import { SessionBindingStore } from "../src/provider/sessions.ts";
import { PROVIDER_ID } from "../src/common/types.ts";

describe("SessionBindingStore and prompt planning", () => {
  it("persists session bindings and detects branch changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-sess-"));
    try {
      const file = join(dir, "sessions.json");
      const store = new SessionBindingStore(file);
      await store.set("sess-1", {
        conversationId: "conv-abc",
        lastLeafId: "leaf-2",
        lastMessageCount: 4,
        updatedAt: 1000,
      });

      const reloaded = new SessionBindingStore(file);
      assert.equal(reloaded.get("sess-1")?.conversationId, "conv-abc");

      await reloaded.markBranchChanged("sess-1");
      assert.equal(new SessionBindingStore(file).get("sess-1"), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite another Pi process's updated or cleared session when a child finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-children-"));
    try {
      const file = join(dir, "sessions.json");
      const binding = { conversationId: "old", lastMessageCount: 1, updatedAt: 1 };
      const main = new SessionBindingStore(file);
      await main.set("main", binding);
      await main.set("deleted", binding);
      const child = new SessionBindingStore(file);
      await main.set("main", { ...binding, conversationId: "new" });
      await main.clear("deleted");
      await child.set("child", { ...binding, conversationId: "child" });
      const reopened = new SessionBindingStore(file);
      assert.equal(reopened.get("main")?.conversationId, "new");
      assert.equal(reopened.get("child")?.conversationId, "child");
      assert.equal(reopened.get("deleted"), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves an older file-keyed binding until the next save by session id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-legacy-"));
    try {
      const file = join(dir, "sessions.json");
      const path = join(dir, "example.jsonl");
      const store = new SessionBindingStore(file);
      const binding = { conversationId: "legacy", lastMessageCount: 2, updatedAt: 1 };
      await store.set(path, binding);
      store.noteSessionFile("session-id", path);
      assert.equal(store.get("session-id")?.conversationId, "legacy");
      await store.set("session-id", binding);
      assert.deepEqual(new SessionBindingStore(file).all(), { "session-id": binding });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recovers a stale index lock and can cancel a waiting writer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-lock-"));
    try {
      const file = join(dir, "sessions.json");
      const store = new SessionBindingStore(file);
      const binding = { conversationId: "old", lastMessageCount: 1, updatedAt: 1 };
      mkdirSync(`${file}.lock`);
      const controller = new AbortController();
      const pending = store.set("ignored", binding, controller.signal);
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      utimesSync(`${file}.lock`, 1, 1);
      await store.set("saved", binding);
      assert.equal(existsSync(`${file}.lock`), false);
      assert.deepEqual(new SessionBindingStore(file).all(), { saved: binding });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves simultaneous writes from independent Pi workers", { timeout: 10000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-concurrent-"));
    const file = join(dir, "sessions.json");
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const workers = Array.from({ length: 4 }, (_, index) => new Worker(new URL("./fixtures/session-writer.mjs", import.meta.url), {
      workerData: { gate, index, file, count: 4 },
    }));
    try {
      await Promise.all(workers.map(async (worker) => {
        await once(worker, "message");
        if (Atomics.add(gate, 0, 1) === workers.length - 1) Atomics.notify(gate, 0);
        const [code] = await once(worker, "exit");
        assert.equal(code, 0);
      }));
      assert.equal(Object.keys(new SessionBindingStore(file).all()).length, 40);
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("transfers cross-provider delta when resuming and resets on branch divergence", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-plan-"));
    try {
      const messages = [
        { role: "user", content: "initial prompt" },
        { role: "assistant", provider: PROVIDER_ID, content: [{ type: "text", text: "agy reply" }] },
        { role: "user", content: "follow up with other model" },
        { role: "assistant", provider: "anthropic", content: [{ type: "text", text: "claude insight" }] },
        { role: "user", content: "back to agy" },
      ];

      // Continuing existing conversationId with intervening non-antigravity messages
      const resumed = buildPromptPlan({
        messages,
        binding: { conversationId: "conv-1", lastLeafId: "leaf-4", lastMessageCount: 2, updatedAt: 1 },
        currentLeafId: "leaf-4",
        promptMaxBytes: 150_000,
        cloakSystemPrompt: true,
        providerId: PROVIDER_ID,
        contextTransferDir: dir,
      });
      assert.equal(resumed.conversationId, "conv-1");
      assert.equal(resumed.resetBinding, false);
      assert.ok(resumed.prompt.includes("Intervening Context From Other Models"));
      assert.ok(resumed.prompt.includes("claude insight"));
      assert.ok(!resumed.prompt.includes("agy reply"));

      // Custom providerId also skips own-provider assistant turns
      const customResumed = buildPromptPlan({
        messages: [
          { role: "user", content: "initial" },
          { role: "assistant", provider: "agy-custom", content: [{ type: "text", text: "custom reply" }] },
          { role: "user", content: "next" },
        ],
        binding: { conversationId: "conv-2", lastLeafId: "leaf-2", lastMessageCount: 1, updatedAt: 1 },
        currentLeafId: "leaf-2",
        promptMaxBytes: 150_000,
        cloakSystemPrompt: true,
        providerId: "agy-custom",
        contextTransferDir: dir,
      });
      assert.ok(!customResumed.prompt.includes("custom reply"));

      // /tree branch rewind where lastMessageCount > msgs.length resets binding
      const rewound = buildPromptPlan({
        messages: messages.slice(0, 3),
        binding: { conversationId: "conv-1", lastLeafId: "leaf-9", lastMessageCount: 6, updatedAt: 1 },
        currentLeafId: "leaf-2",
        promptMaxBytes: 150_000,
        cloakSystemPrompt: true,
        contextTransferDir: dir,
      });
      assert.equal(rewound.conversationId, undefined);
      assert.equal(rewound.resetBinding, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps agy slash commands at the start when a host tool hint is available", () => {
    const plan = buildPromptPlan({
      messages: [{ role: "user", content: "/plan review" }],
      hostToolInstructions: "MCP tools are available",
      promptMaxBytes: 150_000,
      cloakSystemPrompt: true,
    });
    assert.equal(plan.prompt, "/plan review");
  });

  it("performs 8:2 head/tail truncation with overflow markdown file when exceeding promptMaxBytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-ovf-"));
    try {
      const longUserText = "HEAD-MARKER " + "a".repeat(2500) + " MIDDLE-MARKER " + "b".repeat(2500) + " TAIL-MARKER";
      const plan = buildPromptPlan({
        messages: [{ role: "user", content: longUserText }],
        promptMaxBytes: 1200,
        cloakSystemPrompt: false,
        contextTransferDir: dir,
      });

      assert.ok(plan.prompt.includes("HEAD-MARKER"));
      assert.ok(plan.prompt.includes("TAIL-MARKER"));
      assert.ok(plan.contextTransferDir);

      const m = plan.prompt.match(/Full text saved at:\s*(\S+\.md)/);
      assert.ok(m?.[1], "expected overflow file path hint in truncated prompt");
      assert.ok(existsSync(m[1]));
      const fullContent = readFileSync(m[1], "utf8");
      assert.ok(fullContent.includes("MIDDLE-MARKER"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
