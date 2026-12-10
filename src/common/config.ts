import { existsSync, mkdirSync, readFileSync, renameSync, chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_PROVIDER_ID, type McpBridgeScope, type PermissionMode, type TransportMode } from "./types.ts";

export interface PiAgyConfig {
  enabled: boolean;
  providerId: string;
  agyBin: string;
  extraArgs: string[];
  permissionMode: PermissionMode;
  sandbox: boolean;
  agent: string;
  agySettings: string;
  transport: TransportMode;
  workspaceRoot: string;
  addDirs: string[];
  disableTelemetry: boolean;
  autoCompactOverride: string;
  cloakSystemPrompt: boolean;
  auxNeutralWorkspace: boolean;
  promptMaxBytes: number;
  timeoutMs: number;
  longToolIdleMinutes: number;
  defaultEffort: string;
  selectedModels: string[];
  hiddenModels: string[];
  orchestratorPlannerModel: string;
  orchestratorPlannerEffort: string;
  orchestratorExecutorModel: string;
  orchestratorExecutorEffort: string;
  btwEnabled: boolean;
  btwModel: string;
  btwEffort: string;
  slashCommandsEnabled: boolean;
  orchestrationShortcut: string;
  showOrchestration: boolean;
  orchestrationWidget: boolean;
  nativeSubagents: boolean;
  askTool: boolean;
  mcpBridge: boolean;
  mcpBridgeScope: McpBridgeScope;
  mcpDisabledTools: string[];
  mcpToolAllowlist: string[];
  mcpSchemaDoctor: boolean;
  askQuestionBridge: boolean;
  consolePort: number;
  consoleIdleMinutes: number;
}

export const DEFAULT_CONFIG: PiAgyConfig = {
  enabled: true,
  providerId: DEFAULT_PROVIDER_ID,
  agyBin: "",
  extraArgs: [],
  permissionMode: "accept-edits",
  sandbox: false,
  agent: "",
  agySettings: "",
  transport: "acp",
  workspaceRoot: "",
  addDirs: [],
  disableTelemetry: true,
  autoCompactOverride: "",
  cloakSystemPrompt: true,
  auxNeutralWorkspace: true,
  promptMaxBytes: 150_000,
  timeoutMs: 600_000,
  longToolIdleMinutes: 240,
  defaultEffort: "high",
  selectedModels: [],
  hiddenModels: [],
  orchestratorPlannerModel: "",
  orchestratorPlannerEffort: "",
  orchestratorExecutorModel: "",
  orchestratorExecutorEffort: "",
  btwEnabled: false,
  btwModel: "",
  btwEffort: "medium",
  slashCommandsEnabled: false,
  orchestrationShortcut: "",
  showOrchestration: true,
  orchestrationWidget: true,
  nativeSubagents: true,
  askTool: false,
  mcpBridge: false,
  mcpBridgeScope: "host-only",
  mcpDisabledTools: [],
  mcpToolAllowlist: [],
  mcpSchemaDoctor: true,
  askQuestionBridge: true,
  consolePort: 0,
  consoleIdleMinutes: 10,
};

export function resolvePiAgentDir(): string {
  const explicit = process.env.PI_CODING_AGENT_DIR?.trim() || process.env.PI_AGENT_DIR?.trim();
  if (explicit) return explicit;
  return join(homedir(), ".pi", "agent");
}

export function stateDir(): string {
  const override = process.env.PI_AGY_STATE_DIR?.trim();
  if (override) return override;
  return join(resolvePiAgentDir(), "pi-agy-bridge");
}

export function configFilePath(): string {
  return join(stateDir(), "config.json");
}

function asStringArray(val: unknown): string[] | undefined {
  if (Array.isArray(val)) {
    return val.filter((v): v is string => typeof v === "string").map((s) => s.trim()).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return undefined;
}

function asPermissionMode(val: unknown): PermissionMode | undefined {
  return val === "skip" || val === "auto" || val === "accept-edits" || val === "plan" ? val : undefined;
}

function asTransportMode(val: unknown): TransportMode | undefined {
  return val === "acp" || val === "cli" ? val : undefined;
}

function asBridgeScope(val: unknown): McpBridgeScope | undefined {
  return val === "host-only" || val === "all" ? val : undefined;
}

function asProviderId(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const norm = val.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(norm) ? norm : undefined;
}

function asShortcut(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim().toLowerCase();
  if (trimmed === "") return "";
  return /^[a-z0-9][a-z0-9+\-]{0,31}$/.test(trimmed) ? trimmed : undefined;
}

function asInt(val: unknown, min: number, max: number): number | undefined {
  const n = typeof val === "number" ? val : typeof val === "string" ? Number(val) : Number.NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeConfigPatch(raw: unknown): Partial<PiAgyConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<PiAgyConfig> = {};

  if (typeof r.enabled === "boolean") out.enabled = r.enabled;
  const pid = asProviderId(r.providerId);
  if (pid) out.providerId = pid;
  if (typeof r.agyBin === "string") out.agyBin = r.agyBin.trim();
  if (r.extraArgs !== undefined) {
    const arr = asStringArray(r.extraArgs);
    if (arr) out.extraArgs = arr;
  }
  const mode = asPermissionMode(r.permissionMode);
  if (mode) out.permissionMode = mode;
  if (typeof r.sandbox === "boolean") out.sandbox = r.sandbox;
  if (typeof r.agent === "string") out.agent = r.agent.trim();
  if (typeof r.agySettings === "string") out.agySettings = r.agySettings.trim();
  const tr = asTransportMode(r.transport);
  if (tr) out.transport = tr;
  if (typeof r.workspaceRoot === "string") out.workspaceRoot = r.workspaceRoot.trim();
  if (r.addDirs !== undefined) {
    const arr = asStringArray(r.addDirs);
    if (arr) out.addDirs = arr;
  }
  if (typeof r.disableTelemetry === "boolean") out.disableTelemetry = r.disableTelemetry;
  if (typeof r.autoCompactOverride === "string") out.autoCompactOverride = r.autoCompactOverride.trim();
  if (typeof r.cloakSystemPrompt === "boolean") out.cloakSystemPrompt = r.cloakSystemPrompt;
  if (typeof r.auxNeutralWorkspace === "boolean") out.auxNeutralWorkspace = r.auxNeutralWorkspace;
  const pmb = asInt(r.promptMaxBytes, 16_000, 500_000);
  if (pmb !== undefined) out.promptMaxBytes = pmb;
  const tms = asInt(r.timeoutMs, 10_000, 3_600_000);
  if (tms !== undefined) out.timeoutMs = tms;
  const lti = asInt(r.longToolIdleMinutes, 1, 1440);
  if (lti !== undefined) out.longToolIdleMinutes = lti;

  if (typeof r.defaultEffort === "string") out.defaultEffort = r.defaultEffort.trim().toLowerCase();
  if (r.selectedModels !== undefined) {
    const arr = asStringArray(r.selectedModels);
    if (arr) out.selectedModels = arr;
  }
  if (r.hiddenModels !== undefined) {
    const arr = asStringArray(r.hiddenModels);
    if (arr) out.hiddenModels = arr;
  }
  if (typeof r.orchestratorPlannerModel === "string") out.orchestratorPlannerModel = r.orchestratorPlannerModel.trim();
  if (typeof r.orchestratorPlannerEffort === "string")
    out.orchestratorPlannerEffort = r.orchestratorPlannerEffort.trim().toLowerCase();
  if (typeof r.orchestratorExecutorModel === "string")
    out.orchestratorExecutorModel = r.orchestratorExecutorModel.trim();
  if (typeof r.orchestratorExecutorEffort === "string")
    out.orchestratorExecutorEffort = r.orchestratorExecutorEffort.trim().toLowerCase();

  if (typeof r.btwEnabled === "boolean") out.btwEnabled = r.btwEnabled;
  if (typeof r.btwModel === "string") out.btwModel = r.btwModel.trim();
  if (typeof r.btwEffort === "string") out.btwEffort = r.btwEffort.trim().toLowerCase();
  if (typeof r.slashCommandsEnabled === "boolean") out.slashCommandsEnabled = r.slashCommandsEnabled;
  const shortcut = asShortcut(r.orchestrationShortcut);
  if (shortcut !== undefined) out.orchestrationShortcut = shortcut;
  if (typeof r.showOrchestration === "boolean") out.showOrchestration = r.showOrchestration;
  if (typeof r.orchestrationWidget === "boolean") out.orchestrationWidget = r.orchestrationWidget;
  if (typeof r.nativeSubagents === "boolean") out.nativeSubagents = r.nativeSubagents;
  if (typeof r.askTool === "boolean") out.askTool = r.askTool;

  if (typeof r.mcpBridge === "boolean") out.mcpBridge = r.mcpBridge;
  const scope = asBridgeScope(r.mcpBridgeScope);
  if (scope) out.mcpBridgeScope = scope;
  if (r.mcpDisabledTools !== undefined) {
    const arr = asStringArray(r.mcpDisabledTools);
    if (arr) out.mcpDisabledTools = arr;
  }
  if (r.mcpToolAllowlist !== undefined) {
    const arr = asStringArray(r.mcpToolAllowlist);
    if (arr) out.mcpToolAllowlist = arr;
  }
  if (typeof r.mcpSchemaDoctor === "boolean") out.mcpSchemaDoctor = r.mcpSchemaDoctor;
  if (typeof r.askQuestionBridge === "boolean") out.askQuestionBridge = r.askQuestionBridge;

  const port = asInt(r.consolePort, 0, 65535);
  if (port !== undefined) out.consolePort = port;
  const idle = asInt(r.consoleIdleMinutes, 1, 1440);
  if (idle !== undefined) out.consoleIdleMinutes = idle;

  return out;
}

function readEnvOverrides(): Partial<PiAgyConfig> {
  const e = process.env;
  const bool = (v?: string): boolean | undefined =>
    v === "1" || v === "true" ? true : v === "0" || v === "false" ? false : undefined;
  const raw: Record<string, unknown> = {};
  if (e.PI_AGY_ENABLED !== undefined) raw.enabled = bool(e.PI_AGY_ENABLED);
  if (e.PI_AGY_PROVIDER_ID !== undefined) raw.providerId = e.PI_AGY_PROVIDER_ID;
  if (e.PI_AGY_BIN !== undefined) raw.agyBin = e.PI_AGY_BIN;
  if (e.PI_AGY_EXTRA_ARGS !== undefined) raw.extraArgs = e.PI_AGY_EXTRA_ARGS.split(/\s+/).filter(Boolean);
  if (e.PI_AGY_MODE !== undefined) raw.permissionMode = e.PI_AGY_MODE;
  if (e.PI_AGY_SANDBOX !== undefined) raw.sandbox = bool(e.PI_AGY_SANDBOX);
  if (e.PI_AGY_AGENT !== undefined) raw.agent = e.PI_AGY_AGENT;
  if (e.PI_AGY_SETTINGS !== undefined) raw.agySettings = e.PI_AGY_SETTINGS;
  if (e.PI_AGY_TRANSPORT !== undefined) raw.transport = e.PI_AGY_TRANSPORT;
  if (e.PI_AGY_WORKSPACE_ROOT !== undefined) raw.workspaceRoot = e.PI_AGY_WORKSPACE_ROOT;
  if (e.PI_AGY_ADD_DIRS !== undefined) raw.addDirs = e.PI_AGY_ADD_DIRS;
  if (e.PI_AGY_DEFAULT_EFFORT !== undefined) raw.defaultEffort = e.PI_AGY_DEFAULT_EFFORT;
  if (e.PI_AGY_SELECTED_MODELS !== undefined) raw.selectedModels = e.PI_AGY_SELECTED_MODELS;
  if (e.PI_AGY_HIDDEN_MODELS !== undefined) raw.hiddenModels = e.PI_AGY_HIDDEN_MODELS;
  if (e.PI_AGY_ORCHESTRATOR_PLANNER_MODEL !== undefined)
    raw.orchestratorPlannerModel = e.PI_AGY_ORCHESTRATOR_PLANNER_MODEL;
  if (e.PI_AGY_ORCHESTRATOR_PLANNER_EFFORT !== undefined)
    raw.orchestratorPlannerEffort = e.PI_AGY_ORCHESTRATOR_PLANNER_EFFORT;
  if (e.PI_AGY_ORCHESTRATOR_EXECUTOR_MODEL !== undefined)
    raw.orchestratorExecutorModel = e.PI_AGY_ORCHESTRATOR_EXECUTOR_MODEL;
  if (e.PI_AGY_ORCHESTRATOR_EXECUTOR_EFFORT !== undefined)
    raw.orchestratorExecutorEffort = e.PI_AGY_ORCHESTRATOR_EXECUTOR_EFFORT;
  if (e.PI_AGY_MCP_BRIDGE !== undefined) raw.mcpBridge = bool(e.PI_AGY_MCP_BRIDGE);
  if (e.PI_AGY_MCP_SCOPE !== undefined) raw.mcpBridgeScope = e.PI_AGY_MCP_SCOPE;
  if (e.PI_AGY_ORCHESTRATION_SHORTCUT !== undefined) {
    raw.orchestrationShortcut = e.PI_AGY_ORCHESTRATION_SHORTCUT;
  }
  if (e.PI_AGY_CONSOLE_PORT !== undefined) raw.consolePort = Number(e.PI_AGY_CONSOLE_PORT);
  return normalizeConfigPatch(raw);
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // ignore on platforms without POSIX chmod
  }
  renameSync(tmp, filePath);
}

export function readStoredConfig(filePath = configFilePath()): Partial<PiAgyConfig> {
  if (!existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return normalizeConfigPatch(raw);
  } catch {
    return {};
  }
}

export function loadEffectiveConfig(filePath = configFilePath()): PiAgyConfig {
  return {
    ...DEFAULT_CONFIG,
    ...readStoredConfig(filePath),
    ...readEnvOverrides(),
  };
}

export class ConfigStore {
  private readonly filePath: string;
  private current: PiAgyConfig;
  private readonly listeners = new Set<(cfg: PiAgyConfig, changedKeys: string[]) => void>();

  constructor(filePath: string = configFilePath()) {
    this.filePath = filePath;
    this.current = loadEffectiveConfig(filePath);
  }

  get(): PiAgyConfig {
    return this.current;
  }

  reload(): PiAgyConfig {
    this.current = loadEffectiveConfig(this.filePath);
    return this.current;
  }

  update(rawPatch: unknown): { config: PiAgyConfig; changedKeys: string[] } {
    const patch = normalizeConfigPatch(rawPatch);
    const stored = readStoredConfig(this.filePath);
    const nextStored: Partial<PiAgyConfig> = { ...stored, ...patch };
    atomicWriteJson(this.filePath, nextStored);
    const prev = this.current;
    this.current = {
      ...DEFAULT_CONFIG,
      ...nextStored,
      ...readEnvOverrides(),
    };
    const changedKeys = Object.keys(patch).filter(
      (k) => JSON.stringify((prev as unknown as Record<string, unknown>)[k]) !== JSON.stringify((this.current as unknown as Record<string, unknown>)[k]),
    );
    if (changedKeys.length > 0) {
      for (const listener of [...this.listeners]) {
        try {
          listener(this.current, changedKeys);
        } catch {
          // ignore listener errors
        }
      }
    }
    return { config: this.current, changedKeys };
  }

  subscribe(listener: (cfg: PiAgyConfig, changedKeys: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
