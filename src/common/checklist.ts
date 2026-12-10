import type { ChecklistItem } from "./types.ts";

function normalizeStatus(raw: unknown): ChecklistItem["status"] {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "done" || s === "completed" || s === "complete") return "done";
  if (s === "in_progress" || s === "in-progress" || s === "running" || s === "active") return "in_progress";
  return "pending";
}

export function parseChecklistSteps(args: unknown, outputText?: string): ChecklistItem[] {
  const obj = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
  const rawList = obj?.steps ?? obj?.todos ?? obj?.items;
  const out: ChecklistItem[] = [];
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const title =
        (typeof r.title === "string" && r.title.trim()) ||
        (typeof r.content === "string" && r.content.trim()) ||
        (typeof r.text === "string" && r.text.trim()) ||
        "";
      if (!title) continue;
      out.push({ title, status: normalizeStatus(r.status ?? r.state) });
    }
  }
  if (out.length === 0 && typeof outputText === "string" && outputText.trim() !== "") {
    for (const line of outputText.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:[-*]|\d+\.)?\s*\[(x|X|\s|▶|>|-)\]\s+(.+)$/);
      if (!m) continue;
      const mark = m[1]!;
      const status: ChecklistItem["status"] =
        mark === "x" || mark === "X" ? "done" : mark === "▶" || mark === ">" ? "in_progress" : "pending";
      out.push({ title: m[2]!.trim(), status });
    }
  }
  return out;
}

export function formatChecklistMarkdown(items: readonly ChecklistItem[]): string {
  return items
    .map((it) => {
      const box = it.status === "done" ? "[x]" : it.status === "in_progress" ? "[▶]" : "[ ]";
      return `- ${box} ${it.title}`;
    })
    .join("\n");
}
