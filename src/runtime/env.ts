import type { PiAgyConfig } from "../common/config.ts";

export function buildAgyEnv(cfg: Pick<PiAgyConfig, "disableTelemetry" | "autoCompactOverride">): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.CI = env.CI || "1";
  env.BROWSER = env.BROWSER || "none";
  if (cfg.disableTelemetry) {
    env.AGY_CLI_DISABLE_TELEMETRY = "1";
    env.GEMINI_TELEMETRY_ENABLED = "false";
  }
  if (cfg.autoCompactOverride.trim() !== "") {
    env.AGY_CLI_AUTO_COMPACT_OVERRIDE = cfg.autoCompactOverride.trim();
  }
  return env;
}

export function nodeScriptEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...base };
  delete out.NODE_OPTIONS;
  return out;
}
