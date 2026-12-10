import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { ConfigStore } from "../common/config.ts";
import { resolveEffortForModel, type CatalogModel } from "../common/model-lineup.ts";
import { findAgyBinary } from "../runtime/bin.ts";
import { runAgyCli } from "../runtime/cli-runner.ts";
import { buildAgyEnv } from "../runtime/env.ts";

export const BTW_ENTRY_TYPE = "agy-bridge/btw";

export interface BtwEntryData {
  question: string;
  answer: string;
  model: string;
  effort: string;
  durationMs: number;
  isError?: boolean;
}

export function registerBtwEntryRenderer(pi: ExtensionAPI): void {
  pi.registerEntryRenderer<BtwEntryData>(BTW_ENTRY_TYPE, (entry, { expanded }, theme) => {
    const data = entry.data ?? {
      question: "",
      answer: "",
      model: "",
      effort: "",
      durationMs: 0,
    };
    const box = new Box(1, 1, (txt) => theme.bg("customMessageBg", txt));
    const header = `${theme.fg("accent", theme.bold("/atw"))} ${theme.fg("text", data.question)} ${theme.fg("dim", `(${data.model}${data.effort ? ` · ${data.effort}` : ""}, ${(data.durationMs / 1000).toFixed(1)}s)`)}`;
    box.addChild(new Text(header, 0, 0));
    const bodyText = data.answer.trim() || "(empty)";
    if (expanded || bodyText.split("\n").length <= 14) {
      box.addChild(new Text(theme.fg(data.isError ? "error" : "toolOutput", bodyText), 0, 0));
    } else {
      const preview = bodyText.split("\n").slice(0, 12).join("\n");
      box.addChild(new Text(theme.fg("toolOutput", `${preview}\n… (Ctrl+O to expand)`), 0, 0));
    }
    return box;
  });
}

export async function runBtwSideQuestion(opts: {
  question: string;
  pi: ExtensionAPI;
  ctx: ExtensionContext;
  configStore: ConfigStore;
  getCatalog: () => readonly CatalogModel[];
}): Promise<void> {
  const { question, pi, ctx, configStore, getCatalog } = opts;
  const q = question.trim();
  if (!q) {
    ctx.ui.notify("用法: /atw <问题>（只读旁路提问，不污染主会话）", "info");
    return;
  }
  const cfg = configStore.get();
  if (!cfg.enabled || !cfg.btwEnabled) {
    ctx.ui.notify("/atw 旁路提问已在设置中关闭。", "warning");
    return;
  }
  const bin = findAgyBinary(cfg.agyBin);
  if (!bin) {
    ctx.ui.notify("未找到 agy CLI。", "error");
    return;
  }

  const catalog = getCatalog();
  const preferredModel =
    cfg.btwModel.trim() ||
    catalog.find((m) => /hydrogen/i.test(m.id))?.id ||
    catalog.find((m) => !/orchestrator/i.test(m.id))?.id ||
    "gemini-4-hydrogen";
  const catalogEntry = catalog.find((m) => m.id === preferredModel);
  const effort = resolveEffortForModel(catalogEntry, cfg.btwEffort || "medium", "medium");

  const neutralDir = cfg.auxNeutralWorkspace
    ? mkdtempSync(join(tmpdir(), "pi-agy-btw-"))
    : ctx.cwd;
  const startedAt = Date.now();
  ctx.ui.setStatus("agy-btw", `◈ /atw 正在询问 ${preferredModel}...`);

  try {
    const res = await runAgyCli({
      bin,
      cwd: neutralDir,
      env: buildAgyEnv(cfg),
      prompt: `Read-only side question (do NOT modify files):\n\n${q}`,
      model: preferredModel,
      effort,
      mode: "plan",
      disableSlashCommands: true,
      addDirs: cfg.auxNeutralWorkspace ? [ctx.cwd] : [],
      timeoutMs: Math.min(cfg.timeoutMs, 180_000),
      onEvent: () => {},
    });

    const durationMs = Date.now() - startedAt;
    const entry: BtwEntryData = {
      question: q,
      answer: res.ok ? res.response : res.error || res.response || "Request failed",
      model: preferredModel,
      effort,
      durationMs,
      ...(!res.ok ? { isError: true } : {}),
    };
    pi.appendEntry(BTW_ENTRY_TYPE, entry);
  } finally {
    ctx.ui.setStatus("agy-btw", undefined);
    if (cfg.auxNeutralWorkspace) {
      try {
        rmSync(neutralDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}
