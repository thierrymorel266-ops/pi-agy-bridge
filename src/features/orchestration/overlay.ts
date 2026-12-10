import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { OrchestrationHub, OrchestrationSnapshot } from "./ledger.ts";

type OverlayTab = 0 | 1 | 2 | 3;

const TAB_TITLES = ["1 席位与用量", "2 计划", "3 待办与步骤", "4 子代理与后台"] as const;

function fmtTokens(n: number | undefined): string {
  if (n === undefined) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

function buildTabLines(
  snap: OrchestrationSnapshot | null,
  tab: OverlayTab,
  innerWidth: number,
  theme: { fg(c: string, t: string): string; bold(t: string): string },
): string[] {
  if (!snap) {
    return [
      theme.fg("muted", "当前会话还没有 Orchestrator 编排数据。"),
      theme.fg("dim", "切换到 Antigravity Orchestrator 模型发起对话后，这里将实时显示："),
      theme.fg("dim", "  • Planner / Executor 双席位切换与 Token 用量"),
      theme.fg("dim", "  • Planner 规划文本与检查清单进度"),
      theme.fg("dim", "  • 工具步骤流、子代理与后台日志"),
    ];
  }

  const lines: string[] = [];
  if (tab === 0) {
    lines.push(theme.fg("accent", theme.bold("席位统计 (Seats)")));
    if (snap.seats.length === 0) {
      lines.push(theme.fg("muted", "  尚未记录到席位响应（或当前为单模型会话）。"));
    } else {
      for (const s of snap.seats) {
        const badge =
          s.role === "planner"
            ? theme.fg("accent", "[planner]")
            : s.role === "executor"
              ? theme.fg("success", "[executor]")
              : theme.fg("muted", "[seat]");
        lines.push(
          `  ${badge} ${theme.bold(s.short)}  (${s.calls}×)  ctx=${fmtTokens(s.contextTokens)}  cache=${fmtTokens(s.cacheReadTokens)}  ↑${fmtTokens(s.inputTokens)} ↓${fmtTokens(s.outputTokens)}`,
        );
      }
    }
    lines.push("");
    lines.push(theme.fg("accent", theme.bold("1M 上下文窗口 (Context)")));
    if (snap.context.used !== undefined && snap.context.size) {
      const pct = Math.min(100, Math.round((snap.context.used / snap.context.size) * 100));
      const barWidth = Math.max(12, Math.min(40, innerWidth - 28));
      const filled = Math.round((pct / 100) * barWidth);
      const bar = "█".repeat(filled) + "░".repeat(Math.max(0, barWidth - filled));
      lines.push(`  ${theme.fg("accent", bar)} ${pct}% (${fmtTokens(snap.context.used)} / ${fmtTokens(snap.context.size)})`);
    } else {
      lines.push(theme.fg("muted", "  等待 usage_update 数据…"));
    }
    return lines;
  }

  if (tab === 1) {
    lines.push(theme.fg("accent", theme.bold("Planner 计划")));
    if (!snap.plan) {
      lines.push(theme.fg("muted", "  本轮尚未输出结构化计划。"));
      return lines;
    }
    for (const raw of snap.plan.text.split("\n")) {
      lines.push(...wrapTextWithAnsi(raw, innerWidth));
    }
    return lines;
  }

  if (tab === 2) {
    lines.push(theme.fg("accent", theme.bold(`待办清单 (${snap.todos.filter((t) => t.state === "done").length}/${snap.todos.length})`)));
    if (snap.todos.length === 0) {
      lines.push(theme.fg("muted", "  暂无待办条目。"));
    } else {
      for (const t of snap.todos) {
        const icon =
          t.state === "done"
            ? theme.fg("success", "✓")
            : t.state === "in_progress"
              ? theme.fg("accent", "▶")
              : theme.fg("dim", "○");
        lines.push(`  ${icon} ${t.text}`);
      }
    }
    lines.push("");
    lines.push(theme.fg("accent", theme.bold(`步骤流 (最近 ${snap.steps.length} 条)`)));
    if (snap.steps.length === 0) {
      lines.push(theme.fg("muted", "  暂无步骤记录。"));
    } else {
      for (const st of snap.steps) {
        const seatTag =
          st.seat === "planner"
            ? theme.fg("accent", "[P]")
            : st.seat === "executor"
              ? theme.fg("success", "[E]")
              : theme.fg("dim", "[·]");
        const statusTag =
          st.state === "ACTIVE"
            ? theme.fg("warning", "●")
            : st.state === "ERROR" || st.state === "CANCELED"
              ? theme.fg("error", "✗")
              : theme.fg("success", "✓");
        lines.push(`  ${statusTag} ${seatTag} ${st.brief}`);
      }
    }
    return lines;
  }

  lines.push(theme.fg("accent", theme.bold(`子代理 (${snap.subagents.length})`)));
  if (snap.subagents.length === 0) {
    lines.push(theme.fg("muted", "  暂无子代理活动。"));
  } else {
    for (const sub of snap.subagents) {
      const icon = sub.running ? theme.fg("warning", "●") : theme.fg("success", "✓");
      lines.push(`  ${icon} ${theme.bold(sub.role)} (${sub.typeName}) — ${sub.lastAction}`);
    }
  }
  lines.push("");
  lines.push(theme.fg("accent", theme.bold(`后台任务日志 (${snap.background.length})`)));
  if (snap.background.length === 0) {
    lines.push(theme.fg("muted", "  暂无后台任务日志。"));
  } else {
    for (const bg of snap.background) {
      lines.push(`  ${theme.bold(bg.taskId)} (${bg.lines.length} lines${bg.skipped > 0 ? `, skipped ${bg.skipped}` : ""})`);
      for (const l of bg.lines.slice(-10)) {
        lines.push(`    ${theme.fg("dim", l)}`);
      }
    }
  }
  return lines;
}

export async function openOrchestrationOverlay(opts: {
  ctx: ExtensionContext;
  hub: OrchestrationHub;
  sessionKey: string;
  onOpenBrowser: () => Promise<void> | void;
}): Promise<void> {
  const { ctx, hub, sessionKey, onOpenBrowser } = opts;
  if (!ctx.hasUI) return;

  await ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => {
      let tab: OverlayTab = 0;
      let scroll = 0;
      let unsub: (() => void) | null = null;
      let snap = hub.snapshot(sessionKey);

      unsub = hub.subscribe((next) => {
        if (next.session === (sessionKey || next.session)) {
          snap = next;
          tui.requestRender();
        }
      });

      const close = () => {
        unsub?.();
        unsub = null;
        done();
      };

      return {
        render(width: number): string[] {
          const boxWidth = Math.max(44, width);
          const innerWidth = Math.max(36, boxWidth - 4);
          const maxBodyRows = Math.max(10, Math.floor((tui.terminal?.rows ?? 36) * 0.65));

          const tabBar = TAB_TITLES.map((title, idx) =>
            idx === tab ? theme.fg("accent", theme.bold(`[${title}]`)) : theme.fg("muted", ` ${title} `),
          ).join(" ");

          const allLines = buildTabLines(snap, tab, innerWidth, theme);
          const maxScroll = Math.max(0, allLines.length - maxBodyRows);
          if (scroll > maxScroll) scroll = maxScroll;
          const visible = allLines.slice(scroll, scroll + maxBodyRows);
          while (visible.length < Math.min(maxBodyRows, Math.max(8, allLines.length))) {
            visible.push("");
          }

          const border = (s: string) => theme.fg("border", s);
          const padLine = (content: string) => {
            const clamped = truncateToWidth(content, innerWidth);
            const vw = visibleWidth(clamped);
            return `${border("│")} ${clamped}${" ".repeat(Math.max(0, innerWidth - vw))} ${border("│")}`;
          };

          const liveStr = snap?.live ? theme.fg("success", "● LIVE") : theme.fg("dim", "○ IDLE");
          const titleLine = `${theme.fg("accent", theme.bold("◈ Orchestrator 编排视图"))}  ${liveStr}`;
          const footerLine = theme.fg(
            "dim",
            `1-4/Tab 切页 · ↑↓ 滚动 · w 浏览器大屏 · Esc/q 关闭${maxScroll > 0 ? ` (${scroll + 1}-${Math.min(allLines.length, scroll + maxBodyRows)}/${allLines.length})` : ""}`,
          );

          const top = border(`┌${"─".repeat(boxWidth - 2)}┐`);
          const mid = border(`├${"─".repeat(boxWidth - 2)}┤`);
          const bot = border(`└${"─".repeat(boxWidth - 2)}┘`);

          return [
            top,
            padLine(titleLine),
            padLine(tabBar),
            mid,
            ...visible.map(padLine),
            mid,
            padLine(footerLine),
            bot,
          ];
        },
        handleInput(data: string): void {
          if (keybindings.matches(data, "tui.select.cancel") || data === "q" || data === "Q") {
            close();
            return;
          }
          if (data === "w" || data === "W") {
            close();
            void onOpenBrowser();
            return;
          }
          if (data === "1" || data === "2" || data === "3" || data === "4") {
            tab = (Number(data) - 1) as OverlayTab;
            scroll = 0;
            tui.requestRender();
            return;
          }
          if (matchesKey(data, "tab") || matchesKey(data, "right")) {
            tab = ((tab + 1) % 4) as OverlayTab;
            scroll = 0;
            tui.requestRender();
            return;
          }
          if (matchesKey(data, "shift+tab") || matchesKey(data, "left")) {
            tab = ((tab + 3) % 4) as OverlayTab;
            scroll = 0;
            tui.requestRender();
            return;
          }
          if (keybindings.matches(data, "tui.select.up") || data === "k") {
            scroll = Math.max(0, scroll - 1);
            tui.requestRender();
            return;
          }
          if (keybindings.matches(data, "tui.select.down") || data === "j") {
            scroll += 1;
            tui.requestRender();
            return;
          }
          if (matchesKey(data, "pageUp") || keybindings.matches(data, "tui.select.pageUp")) {
            scroll = Math.max(0, scroll - 10);
            tui.requestRender();
            return;
          }
          if (matchesKey(data, "pageDown") || keybindings.matches(data, "tui.select.pageDown")) {
            scroll += 10;
            tui.requestRender();
            return;
          }
        },
        invalidate() {},
      };
    },
    {
      overlay: true,
      overlayOptions: {
        anchor: "center",
        width: "90%",
        maxHeight: "82%",
      },
    },
  );
}
