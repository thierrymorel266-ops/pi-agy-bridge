import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson, stateDir } from "../common/config.ts";

export interface SessionBinding {
  conversationId: string;
  lastLeafId?: string;
  lastMessageCount: number;
  updatedAt: number;
}

export function sessionsFilePath(): string {
  return join(stateDir(), "sessions.json");
}

export class SessionBindingStore {
  private readonly filePath: string;
  private readonly cache = new Map<string, SessionBinding>();
  private readonly activeLeafBySession = new Map<string, string>();
  private readonly dirtyResetSessions = new Set<string>();

  constructor(filePath: string = sessionsFilePath()) {
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, SessionBinding>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.conversationId === "string" && v.conversationId !== "") {
          this.cache.set(k, v);
        }
      }
    } catch {
      // ignore corrupt session index
    }
  }

  private persist(): void {
    const out: Record<string, SessionBinding> = {};
    // Merge latest on disk first so concurrent pi processes don't clobber unrelated keys
    if (existsSync(this.filePath)) {
      try {
        const disk = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, SessionBinding>;
        if (disk && typeof disk === "object") {
          for (const [k, v] of Object.entries(disk)) {
            if (v && typeof v.conversationId === "string") out[k] = v;
          }
        }
      } catch {
        // ignore
      }
    }
    for (const [k, v] of this.cache.entries()) {
      out[k] = v;
    }
    for (const k of this.dirtyResetSessions) {
      if (!this.cache.has(k)) delete out[k];
    }
    this.dirtyResetSessions.clear();
    atomicWriteJson(this.filePath, out);
  }

  setCurrentLeaf(sessionKey: string, leafId: string | undefined): void {
    if (!sessionKey) return;
    if (!leafId) this.activeLeafBySession.delete(sessionKey);
    else this.activeLeafBySession.set(sessionKey, leafId);
  }

  getCurrentLeaf(sessionKey: string): string | undefined {
    return this.activeLeafBySession.get(sessionKey);
  }

  markBranchChanged(sessionKey: string): void {
    if (!sessionKey) return;
    this.cache.delete(sessionKey);
    this.dirtyResetSessions.add(sessionKey);
    this.persist();
  }

  get(sessionKey: string): SessionBinding | undefined {
    return this.cache.get(sessionKey);
  }

  set(sessionKey: string, binding: SessionBinding): void {
    if (!sessionKey || !binding.conversationId) return;
    this.cache.set(sessionKey, binding);
    this.dirtyResetSessions.delete(sessionKey);
    this.persist();
  }

  clear(sessionKey: string): void {
    if (!sessionKey) return;
    this.cache.delete(sessionKey);
    this.dirtyResetSessions.add(sessionKey);
    this.persist();
  }

  all(): Record<string, SessionBinding> {
    return Object.fromEntries(this.cache.entries());
  }
}
