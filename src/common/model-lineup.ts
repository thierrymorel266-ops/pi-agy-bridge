import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { CUSTOM_API_ID, type EffortLevel } from "./types.ts";
import type { PiAgyConfig } from "./config.ts";
import { isOrchestratorModel } from "./orchestrator.ts";

export interface CatalogModel {
  id: string;
  name: string;
  efforts: string[];
  contextWindow: number;
  maxTokens: number;
  rawSlugs?: string[];
}

const KNOWN_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const FIXED_SUFFIX_MODELS = new Set(["gpt-oss-120b-medium"]);
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

export const DEFAULT_FALLBACK_MODELS: readonly CatalogModel[] = [
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    efforts: ["low", "medium", "high", "xhigh"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    efforts: ["low", "medium", "high"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    efforts: ["low", "medium", "high", "xhigh"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "gemini-pro-orchestrator-neon",
    name: "Orchestrator (Neon)",
    efforts: [],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "gemini-pro-orchestrator",
    name: "Orchestrator (Carbon)",
    efforts: [],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "gemini-pro-orchestrator-argon",
    name: "Orchestrator (Argon)",
    efforts: [],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    efforts: ["low", "medium", "high"],
    contextWindow: 200_000,
    maxTokens: 64_000,
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    efforts: ["low", "medium", "high"],
    contextWindow: 200_000,
    maxTokens: 64_000,
  },
];

export function splitEffortSuffix(slug: string): { base: string; effort?: string } {
  const clean = slug.trim().toLowerCase();
  if (!clean || FIXED_SUFFIX_MODELS.has(clean) || isOrchestratorModel(clean)) {
    return { base: clean };
  }
  const idx = clean.lastIndexOf("-");
  if (idx <= 0) return { base: clean };
  const suffix = clean.slice(idx + 1);
  if (KNOWN_EFFORTS.has(suffix)) {
    return { base: clean.slice(0, idx), effort: suffix };
  }
  return { base: clean };
}

function defaultContextWindowFor(id: string): number {
  return /claude/i.test(id) ? 200_000 : 1_048_576;
}

function defaultMaxTokensFor(id: string): number {
  return /claude/i.test(id) ? 64_000 : 65_536;
}

function stripEffortFromDisplayName(label: string, effort?: string): string {
  if (!effort) return label;
  return label
    .replace(new RegExp(`\\s*\\(${effort}\\)\\s*$`, "i"), "")
    .replace(new RegExp(`\\s+${effort}\\s*$`, "i"), "")
    .trim();
}

function sortEfforts(efforts: Iterable<string>): string[] {
  const unique = Array.from(new Set(Array.from(efforts).map((e) => e.toLowerCase())));
  return unique.sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a);
    const ib = EFFORT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/**
 * Parse `agy models` stdout into folded base models with supported efforts.
 * Handles both tab-separated and multi-space two-column output.
 */
export function parseAgyModelsOutput(stdout: string): CatalogModel[] {
  const byId = new Map<string, { name: string; efforts: Set<string>; rawSlugs: string[] }>();
  const order: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^model/i.test(line) || /^[-=]+$/.test(line)) {
      continue;
    }
    const match = line.match(/^([a-z0-9][a-z0-9._:-]*)(?:\s{2,}|\t+)(.+)$/i);
    if (!match) continue;
    const rawSlug = match[1]!.trim();
    const rawLabel = match[2]!.trim();
    const split = splitEffortSuffix(rawSlug);
    const baseId = split.base;
    let entry = byId.get(baseId);
    if (!entry) {
      entry = {
        name: stripEffortFromDisplayName(rawLabel, split.effort) || baseId,
        efforts: new Set<string>(),
        rawSlugs: [],
      };
      byId.set(baseId, entry);
      order.push(baseId);
    } else if (!split.effort && rawLabel) {
      entry.name = rawLabel;
    }
    if (split.effort) {
      entry.efforts.add(split.effort);
    }
    entry.rawSlugs.push(rawSlug);
  }

  return order.map((id) => {
    const entry = byId.get(id)!;
    return {
      id,
      name: entry.name,
      efforts: isOrchestratorModel(id) ? [] : sortEfforts(entry.efforts),
      contextWindow: defaultContextWindowFor(id),
      maxTokens: defaultMaxTokensFor(id),
      rawSlugs: entry.rawSlugs,
    };
  });
}

export function modelMatchesPattern(pattern: string, modelId: string): boolean {
  const p = pattern.trim().toLowerCase();
  const id = modelId.trim().toLowerCase();
  if (!p) return false;
  if (p === id) return true;
  if (p.endsWith("*")) return id.startsWith(p.slice(0, -1));
  return false;
}

export function filterVisibleCatalog(
  catalog: readonly CatalogModel[],
  config: Pick<PiAgyConfig, "showOrchestration" | "selectedModels" | "hiddenModels">,
): CatalogModel[] {
  const selected = (config.selectedModels ?? []).map((s) => s.trim()).filter(Boolean);
  const hidden = (config.hiddenModels ?? []).map((s) => s.trim()).filter(Boolean);

  return catalog.filter((m) => {
    if (!config.showOrchestration && isOrchestratorModel(m.id)) return false;
    if (selected.length > 0 && !selected.some((pat) => modelMatchesPattern(pat, m.id))) {
      return false;
    }
    if (hidden.some((pat) => modelMatchesPattern(pat, m.id))) {
      return false;
    }
    return true;
  });
}

export type PiThinkingLevelMap = {
  off?: string | null;
  minimal?: string | null;
  low?: string | null;
  medium?: string | null;
  high?: string | null;
  xhigh?: string | null;
  max?: string | null;
};

/**
 * Build exact Pi `thinkingLevelMap` so `Shift+Tab` only cycles levels this agy model supports.
 */
export function toPiThinkingLevelMap(efforts: readonly string[]): PiThinkingLevelMap {
  const set = new Set(efforts.map((e) => e.toLowerCase()));
  return {
    off: set.has("none") ? "none" : null,
    minimal: set.has("minimal") ? "minimal" : null,
    low: set.has("low") ? "low" : null,
    medium: set.has("medium") ? "medium" : null,
    high: set.has("high") ? "high" : null,
    xhigh: set.has("xhigh") ? "xhigh" : null,
    max: set.has("max") ? "max" : null,
  };
}

/** Resolve the closest supported agy effort for a Pi reasoning level. */
export function resolveEffortForModel(
  model: Pick<CatalogModel, "id" | "efforts"> | undefined,
  requestedPiReasoning: string | undefined,
  fallbackEffort: string,
  effortUnsupported: ReadonlySet<string> = new Set(),
): EffortLevel | "" {
  if (!model || isOrchestratorModel(model.id) || model.efforts.length === 0) {
    return "";
  }
  if (effortUnsupported.has(model.id.toLowerCase())) {
    return "";
  }
  const supported = new Set(model.efforts.map((e) => e.toLowerCase()));
  const req = (requestedPiReasoning ?? "").trim().toLowerCase();
  if (req === "off" || req === "none") {
    if (supported.has("none")) return "none";
    return "";
  }
  if (req && supported.has(req)) {
    return req as EffortLevel;
  }
  // Nearest match if requested level isn't directly supported
  if (req) {
    const idx = EFFORT_ORDER.indexOf(req);
    if (idx !== -1) {
      for (let d = 1; d < EFFORT_ORDER.length; d++) {
        const up = EFFORT_ORDER[idx + d];
        if (up && supported.has(up)) return up as EffortLevel;
        const down = EFFORT_ORDER[idx - d];
        if (down && supported.has(down)) return down as EffortLevel;
      }
    }
  }
  const fb = fallbackEffort.trim().toLowerCase();
  if (fb && supported.has(fb)) return fb as EffortLevel;
  if (supported.has("high")) return "high";
  if (supported.has("medium")) return "medium";
  return (model.efforts[0] as EffortLevel | undefined) ?? "";
}

export function projectCatalogToPiModels(
  catalog: readonly CatalogModel[],
  config: Pick<PiAgyConfig, "showOrchestration" | "selectedModels" | "hiddenModels">,
  effortUnsupported: ReadonlySet<string> = new Set(),
): ProviderModelConfig[] {
  const visible = filterVisibleCatalog(catalog, config);
  return visible.map((model) => {
    const isOrch = isOrchestratorModel(model.id);
    const isUnsupported = effortUnsupported.has(model.id.toLowerCase());
    const hasReasoning = !isOrch && !isUnsupported && model.efforts.length > 0;
    return {
      type: "chat",
      id: model.id,
      name: model.name,
      api: CUSTOM_API_ID,
      reasoning: hasReasoning,
      ...(hasReasoning ? { thinkingLevelMap: toPiThinkingLevelMap(model.efforts) } : {}),
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    };
  });
}
