import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ConfigStore } from "../common/config.ts";
import type { CatalogModel } from "../common/model-lineup.ts";
import type { ReverseMcpBridge } from "../features/mcp-bridge.ts";
import type { OrchestrationHub } from "../features/orchestration/ledger.ts";
import type { AcpPool } from "../runtime/acp-pool.ts";
import { createConsoleRequestHandler } from "./routes.ts";

function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
  } catch {
    return false;
  }
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isHeadlessOrSshEnv(): boolean {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) return true;
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return true;
  return false;
}

export function launchSystemBrowser(url: string): boolean {
  try {
    if (process.platform === "darwin") {
      const c = spawn("open", [url], { stdio: "ignore", detached: true });
      c.unref();
      return true;
    }
    if (process.platform === "win32") {
      const c = spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true, windowsHide: true });
      c.unref();
      return true;
    }
    const c = spawn("xdg-open", [url], { stdio: "ignore", detached: true });
    c.unref();
    return true;
  } catch {
    return false;
  }
}

export class ConsoleServer {
  private readonly deps: {
    configStore: ConfigStore;
    acpPool: AcpPool;
    orchestration: OrchestrationHub;
    mcpBridge?: ReverseMcpBridge;
    getCatalog: () => readonly CatalogModel[];
    setCatalog: (models: CatalogModel[]) => void;
    getCurrentModel: () => string;
    getCurrentSessionKey: () => string;
    getCurrentCwd: () => string;
    onConfigChanged?: () => void;
  };
  private server: Server | null = null;
  private port = 0;
  private token = "";
  private activeSse = 0;
  private lastTouchedAt = Date.now();
  private idleTimer: NodeJS.Timeout | null = null;
  private closeRoutes: (() => void) | null = null;

  constructor(
    deps: {
      configStore: ConfigStore;
      acpPool: AcpPool;
      orchestration: OrchestrationHub;
      mcpBridge?: ReverseMcpBridge;
      getCatalog: () => readonly CatalogModel[];
      setCatalog: (models: CatalogModel[]) => void;
      getCurrentModel: () => string;
      getCurrentSessionKey: () => string;
      getCurrentCwd: () => string;
      onConfigChanged?: () => void;
    },
  ) {
    this.deps = deps;
  }

  isRunning(): boolean {
    return this.server !== null && this.port > 0;
  }

  getUrl(hash = ""): string | null {
    if (!this.isRunning()) return null;
    const h = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
    return `http://127.0.0.1:${this.port}/?token=${this.token}${h}`;
  }

  async ensureStarted(): Promise<{ url: string; port: number }> {
    if (this.isRunning()) {
      this.lastTouchedAt = Date.now();
      return { url: this.getUrl()!, port: this.port };
    }

    const token = randomBytes(24).toString("hex");
    this.token = token;
    this.activeSse = 0;
    this.lastTouchedAt = Date.now();

    const routes = createConsoleRequestHandler({
      ...this.deps,
      token,
      onShutdownRequest: () => {
        void this.stop();
      },
      onTouch: () => {
        this.lastTouchedAt = Date.now();
      },
      onSseClientChange: (delta) => {
        this.activeSse = Math.max(0, this.activeSse + delta);
        this.lastTouchedAt = Date.now();
      },
    });
    this.closeRoutes = routes.closeAll;

    const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (!isLoopbackOrigin(req.headers.origin)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "cross-origin request denied" }));
        return;
      }

      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const authHeader = req.headers.authorization ?? "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const queryToken = u.searchParams.get("token") ?? "";
      const provided = bearer || queryToken;

      if (!provided || !tokenMatches(provided, token)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized: missing or invalid console token" }));
        return;
      }

      void routes.handler(req, res).catch((err) => {
        if (!res.writableEnded) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
      });
    });

    const desiredPort = this.deps.configStore.get().consolePort || 0;
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(desiredPort, "127.0.0.1", () => {
        srv.off("error", reject);
        const addr = srv.address();
        this.port = typeof addr === "object" && addr ? addr.port : 0;
        this.server = srv;
        resolve();
      });
    });

    this.idleTimer = setInterval(() => {
      const idleMins = this.deps.configStore.get().consoleIdleMinutes || 10;
      if (this.activeSse === 0 && Date.now() - this.lastTouchedAt > idleMins * 60_000) {
        void this.stop();
      }
    }, 30_000);
    this.idleTimer.unref?.();

    return { url: this.getUrl()!, port: this.port };
  }

  async openInBrowser(hash = ""): Promise<{
    url: string;
    port: number;
    openedInBrowser: boolean;
    sshHint?: string;
  }> {
    await this.ensureStarted();
    const url = this.getUrl(hash)!;
    if (isHeadlessOrSshEnv()) {
      return {
        url,
        port: this.port,
        openedInBrowser: false,
        sshHint: `ssh -L ${this.port}:127.0.0.1:${this.port} <user>@<host>`,
      };
    }
    const launched = launchSystemBrowser(url);
    return {
      url,
      port: this.port,
      openedInBrowser: launched,
    };
  }

  async stop(): Promise<void> {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    this.closeRoutes?.();
    this.closeRoutes = null;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    this.activeSse = 0;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }
}
