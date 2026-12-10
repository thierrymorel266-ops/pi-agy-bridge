import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPromptPlan } from "../src/provider/prompt-plan.ts";
import { SessionBindingStore } from "../src/provider/sessions.ts";
import { PROVIDER_ID } from "../src/common/types.ts";

describe("SessionBindingStore and prompt planning", () => {
  it("persists session bindings and detects branch changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-sess-"));
    try {
      const file = join(dir, "sessions.json");
      const store = new SessionBindingStore(file);
      store.set("sess-1", {
        conversationId: "conv-abc",
        lastLeafId: "leaf-2",
        lastMessageCount: 4,
        updatedAt: 1000,
      });

      const reloaded = new SessionBindingStore(file);
      assert.equal(reloaded.get("sess-1")?.conversationId, "conv-abc");

      reloaded.markBranchChanged("sess-1");
      assert.equal(new SessionBindingStore(file).get("sess-1"), undefined);
    } finally {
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
