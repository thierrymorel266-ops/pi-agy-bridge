import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { agyCliStateRoot } from "./bin.ts";

const execFileAsync = promisify(execFile);

export interface AgyPluginEntry {
  id: string;
  enabled: boolean;
  version?: string;
  source?: string;
}

export interface EcosystemSummary {
  plugins: AgyPluginEntry[];
  skills: string[];
  rules: string[];
  agents: string[];
  mcpServers: string[];
}

export function parseAgyPluginList(stdout: string): AgyPluginEntry[] {
  const entries: AgyPluginEntry[] = [];
  let current: AgyPluginEntry | null = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const head = raw.match(/^\s*-\s+([^(]+?)(?:\s*\(([^)]+)\))?\s*$/);
    if (head) {
      const id = head[1]!.trim();
      const meta = (head[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const enabled = meta.some((m) => /^enabled$/i.test(m)) && !meta.some((m) => /^disabled$/i.test(m));
      const version = meta.find((m) => /^\d+\.\d+/.test(m));
      current = { id, enabled, ...(version ? { version } : {}) };
      entries.push(current);
      continue;
    }
    const src = trimmed.match(/^Source:\s*(.+)$/i);
    if (src && current) {
      current.source = src[1]!.trim();
    }
  }
  return entries;
}

function listDirNames(dir: string, filterFn: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter(filterFn).sort();
  } catch {
    return [];
  }
}

export function readLocalMcpServerNames(): string[] {
  const candidates = [
    join(homedir(), ".gemini", "config", "mcp_config.json"),
    join(homedir(), ".antigravity", "mcp_config.json"),
  ];
  const names = new Set<string>();
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: Record<string, unknown> };
      if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
        for (const k of Object.keys(parsed.mcpServers)) {
          if (!k.startsWith("dsh-agy-bridge-") && !k.startsWith("pi-agy-bridge-")) {
            names.add(k);
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return [...names].sort();
}

export async function inspectEcosystem(
  bin: string | null,
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<EcosystemSummary> {
  let plugins: AgyPluginEntry[] = [];
  let agents: string[] = [];
  if (bin) {
    try {
      const { stdout } = await execFileAsync(bin, ["plugin", "list"], { env, timeout: 10_000 });
      plugins = parseAgyPluginList(stdout);
    } catch {
      plugins = [];
    }
    try {
      const { stdout } = await execFileAsync(bin, ["agents"], { env, cwd, timeout: 10_000 });
      agents = stdout
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/^-\s+/, ""))
        .filter((l) => l && !/^(fetching|available|installed|no agents)/i.test(l));
    } catch {
      agents = [];
    }
  }
  const agyRoot = agyCliStateRoot();
  const skills = Array.from(
    new Set([
      ...listDirNames(join(agyRoot, "skills"), (n) => !n.startsWith(".")),
      ...listDirNames(join(homedir(), ".agents", "skills"), (n) => !n.startsWith(".")),
      ...listDirNames(join(cwd, ".agents", "skills"), (n) => !n.startsWith(".")),
    ]),
  ).sort();
  const rules = Array.from(
    new Set([
      ...listDirNames(join(agyRoot, "rules"), (n) => /\.(md|txt)$/i.test(n)),
      ...listDirNames(join(cwd, ".agents", "rules"), (n) => /\.(md|txt)$/i.test(n)),
      ...(existsSync(join(cwd, "AGENTS.md")) ? ["AGENTS.md"] : []),
    ]),
  ).sort();
  if (agents.length === 0) {
    agents = Array.from(
      new Set([
        ...listDirNames(join(agyRoot, "agents"), (n) => /\.md$/i.test(n)).map((n) => n.replace(/\.md$/i, "")),
        ...listDirNames(join(cwd, ".agents", "agents"), (n) => /\.md$/i.test(n)).map((n) => n.replace(/\.md$/i, "")),
      ]),
    ).sort();
  }
  return {
    plugins,
    skills,
    rules,
    agents,
    mcpServers: readLocalMcpServerNames(),
  };
}

export async function toggleAgyPlugin(
  bin: string,
  pluginId: string,
  enable: boolean,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; output: string }> {
  try {
    const sub = enable ? "enable" : "disable";
    const { stdout, stderr } = await execFileAsync(bin, ["plugin", sub, pluginId], { env, timeout: 15_000 });
    return { ok: true, output: `${stdout}\n${stderr}`.trim() };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

export async function runAgyConversations(
  bin: string,
  action: "list" | "clean" | "compact",
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; output: string }> {
  try {
    const args = action === "list" ? ["conversations", "list"] : ["conversations", action, "--yes"];
    const { stdout, stderr } = await execFileAsync(bin, args, { env, timeout: 30_000 });
    return { ok: true, output: `${stdout}\n${stderr}`.trim() || "(done)" };
  } catch (err) {
    // Fallback without --yes if agy subcommand doesn't take it
    if (action !== "list") {
      try {
        const { stdout, stderr } = await execFileAsync(bin, ["conversations", action], { env, timeout: 30_000 });
        return { ok: true, output: `${stdout}\n${stderr}`.trim() || "(done)" };
      } catch (err2) {
        return { ok: false, output: err2 instanceof Error ? err2.message : String(err2) };
      }
    }
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}
