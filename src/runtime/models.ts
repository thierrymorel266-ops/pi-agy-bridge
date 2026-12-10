import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { atomicWriteJson, stateDir } from "../common/config.ts";
import { DEFAULT_FALLBACK_MODELS, parseAgyModelsOutput, type CatalogModel } from "../common/model-lineup.ts";

const execFileAsync = promisify(execFile);

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

interface ModelsCachePayload {
  fetchedAt: number;
  models: CatalogModel[];
}

export function modelsCachePath(): string {
  return join(stateDir(), "models-cache.json");
}

export function effortUnsupportedPath(): string {
  return join(stateDir(), "effort-unsupported.json");
}

export function readModelsCache(filePath = modelsCachePath()): ModelsCachePayload | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as ModelsCachePayload;
    if (Array.isArray(parsed?.models) && parsed.models.length > 0) {
      return parsed;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

export function isModelsCacheFresh(cache: ModelsCachePayload | null, ttlMs = MODELS_CACHE_TTL_MS): boolean {
  if (!cache) return false;
  return Date.now() - cache.fetchedAt < ttlMs;
}

export async function fetchAgyModels(
  bin: string,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<CatalogModel[]> {
  const { stdout } = await execFileAsync(bin, ["models"], {
    env,
    timeout: 15_000,
    signal,
  });
  const parsed = parseAgyModelsOutput(stdout);
  if (parsed.length === 0) {
    throw new Error("`agy models` returned no recognizable model entries");
  }
  atomicWriteJson(modelsCachePath(), {
    fetchedAt: Date.now(),
    models: parsed,
  } satisfies ModelsCachePayload);
  return parsed;
}

export async function loadInitialModels(
  bin: string | null,
  env?: NodeJS.ProcessEnv,
): Promise<{ models: CatalogModel[]; fromCache: boolean; stale: boolean }> {
  const cached = readModelsCache();
  if (cached) {
    return {
      models: cached.models,
      fromCache: true,
      stale: !isModelsCacheFresh(cached),
    };
  }
  if (bin) {
    try {
      const fresh = await fetchAgyModels(bin, env);
      return { models: fresh, fromCache: false, stale: false };
    } catch {
      // fall through to built-in lineup
    }
  }
  return { models: [...DEFAULT_FALLBACK_MODELS], fromCache: false, stale: true };
}

export function readEffortUnsupported(filePath = effortUnsupportedPath()): Set<string> {
  if (!existsSync(filePath)) return new Set();
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (Array.isArray(raw)) {
      return new Set(raw.filter((v): v is string => typeof v === "string").map((s) => s.trim().toLowerCase()));
    }
  } catch {
    // ignore
  }
  return new Set();
}

export function rememberEffortUnsupported(modelId: string, filePath = effortUnsupportedPath()): Set<string> {
  const set = readEffortUnsupported(filePath);
  const norm = modelId.trim().toLowerCase();
  if (norm && !set.has(norm)) {
    set.add(norm);
    atomicWriteJson(filePath, [...set].sort());
  }
  return set;
}
