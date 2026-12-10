import { DEFAULT_FALLBACK_MODELS, splitEffortSuffix } from "./model-lineup.ts";

export interface OrchestratorRoleConfig {
  orchestratorPlannerModel?: string;
  orchestratorPlannerEffort?: string;
  orchestratorExecutorModel?: string;
  orchestratorExecutorEffort?: string;
}

export interface OrchestratorSettingsPayload {
  planner?: string;
  executor?: string;
}

export type OrchestratorRole = "planner" | "executor";

/**
 * Model IDs accepted by `agy` for each Orchestrator seat (verified against agy 1.5.x).
 */
export const ORCHESTRATOR_ROLE_MODELS: Readonly<Record<OrchestratorRole, readonly string[]>> = {
  planner: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "claude-opus-5-5"],
  executor: ["gemini-4-hydrogen", "claude-sonnet-5-5"],
};

export function normalizeOrchestratorRoleModelId(modelId: string): string {
  const normalized = modelId
    .trim()
    .toLowerCase()
    .replace(/^agy\//, "")
    .replace(/^antigravity\//, "")
    .replace(/@default$/, "");
  if (normalized === "") return "";
  return splitEffortSuffix(normalized).base;
}

export function isOrchestratorRoleModel(role: OrchestratorRole, modelId: string | undefined): boolean {
  if (typeof modelId !== "string") return false;
  const base = normalizeOrchestratorRoleModelId(modelId);
  return base !== "" && ORCHESTRATOR_ROLE_MODELS[role].includes(base);
}

export function isOrchestratorModel(modelId?: string): boolean {
  if (typeof modelId !== "string") return false;
  const normalized = modelId
    .trim()
    .toLowerCase()
    .replace(/^agy\//, "")
    .replace(/^antigravity\//, "");
  return normalized.startsWith("gemini-pro-orchestrator");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveOrchestratorRoleSlug(
  model: string | undefined,
  effort: string | undefined,
  supportedEfforts?: readonly string[] | null,
): string | undefined {
  const trimmedModel = (model ?? "").trim();
  if (trimmedModel === "") return undefined;

  const cleanEffort = (effort ?? "").trim().toLowerCase();
  const knownEfforts =
    supportedEfforts === undefined || supportedEfforts === null
      ? undefined
      : supportedEfforts.map((e) => e.trim().toLowerCase()).filter(Boolean);

  if (cleanEffort === "") return trimmedModel;

  if (supportedEfforts !== undefined) {
    if (!knownEfforts || knownEfforts.length === 0) return trimmedModel;
    if (!knownEfforts.includes(cleanEffort)) return trimmedModel;
    const split = splitEffortSuffix(trimmedModel);
    const base =
      split.effort !== undefined && knownEfforts.includes(split.effort)
        ? split.base
        : trimmedModel;
    return `${base}-${cleanEffort}`;
  }

  if (trimmedModel.toLowerCase() === "gpt-oss-120b-medium") return trimmedModel;
  const split = splitEffortSuffix(trimmedModel);
  const base = split.effort !== undefined ? split.base : trimmedModel;
  return `${base}-${cleanEffort}`;
}

function defaultEffortsForModel(modelId: string): readonly string[] | undefined {
  const clean = modelId.trim().toLowerCase().replace(/^agy\//, "").replace(/^antigravity\//, "");
  if (clean === "") return undefined;
  const direct = DEFAULT_FALLBACK_MODELS.find((m) => m.id.toLowerCase() === clean);
  if (direct) return direct.efforts;
  const split = splitEffortSuffix(clean);
  if (split.effort !== undefined) {
    const byBase = DEFAULT_FALLBACK_MODELS.find((m) => m.id.toLowerCase() === split.base);
    if (byBase) return byBase.efforts;
  }
  return undefined;
}

export function buildOrchestratorSettingsObject(
  cfg: OrchestratorRoleConfig,
  effortsForModel: (modelId: string) => readonly string[] | null | undefined = defaultEffortsForModel,
): OrchestratorSettingsPayload | undefined {
  const plannerModel = cfg.orchestratorPlannerModel ?? "";
  const executorModel = cfg.orchestratorExecutorModel ?? "";
  const planner = resolveOrchestratorRoleSlug(
    plannerModel,
    cfg.orchestratorPlannerEffort,
    effortsForModel(plannerModel),
  );
  const executor = resolveOrchestratorRoleSlug(
    executorModel,
    cfg.orchestratorExecutorEffort,
    effortsForModel(executorModel),
  );
  if (planner === undefined && executor === undefined) return undefined;
  return {
    ...(planner !== undefined ? { planner } : {}),
    ...(executor !== undefined ? { executor } : {}),
  };
}

function parseSettingsObject(
  raw: string,
  readFile?: (filePath: string) => string,
): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  let jsonText = trimmed;
  if (!trimmed.startsWith("{")) {
    if (!readFile) return undefined;
    try {
      jsonText = readFile(trimmed);
    } catch {
      return undefined;
    }
  }
  try {
    const parsed = JSON.parse(jsonText);
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function mergeAgySettingsPatch(
  baseSettings: string | undefined,
  patch: Record<string, unknown> | undefined,
  readFile?: (filePath: string) => string,
): string | undefined {
  const trimmedBase = baseSettings?.trim() ?? "";
  const entries = patch ? Object.entries(patch).filter(([, v]) => v !== undefined) : [];
  if (entries.length === 0) return trimmedBase !== "" ? trimmedBase : undefined;
  const baseObj = trimmedBase === "" ? undefined : parseSettingsObject(trimmedBase, readFile);
  const merged: Record<string, unknown> = baseObj ? { ...baseObj } : {};
  for (const [k, v] of entries) {
    if (k === "orchestrator" && isPlainObject(v) && isPlainObject(merged.orchestrator)) {
      merged.orchestrator = { ...merged.orchestrator, ...v };
    } else {
      merged[k] = v;
    }
  }
  return JSON.stringify(merged);
}

export function mergeOrchestratorIntoAgySettings(
  baseSettings: string | undefined,
  orchestrator: OrchestratorSettingsPayload | undefined,
  readFile?: (filePath: string) => string,
): string | undefined {
  if (!orchestrator || (orchestrator.planner === undefined && orchestrator.executor === undefined)) {
    const trimmedBase = baseSettings?.trim() ?? "";
    return trimmedBase !== "" ? trimmedBase : undefined;
  }
  return mergeAgySettingsPatch(baseSettings, { orchestrator }, readFile);
}
