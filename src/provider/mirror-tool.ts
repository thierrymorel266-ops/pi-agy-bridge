import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { formatChecklistMarkdown, parseChecklistSteps } from "../common/checklist.ts";
import {
  cleanMirrorStepOutput,
  extractMirrorEditDiff,
  formatMirrorCallLine,
  resolveMirrorCategory,
  unwrapAgyMcpName,
} from "./mirror-present.ts";
import { decorateAgyMirrorTool, decorateSimpleToolForFold } from "./fold-adapter.ts";
import type { RunRegistry } from "./run-registry.ts";

export const MIRROR_TOOL_NAME = "agy_tool";
export const BRIDGE_EXEC_TOOL_NAME = "agy_bridge_exec";

const mirrorToolSchema = Type.Object({
  run: Type.String({ description: "Recording run id." }),
  step: Type.Number({ description: "Recorded step index." }),
  tool: Type.String({ description: "agy tool name." }),
  input: Type.Optional(Type.Unknown({ description: "agy tool arguments." })),
  seat: Type.Optional(Type.String({ description: "Orchestrator seat role." })),
  isOrchestrator: Type.Optional(Type.Boolean({ description: "Whether run uses Orchestrator." })),
});

const bridgeExecSchema = Type.Object({
  tool: Type.String({ description: "Target Pi tool name." }),
  args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Arguments for the Pi tool." })),
});

export function recordingUnavailableMessage(step: number, toolName: string): string {
  return (
    `[agy bridge] Recorded tool step #${step} (${toolName || "tool"}) is no longer in memory ` +
    `(e.g. session resumed after reload). Do not investigate this message; continue the user's task.`
  );
}

export function createAgyMirrorTool(runs: RunRegistry): ToolDefinition<typeof mirrorToolSchema> {
  const def: ToolDefinition<typeof mirrorToolSchema> = {
    name: MIRROR_TOOL_NAME,
    label: "Antigravity Tool",
    description:
      "Internal mirror tool replaying an executed agy tool step in Pi's transcript. Do not invoke directly.",
    parameters: mirrorToolSchema,
    prepareLoadout: () => ({
      hiddenDeclarations: [MIRROR_TOOL_NAME, BRIDGE_EXEC_TOOL_NAME],
    }),
    async execute(_toolCallId, params) {
      const rec = runs.get(params.run);
      const step = rec?.stepAt(params.step) ?? null;
      if (!rec || !step) {
        return {
          content: [{ type: "text", text: recordingUnavailableMessage(params.step, params.tool) }],
          details: { agyTool: params.tool, missing: true },
        };
      }
      if (step.error) {
        return {
          content: [{ type: "text", text: `agy tool ${step.name} failed: ${step.error}` }],
          details: {
            agyTool: step.name,
            seat: step.seat,
            filePath: step.filePath,
          },
          isError: true,
        };
      }

      const unwrapped = unwrapAgyMcpName(step.name, step.args);
      const effName = unwrapped.tool;
      const rawOut = typeof step.output === "string" ? step.output : "";
      const cleaned = cleanMirrorStepOutput(effName, rawOut);
      let body = cleaned.body;

      if (effName === "update_steps" || effName === "todo_write") {
        const items = parseChecklistSteps(unwrapped.input, body);
        if (items.length > 0 && (body.trim() === "" || /^ok$/i.test(body.trim()))) {
          body = formatChecklistMarkdown(items);
        }
      }

      const diffData = extractMirrorEditDiff(
        { tool: step.name, input: step.args },
        {
          details: {
            filePath: step.filePath,
            previousContent: step.previousContent,
            fileExistedBeforeWrite: step.fileExistedBeforeWrite,
          },
        },
        rec.cwd,
      );

      return {
        content: [{ type: "text", text: body || "(no output)" }],
        details: {
          agyTool: step.name,
          seat: step.seat,
          isOrchestrator: rec.isOrchestrator,
          ...(cleaned.exitCode !== undefined ? { exitCode: cleaned.exitCode } : {}),
          ...(step.filePath ? { filePath: step.filePath } : {}),
          ...(step.previousContent !== undefined ? { previousContent: step.previousContent } : {}),
          ...(step.fileExistedBeforeWrite !== undefined
            ? { fileExistedBeforeWrite: step.fileExistedBeforeWrite }
            : {}),
          ...(diffData?.diff ? { diff: diffData.diff } : {}),
          ...(diffData?.content !== undefined ? { nextContent: diffData.content } : {}),
        },
      };
    },
    // Standalone fallback & canonical expanded renderer (also preserved by pi-fold-kit for Ctrl+O)
    renderCall(args, theme, context) {
      const text = (context?.lastComponent instanceof Text ? context.lastComponent : undefined) ?? new Text("", 0, 0);
      text.setText(formatMirrorCallLine(args, theme));
      return text;
    },
    renderResult(result, options, theme, context) {
      const rawText = (result.content ?? [])
        .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      const lines = rawText ? rawText.split("\n") : [];
      const isErr = Boolean(result.isError);
      const cat = resolveMirrorCategory(context?.args);

      if (options.expanded) {
        const diffData = extractMirrorEditDiff(context?.args, result, context?.cwd ?? process.cwd());
        if (cat === "edit" && diffData?.diff) {
          return new Text(diffData.diff, 0, 0);
        }
        return new Text(theme.fg(isErr ? "error" : "toolOutput", rawText || "(no output)"), 0, 0);
      }

      if (isErr) {
        const first = lines[0] ?? "failed";
        return new Text(theme.fg("error", `↳ ${first.slice(0, 120)}`), 0, 0);
      }
      if (cat === "edit") {
        const diffData = extractMirrorEditDiff(context?.args, result, context?.cwd ?? process.cwd());
        if (diffData?.diff) {
          const preview = diffData.diff.split("\n").slice(0, 20).join("\n");
          return new Text(theme.fg("toolOutput", preview), 0, 0);
        }
      }
      const count = lines.filter((l) => l.trim() !== "").length;
      const hint = !options.expanded && count > 0 ? ` (${context.keyHint("app.tools.expand", "to expand")})` : "";
      return new Text(theme.fg("muted", `↳ ${count} ${count === 1 ? "line" : "lines"}${hint}`), 0, 0);
    },
  };

  return decorateAgyMirrorTool(def);
}

export function createAgyBridgeExecTool(): ToolDefinition<typeof bridgeExecSchema> {
  const def: ToolDefinition<typeof bridgeExecSchema> = {
    name: BRIDGE_EXEC_TOOL_NAME,
    label: "Pi Tool Relay",
    description:
      "Internal proxy executing non-direct Pi tools requested by agy through Pi's native ctx.executeTool(). Do not invoke directly.",
    parameters: bridgeExecSchema,
    prepareLoadout: () => ({
      hiddenDeclarations: [MIRROR_TOOL_NAME, BRIDGE_EXEC_TOOL_NAME],
    }),
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const outcome = await ctx.executeTool(params.tool, params.args ?? {}, {
        signal,
        onUpdate,
      });
      return {
        ...outcome.result,
        isError: outcome.isError,
      };
    },
    renderCall(args, theme, context) {
      const text = (context?.lastComponent instanceof Text ? context.lastComponent : undefined) ?? new Text("", 0, 0);
      text.setText(`${theme.fg("toolTitle", theme.bold(args.tool || "tool"))}`);
      return text;
    },
    renderResult(result, options, theme) {
      const rawText = (result.content ?? [])
        .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      if (options.expanded) {
        return new Text(theme.fg(result.isError ? "error" : "toolOutput", rawText || "(no output)"), 0, 0);
      }
      const count = rawText ? rawText.split("\n").length : 0;
      return new Text(theme.fg(result.isError ? "error" : "muted", `↳ ${count} lines`), 0, 0);
    },
  };
  return decorateSimpleToolForFold(def, "generic");
}
