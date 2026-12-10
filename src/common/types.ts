export const DEFAULT_PROVIDER_ID = "antigravity" as const;
export const PROVIDER_ID = DEFAULT_PROVIDER_ID;
export const CUSTOM_API_ID = "agy-link" as const;

export type PermissionMode = "skip" | "auto" | "accept-edits" | "plan";
export type TransportMode = "acp" | "cli";
export type McpBridgeScope = "host-only" | "all";
export type EffortLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type SeatRole = "planner" | "executor" | "unknown";

export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  thinking_tokens?: number;
  total_tokens?: number;
}

export interface AgyToolStep {
  callId: string;
  name: string;
  args?: unknown;
  output?: string;
  error?: string;
  status?: string;
  seat?: SeatRole;
  model?: string;
}

export interface ChecklistItem {
  title: string;
  status: "pending" | "in_progress" | "done";
}

export interface AvailableCommandInfo {
  name: string;
  description?: string;
  inputHint?: string;
}

export interface QuotaBucket {
  family: string;
  window: "5h" | "7d";
  remainingPercent: number;
  resetAt?: string;
  rawLabel: string;
}

export type AgyEvent =
  | { kind: "init"; conversationId?: string; model?: string; raw?: unknown }
  | { kind: "thought_delta"; delta: string; model?: string }
  | { kind: "text_delta"; delta: string; model?: string }
  | { kind: "tool_start"; callId: string; name: string; args?: unknown; seat?: SeatRole; model?: string }
  | {
      kind: "tool_update";
      callId: string;
      name?: string;
      args?: unknown;
      output?: string;
      status?: string;
      error?: string;
      seat?: SeatRole;
      model?: string;
    }
  | {
      kind: "tool_end";
      callId: string;
      name: string;
      args?: unknown;
      output?: string;
      error?: string;
      status?: string;
      seat?: SeatRole;
      model?: string;
    }
  | { kind: "plan"; text?: string; entries?: Array<{ text: string; state: "pending" | "in_progress" | "done" }> }
  | { kind: "usage_context"; used?: number; size?: number }
  | { kind: "mode"; modeId: string }
  | { kind: "title"; title: string }
  | { kind: "available_commands"; commands: AvailableCommandInfo[] }
  | { kind: "background_log"; taskId: string; lines: string[]; skipped?: number }
  | {
      kind: "result";
      conversationId?: string;
      ok: boolean;
      response: string;
      error?: string;
      usage?: RawUsage;
      raw?: unknown;
    };

export function looksLikeAuthFailure(msg: string): boolean {
  return /\b(auth_required|unauthenticated|unauthorized|invalid_grant|not logged into antigravity|login required|re-?authenticate|sign in required|missing.*credentials)\b/i.test(
    msg,
  );
}

export function looksLikeEffortRefusal(msg: string): boolean {
  return /--effort.*not supported|unsupported.*effort|invalid.*effort|unknown flag.*effort|effort.*not allowed/i.test(
    msg,
  );
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error("Aborted"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal, abortMessage = "Aborted"): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error(abortMessage));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(abortMessage));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
