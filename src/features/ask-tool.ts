import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ConfigStore } from "../common/config.ts";
import { resolveEffortForModel, type CatalogModel } from "../common/model-lineup.ts";
import { PROVIDER_ID } from "../common/types.ts";
import { decorateSimpleToolForFold } from "../provider/fold-adapter.ts";
import { findAgyBinary } from "../runtime/bin.ts";
import { runAgyCli } from "../runtime/cli-runner.ts";
import { buildAgyEnv } from "../runtime/env.ts";

const askSchema = Type.Object({
  prompt: Type.String({ description: "Prompt or task to delegate to Google Antigravity." }),
  model: Type.Optional(Type.String({ description: "Optional model slug (e.g. gemini-4-hydrogen, claude-sonnet-5-5)." })),
  effort: Type.Optional(Type.String({ description: "Optional reasoning effort (low, medium, high, xhigh)." })),
  mode: Type.Optional(Type.Union([Type.Literal("plan"), Type.Literal("accept-edits")], {
    description: "Execution mode: 'plan' (read-only, default) or 'accept-edits'.",
  })),
  conversationId: Type.Optional(Type.String({ description: "Optional agy conversation ID to continue." })),
});

export function createAgyAskTool(deps: {
  configStore: ConfigStore;
  getCatalog: () => readonly CatalogModel[];
}): ToolDefinition<typeof askSchema> {
  const cfg = deps.configStore.get();
  const def: ToolDefinition<typeof askSchema> = {
    name: "agy_ask",
    label: "Ask Antigravity",
    defaultActive: cfg.askTool,
    description: "Delegate a one-shot task or question to Google Antigravity (`agy -p`).",
    promptSnippet: "Delegate a standalone sub-task or second opinion to an Antigravity model via agy_ask",
    parameters: askSchema,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const curCfg = deps.configStore.get();
      if (ctx.model?.provider === (curCfg.providerId || PROVIDER_ID)) {
        return {
          content: [{ type: "text", text: "Recursive agy_ask delegation refused while already using Antigravity." }],
          details: {},
          isError: true,
        };
      }
      const bin = findAgyBinary(curCfg.agyBin);
      if (!bin) {
        return {
          content: [{ type: "text", text: "agy CLI not found." }],
          details: {},
          isError: true,
        };
      }

      const catalog = deps.getCatalog();
      const modelId =
        params.model?.trim() ||
        catalog.find((m) => /hydrogen/i.test(m.id))?.id ||
        "gemini-4-hydrogen";
      const catalogEntry = catalog.find((m) => m.id === modelId);
      const effort = resolveEffortForModel(catalogEntry, params.effort, curCfg.defaultEffort || "medium");

      let streamed = "";
      const started = Date.now();
      const res = await runAgyCli({
        bin,
        cwd: ctx.cwd,
        env: buildAgyEnv(curCfg),
        prompt: params.prompt,
        model: modelId,
        effort,
        mode: params.mode === "accept-edits" ? "accept-edits" : "plan",
        conversationId: params.conversationId,
        timeoutMs: curCfg.timeoutMs,
        signal,
        onEvent: (ev) => {
          if (ev.kind === "text_delta") {
            streamed += ev.delta;
            onUpdate?.({
              content: [{ type: "text", text: streamed.slice(-1200) }],
              details: { model: modelId, durationMs: Date.now() - started },
            });
          }
        },
      });

      const footer = res.conversationId ? `\n\n[conversationId: ${res.conversationId}]` : "";
      if (!res.ok) {
        return {
          content: [{ type: "text", text: `${res.error || "agy_ask failed"}${footer}` }],
          details: { model: modelId, conversationId: res.conversationId, durationMs: Date.now() - started },
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: `${res.response}${footer}` }],
        details: { model: modelId, conversationId: res.conversationId, durationMs: Date.now() - started },
      };
    },
    renderCall(args, theme, context) {
      const text = (context?.lastComponent instanceof Text ? context.lastComponent : undefined) ?? new Text("", 0, 0);
      const modelLabel = args.model ? ` [${args.model}]` : "";
      const preview = (args.prompt || "").replace(/\s+/g, " ").trim().slice(0, 60);
      text.setText(`${theme.fg("toolTitle", theme.bold("agy_ask"))}${theme.fg("accent", modelLabel)} ${theme.fg("muted", preview)}`);
      return text;
    },
    renderResult(result, options, theme) {
      const txt = (result.content ?? [])
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (options.expanded) {
        return new Text(theme.fg(result.isError ? "error" : "toolOutput", txt), 0, 0);
      }
      const lines = txt ? txt.split("\n").length : 0;
      return new Text(theme.fg(result.isError ? "error" : "muted", `↳ ${lines} lines`), 0, 0);
    },
  };
  return decorateSimpleToolForFold(def, "generic");
}
