import type { Component } from "@earendil-works/pi-tui";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  extractMirrorEditDiff,
  formatMirrorCallLine,
  resolveCanonicalToolName,
  resolveMirrorCategory,
  type SimpleTheme,
} from "./mirror-present.ts";

const FOLD_KIT_API_KEY = Symbol.for("pi-fold-kit.api.v1");
const FOLD_KIT_PENDING_KEY = Symbol.for("pi-fold-kit.pending.v1");

interface FoldKitDecorationApi {
  version: number;
  decorateTool<T>(tool: T, adapter?: Record<string, unknown>): T;
}

function getFoldKitApi(): FoldKitDecorationApi | undefined {
  const g = globalThis as Record<symbol, unknown>;
  const api = g[FOLD_KIT_API_KEY] as FoldKitDecorationApi | undefined;
  if (api && typeof api.decorateTool === "function" && api.version === 1) {
    return api;
  }
  return undefined;
}

function queuePendingDecoration(tool: unknown, adapter: Record<string, unknown>): void {
  const g = globalThis as Record<symbol, unknown>;
  const existing = g[FOLD_KIT_PENDING_KEY];
  const queue = Array.isArray(existing) ? existing : [];
  queue.push({ tool, adapter });
  g[FOLD_KIT_PENDING_KEY] = queue;
}

export function decorateAgyMirrorTool<T extends ToolDefinition>(tool: T): T {
  const adapter: Record<string, unknown> = {
    toolName: tool.name,
    kind: "generic",
    overrideExistingRenderers: false,
    resolveCategory: (args: unknown) => resolveMirrorCategory(args),
    resolveToolName: (args: unknown) => resolveCanonicalToolName(args),
    formatCallLine: (args: unknown, theme: SimpleTheme) => formatMirrorCallLine(args, theme),
    getEditDiff: (args: unknown, result: unknown, context?: { cwd?: string }) =>
      extractMirrorEditDiff(args, result, context?.cwd ?? process.cwd()),
    inlineStatusFormatter: (
      result: Record<string, unknown>,
      options: { isPartial: boolean },
      theme: SimpleTheme,
      context?: { isError?: boolean; args?: unknown },
    ): string | undefined => {
      if (options.isPartial) return theme.fg("warning", "· running");
      if (context?.isError || result.isError) return theme.fg("error", "· failed");
      const details = (result.details && typeof result.details === "object"
        ? result.details
        : {}) as Record<string, unknown>;
      if (typeof details.exitCode === "number" && details.exitCode !== 0) {
        return theme.fg("error", `· exit ${details.exitCode}`);
      }
      return undefined;
    },
  };

  try {
    const api = getFoldKitApi();
    if (api) {
      return api.decorateTool(tool, adapter);
    }
    queuePendingDecoration(tool, adapter);
  } catch {
    // Never break tool registration if decoration fails
  }
  return tool;
}

export function decorateSimpleToolForFold<T extends ToolDefinition>(
  tool: T,
  kind: "read" | "edit" | "bash" | "search" | "mcp" | "generic" = "generic",
): T {
  const adapter: Record<string, unknown> = {
    toolName: tool.name,
    kind,
    overrideExistingRenderers: false,
  };
  try {
    const api = getFoldKitApi();
    if (api) {
      return api.decorateTool(tool, adapter);
    }
    queuePendingDecoration(tool, adapter);
  } catch {
    // ignore
  }
  return tool;
}

export type FallbackTextComponentFactory = (text: string) => Component;
