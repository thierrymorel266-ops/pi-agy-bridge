import { execFile, execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MIN_AGY_VERSION = "1.5.0";

export function findAgyBinary(explicit?: string): string | null {
  const candidates = [
    explicit?.trim(),
    process.env.PI_AGY_BIN?.trim(),
    process.env.AGY_BIN?.trim(),
  ].filter((v): v is string => Boolean(v));

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }

  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(cmd, ["agy"], { encoding: "utf8", timeout: 3000 }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && existsSync(first)) return first;
  } catch {
    // ignore
  }

  const common = [
    join(homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy",
  ];
  for (const p of common) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

export async function probeAgyVersion(bin: string, env?: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, ["--version"], {
      env,
      timeout: 5000,
    });
    const m = `${stdout}\n${stderr}`.match(/\b(\d+\.\d+\.\d+)\b/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export function preemptAgyAutoUpdate(agyHome = join(homedir(), ".gemini", "antigravity-cli")): void {
  if (process.platform !== "win32") return;
  try {
    const file = join(agyHome, "last_check.timestamp");
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      const now = new Date();
      utimesSync(file, now, now);
    } else {
      writeFileSync(file, String(Date.now()), "utf8");
    }
  } catch {
    // best-effort only
  }
}

export function killTree(child: ChildProcess | null | undefined, graceMs = 2000): void {
  if (!child || child.pid === undefined) return;
  const pid = child.pid;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 3000 });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, graceMs);
  timer.unref?.();
}

export function isCmdShim(bin: string): boolean {
  return process.platform === "win32" && /\.(?:cmd|bat)$/i.test(bin);
}

export function windowsQuote(arg: string): string {
  if (arg === "") return '""';
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

export function agyCliStateRoot(): string {
  return join(homedir(), ".gemini", "antigravity-cli");
}

export function readExistingJson<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}
