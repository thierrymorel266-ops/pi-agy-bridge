import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { looksLikeAuthFailure, type QuotaBucket } from "../common/types.ts";

const execFileAsync = promisify(execFile);

export interface QuotaReport {
  ok: boolean;
  fetchedAt: number;
  signedIn: boolean;
  buckets: QuotaBucket[];
  rawText?: string;
  error?: string;
}

export function parseAgyUsageOutput(stdout: string): QuotaBucket[] {
  const buckets: QuotaBucket[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.replace(/^.*\r/, "").trim();
    if (!line) continue;
    const parts = line.split(/\t+|\s{2,}/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 3) continue;
    const family = parts[0]!;
    const label = parts[1]!;
    const pctPart = parts[2]!;
    const resetAt = parts[3];
    const pctMatch = pctPart.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!pctMatch) continue;
    const remainingPercent = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const window: "5h" | "7d" = /five\s*hour|5\s*h/i.test(label) ? "5h" : "7d";
    buckets.push({
      family,
      window,
      remainingPercent,
      ...(resetAt ? { resetAt } : {}),
      rawLabel: label,
    });
  }
  return buckets;
}

export async function fetchAgyUsage(
  bin: string,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<QuotaReport> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, ["usage"], {
      env,
      timeout: 20_000,
      signal,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    if (looksLikeAuthFailure(combined) || /sign in|google sign-in|open browser|authenticate/i.test(combined)) {
      return {
        ok: false,
        fetchedAt: Date.now(),
        signedIn: false,
        buckets: [],
        rawText: combined,
        error: "Not logged in to agy. Run `agy` in terminal to sign in with Google.",
      };
    }
    const buckets = parseAgyUsageOutput(stdout);
    return {
      ok: true,
      fetchedAt: Date.now(),
      signedIn: true,
      buckets,
      rawText: stdout.trim(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const signedIn = !looksLikeAuthFailure(msg);
    return {
      ok: false,
      fetchedAt: Date.now(),
      signedIn,
      buckets: [],
      error: signedIn ? msg : "Not logged in to agy. Run `agy` in terminal to sign in with Google.",
    };
  }
}
