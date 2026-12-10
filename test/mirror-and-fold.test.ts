import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractMirrorEditDiff,
  formatMirrorCallLine,
  resolveCanonicalToolName,
  resolveMirrorCategory,
} from "../src/provider/mirror-present.ts";
import { createAgyMirrorTool } from "../src/provider/mirror-tool.ts";
import { decorateAgyMirrorTool } from "../src/provider/fold-adapter.ts";
import { RunRegistry } from "../src/provider/run-registry.ts";

const PLAIN_THEME = {
  fg: (_c: string, t: string) => t,
  bold: (t: string) => t,
};

describe("mirror presentation and pi-fold-kit protocol integration", () => {
  it("maps agy tool names & MCP envelopes to pi-fold-kit categories and canonical names", () => {
    assert.equal(resolveMirrorCategory({ tool: "view_file", input: { AbsolutePath: "/tmp/a.ts" } }), "read");
    assert.equal(resolveMirrorCategory({ tool: "replace_file_content", input: { TargetFile: "src/x.ts" } }), "edit");
    assert.equal(resolveMirrorCategory({ tool: "run_command", input: { CommandLine: "ls" } }), "bash");
    assert.equal(resolveMirrorCategory({ tool: "grep_search", input: { Query: "foo" } }), "search");
    assert.equal(
      resolveMirrorCategory({ tool: "call_mcp_tool", input: { serverName: "github", toolName: "get_issue" } }),
      "mcp",
    );

    assert.equal(resolveCanonicalToolName({ tool: "view_file" }), "read");
    assert.equal(resolveCanonicalToolName({ tool: "write_to_file" }), "write");
    assert.equal(resolveCanonicalToolName({ tool: "run_command" }), "bash");
    assert.equal(
      resolveCanonicalToolName({ tool: "mcp__github__list_prs" }),
      "mcp_github_list_prs",
    );

    const line = formatMirrorCallLine(
      { tool: "run_command", seat: "executor", isOrchestrator: true, input: { CommandLine: "npm test" } },
      PLAIN_THEME,
    );
    assert.ok(line.includes("[E]"));
    assert.ok(line.includes("bash"));
    assert.ok(line.includes("npm test"));
  });

  it("captures pre-write snapshots in RunRegistry and generates write/edit diffs", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agy-diff-"));
    try {
      const target = join(dir, "hello.txt");
      writeFileSync(target, "line1\nold\n", "utf8");

      const runs = new RunRegistry();
      const rec = runs.createRecording("run-1", dir, true);
      const step = rec.noteStart({
        callId: "c1",
        name: "write_to_file",
        args: { TargetFile: "hello.txt", CodeContent: "line1\nnew\n" },
        seat: "executor",
      });
      rec.noteFinish({
        callId: "c1",
        name: "write_to_file",
        args: { TargetFile: "hello.txt", CodeContent: "line1\nnew\n" },
        output: "File written successfully",
        status: "DONE",
      });

      const diff = extractMirrorEditDiff(
        { tool: "write_to_file", input: step.args },
        {
          details: {
            filePath: step.filePath,
            previousContent: step.previousContent,
            fileExistedBeforeWrite: step.fileExistedBeforeWrite,
          },
        },
        dir,
      );
      assert.equal(diff?.filePath, "hello.txt");
      assert.equal(diff?.previousContent, "line1\nold\n");
      assert.equal(diff?.content, "line1\nnew\n");
      assert.equal(diff?.fileExistedBeforeWrite, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("registers with Symbol.for('pi-fold-kit.api.v1') when loaded before or after pi-fold-kit", async () => {
    const g = globalThis as Record<symbol, unknown>;
    const apiSym = Symbol.for("pi-fold-kit.api.v1");
    const pendingSym = Symbol.for("pi-fold-kit.pending.v1");
    const prevApi = g[apiSym];
    const prevPending = g[pendingSym];

    try {
      // Case 1: pi-fold-kit loads AFTER pi-agy-bridge -> queued into pending queue
      delete g[apiSym];
      g[pendingSym] = [];
      const runs = new RunRegistry();
      const mirrorTool = createAgyMirrorTool(runs);
      const queue = g[pendingSym] as Array<{ tool: { name: string }; adapter: Record<string, unknown> }>;
      assert.equal(queue.length, 1);
      assert.equal(queue[0]?.tool.name, "agy_tool");
      assert.equal(typeof queue[0]?.adapter.resolveCategory, "function");
      assert.equal(typeof queue[0]?.adapter.resolveToolName, "function");
      assert.equal(typeof queue[0]?.adapter.getEditDiff, "function");

      // Standalone fallback renderers still work without pi-fold-kit!
      const callComp = mirrorTool.renderCall?.({ run: "r", step: 0, tool: "view_file", input: { Path: "a.ts" } }, PLAIN_THEME as never, {} as never);
      assert.ok(callComp);

      // Case 2: pi-fold-kit already loaded -> calls api.decorateTool synchronously
      let decoratedAdapter: Record<string, unknown> | undefined;
      g[apiSym] = {
        version: 1,
        decorateTool<T>(tool: T, adapter: Record<string, unknown>): T {
          decoratedAdapter = adapter;
          return tool;
        },
      };
      decorateAgyMirrorTool(mirrorTool);
      assert.ok(decoratedAdapter);
      assert.equal(
        (decoratedAdapter.resolveCategory as (a: unknown) => string)({ tool: "run_command", input: {} }),
        "bash",
      );
      assert.equal(
        (decoratedAdapter.resolveToolName as (a: unknown) => string)({ tool: "view_file", input: {} }),
        "read",
      );
    } finally {
      if (prevApi === undefined) delete g[apiSym];
      else g[apiSym] = prevApi;
      if (prevPending === undefined) delete g[pendingSym];
      else g[pendingSym] = prevPending;
    }
  });
});
