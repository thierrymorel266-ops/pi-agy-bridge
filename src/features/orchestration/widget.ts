import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { PiAgyConfig } from "../../common/config.ts";
import { isOrchestratorModel } from "../../common/orchestrator.ts";
import { PROVIDER_ID } from "../../common/types.ts";
import type { OrchestrationHub, OrchestrationSnapshot } from "./ledger.ts";

export const ORCHESTRATION_WIDGET_KEY = "agy-orchestration";

function formatCompactTokens(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function shouldShowOrchestrationWidget(
  ctx: ExtensionContext,
  cfg: Pick<PiAgyConfig, "enabled" | "showOrchestration" | "orchestrationWidget"> & { providerId?: string },
  snap: OrchestrationSnapshot | null,
): boolean {
  if (!cfg.enabled || !cfg.showOrchestration || !cfg.orchestrationWidget) return false;
  const ownProviderId = cfg.providerId || PROVIDER_ID;
  if (ctx.model?.provider === ownProviderId && isOrchestratorModel(ctx.model.id)) return true;
  if (snap && snap.isOrchestrator && (snap.live || snap.seats.length >= 2 || snap.steps.length > 0)) {
    return true;
  }
  return false;
}

export function formatOrchestrationSummaryLine(
  snap: OrchestrationSnapshot | null,
  theme: { fg(color: string, text: string): string; bold(text: string): string },
  modelName = "Orchestrator",
  shortcutHint = "/agy orch",
): string {
  const hintLabel = shortcutHint.trim() ? `${shortcutHint.trim()} 详情` : "/agy orch 详情";
  const dot = snap?.live ? theme.fg("success", "●") : theme.fg("dim", "○");
  const header = `${dot} ${theme.fg("accent", theme.bold(modelName))}`;
  if (!snap) {
    return `${header} ${theme.fg("dim", "· awaiting turn")}  ${theme.fg("muted", hintLabel)}`;
  }

  const planner = snap.seats.find((s) => s.role === "planner");
  const executor = snap.seats.find((s) => s.role === "executor");
  const seatParts: string[] = [];
  if (planner) seatParts.push(theme.fg("accent", `[P: ${planner.short} ${planner.calls}×]`));
  if (executor) seatParts.push(theme.fg("success", `[E: ${executor.short} ${executor.calls}×]`));
  const seatSummary = seatParts.length > 0 ? seatParts.join(" → ") : theme.fg("muted", "单席位准备中");

  const doneTodos = snap.todos.filter((t) => t.state === "done").length;
  const todoPart = snap.todos.length > 0 ? ` · Todo ${doneTodos}/${snap.todos.length}` : "";
  const activeSubs = snap.subagents.filter((s) => s.running).length;
  const subPart = activeSubs > 0 ? ` · Sub ${activeSubs}` : "";

  const used = snap.context.used;
  const size = snap.context.size;
  let ctxPart = "";
  if (used !== undefined && size && size > 0) {
    const pct = Math.min(100, Math.round((used / size) * 100));
    ctxPart = ` · ${formatCompactTokens(used)}/${formatCompactTokens(size)} (${pct}%)`;
  }

  const stepsPart = snap.steps.length > 0 ? ` · Steps ${snap.steps.length}` : "";
  return `${header} · ${seatSummary}${stepsPart}${todoPart}${subPart}${ctxPart}  ${theme.fg("dim", hintLabel)}`;
}

export function syncOrchestrationWidget(
  ctx: ExtensionContext | undefined,
  cfg: Pick<PiAgyConfig, "enabled" | "showOrchestration" | "orchestrationWidget"> & {
    providerId?: string;
    orchestrationShortcut?: string;
  },
  hub: OrchestrationHub,
  sessionKey: string,
): void {
  if (!ctx || !ctx.hasUI) return;
  const snap = hub.snapshot(sessionKey);
  if (!shouldShowOrchestrationWidget(ctx, cfg, snap)) {
    ctx.ui.setWidget(ORCHESTRATION_WIDGET_KEY, undefined);
    return;
  }
  const modelLabel = ctx.model?.name || snap?.orchestratorModel || "Orchestrator";
  const hint = cfg.orchestrationShortcut?.trim() || "/agy orch";
  ctx.ui.setWidget(ORCHESTRATION_WIDGET_KEY, (_tui, theme) => ({
    render(width: number): string[] {
      const text = formatOrchestrationSummaryLine(snap, theme, modelLabel, hint);
      return [truncateToWidth(text, width)];
    },
    invalidate() {},
  }));
}
