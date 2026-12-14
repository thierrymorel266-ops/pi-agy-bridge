import type { PermissionMode } from "../common/types.ts";
import { AcpProcess, type AcpProcessOptions } from "./acp-client.ts";

const DEFAULT_IDLE_REAP_MS = 20 * 60 * 1000;

export class AcpPool {
  private readonly log?: (msg: string) => void;
  private readonly procs = new Map<string, AcpProcess>();
  private reapTimer: NodeJS.Timeout | null = null;

  constructor(log?: (msg: string) => void) {
    this.log = log;
    this.reapTimer = setInterval(() => this.reapIdle(), 60_000);
    this.reapTimer.unref?.();
  }

  private keyFor(opts: {
    bin: string;
    cwd: string;
    permissionMode: PermissionMode;
    sandbox?: boolean;
    agent?: string;
    addDirs?: readonly string[];
    formElicitation?: boolean;
  }): string {
    return JSON.stringify([
      opts.bin,
      Boolean(opts.formElicitation),
      opts.cwd,
      opts.permissionMode,
      Boolean(opts.sandbox),
      opts.agent ?? "",
      [...(opts.addDirs ?? [])].sort(),
    ]);
  }

  acquire(opts: AcpProcessOptions): AcpProcess {
    const key = this.keyFor(opts);
    const existing = this.procs.get(key);
    if (existing && existing.isAlive()) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing) {
      existing.close();
      this.procs.delete(key);
    }
    const proc = new AcpProcess({ ...opts, log: this.log });
    proc.once("exit", () => {
      if (this.procs.get(key) === proc) {
        this.procs.delete(key);
      }
    });
    this.procs.set(key, proc);
    return proc;
  }

  status(): Array<{ key: string; alive: boolean; activePrompts: number; lastUsedAt: number }> {
    return [...this.procs.entries()].map(([key, p]) => ({
      key,
      alive: p.isAlive(),
      activePrompts: p.hasActivePrompt() ? 1 : 0,
      lastUsedAt: p.lastUsedAt,
    }));
  }

  private reapIdle(): void {
    const now = Date.now();
    for (const [key, proc] of this.procs.entries()) {
      if (!proc.isAlive()) {
        this.procs.delete(key);
        continue;
      }
      if (!proc.hasActivePrompt() && now - proc.lastUsedAt > DEFAULT_IDLE_REAP_MS) {
        this.procs.delete(key);
        void proc.closeGracefully(1500);
      }
    }
  }

  dispose(): void {
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    for (const proc of this.procs.values()) {
      proc.close();
    }
    this.procs.clear();
  }
}
