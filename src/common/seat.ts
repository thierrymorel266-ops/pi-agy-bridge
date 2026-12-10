import type { SeatRole } from "./types.ts";

const PLANNER_PATTERNS = [/neon/i, /carbon/i, /argon/i, /opus/i, /planner/i];
const EXECUTOR_PATTERNS = [/hydrogen/i, /sonnet/i, /flash/i, /executor/i];

/** Infer which Orchestrator seat a model ID belongs to. */
export function seatForModel(modelId?: string): SeatRole {
  const norm = (modelId ?? "").trim().toLowerCase();
  if (!norm) return "unknown";
  if (PLANNER_PATTERNS.some((re) => re.test(norm))) return "planner";
  if (EXECUTOR_PATTERNS.some((re) => re.test(norm))) return "executor";
  return "unknown";
}

/** Produce a compact chip-friendly model name (`gemini-4-hydrogen-high` -> `hydrogen · high`). */
export function shortModelName(modelId?: string): string {
  const clean = (modelId ?? "").trim().replace(/^agy\//i, "").replace(/^antigravity\//i, "");
  if (!clean) return "—";
  const m = clean.match(/^(?:gemini-(?:\d+(?:\.\d+)?-)?|claude-)(.+)$/i);
  const tail = m ? m[1]! : clean;
  const parts = tail.split("-");
  const efforts = new Set(["low", "medium", "high", "xhigh", "max", "minimal"]);
  const last = parts[parts.length - 1]?.toLowerCase() ?? "";
  if (parts.length >= 2 && efforts.has(last)) {
    return `${parts.slice(0, -1).join("-")} · ${last}`;
  }
  return tail;
}
