import { mkdirSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
  private readonly legacyFiles = new Map<string, string>();

  constructor(filePath: string = sessionsFilePath()) {
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(forWrite = false): void {
    this.cache.clear();
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, SessionBinding>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.conversationId === "string" && v.conversationId !== "") {
          this.cache.set(k, v);
        }
      }
    } catch (err) {
      // Never replace an unreadable index with a single entry on a transient I/O failure.
      if (forWrite && !(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  private async persist(sessionKey: string, binding?: SessionBinding, signal?: AbortSignal): Promise<void> {
    // Independent Pi workers share one index. Serialize the whole read/merge/rename,
    // yielding to the host while another process holds the directory lock.
    const lock = `${this.filePath}.lock`;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const deadline = Date.now() + 3000;
    while (!signal?.aborted) {
      try {
        mkdirSync(lock, { mode: 0o700 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        const info = statSync(lock, { throwIfNoEntry: false });
        if (info?.isDirectory() && Date.now() - info.mtimeMs > 60_000) {
          // Recover the empty lock directory a crashed writer may have left behind.
          try {
            rmdirSync(lock);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
        }
        if (Date.now() >= deadline) throw new Error("Timed out waiting for the Antigravity session index");
        await delay(10, undefined, { signal });
        continue;
      }
      try {
        this.loadFromDisk(true);
        const legacy = this.legacyFiles.get(sessionKey);
        if (legacy) this.cache.delete(legacy);
        if (binding) this.cache.set(sessionKey, binding);
        else this.cache.delete(sessionKey);
        atomicWriteJson(this.filePath, this.all());
        this.legacyFiles.delete(sessionKey);
        return;
      } finally {
        rmdirSync(lock);
      }
    }
  }

  // Older hosts may have used a file path when no provider session id was supplied.
  // Migrate only the current file, and only on a successful write or explicit clear.
  noteSessionFile(sessionKey: string, file: string | undefined): void {
    const path = file?.trim();
    if (path && path !== sessionKey && this.cache.has(path)) this.legacyFiles.set(sessionKey, path);
    else this.legacyFiles.delete(sessionKey);
  }

  setCurrentLeaf(sessionKey: string, leafId: string | undefined): void {
    if (!sessionKey) return;
    if (!leafId) this.activeLeafBySession.delete(sessionKey);
    else this.activeLeafBySession.set(sessionKey, leafId);
  }

  getCurrentLeaf(sessionKey: string): string | undefined {
    return this.activeLeafBySession.get(sessionKey);
  }

  markBranchChanged(sessionKey: string): Promise<void> {
    return this.clear(sessionKey);
  }

  get(sessionKey: string): SessionBinding | undefined {
    return this.cache.get(sessionKey) ?? this.cache.get(this.legacyFiles.get(sessionKey) ?? "");
  }

  async set(sessionKey: string, binding: SessionBinding, signal?: AbortSignal): Promise<void> {
    if (sessionKey && binding.conversationId) await this.persist(sessionKey, binding, signal);
  }

  async clear(sessionKey: string): Promise<void> {
    if (sessionKey) await this.persist(sessionKey);
  }

  all(): Record<string, SessionBinding> {
    return Object.fromEntries(this.cache.entries());
  }
}
