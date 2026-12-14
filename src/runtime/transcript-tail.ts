import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { RawUsage } from "../common/types.ts";
import { agyCliStateRoot } from "./bin.ts";

export interface JsonlTailCursor {
  path: string;
  offset: number;
  decoder: StringDecoder;
  rest: string;
}

export interface ParsedTranscriptLine {
  kind: "planner_response" | "subagent" | "other";
  model?: string;
  usage?: RawUsage;
  contextTokens?: number;
  subagent?: {
    conversationId: string;
    role?: string;
    typeName?: string;
    action?: string;
    running?: boolean;
  };
}

export function resolveBrainTranscriptFile(conversationId: string, stateRoot = agyCliStateRoot()): string | null {
  if (!conversationId) return null;
  const logsDir = join(stateRoot, "brain", conversationId, ".system_generated", "logs");
  const full = join(logsDir, "transcript_full.jsonl");
  if (existsSync(full)) return full;
  const compact = join(logsDir, "transcript.jsonl");
  return existsSync(compact) ? compact : null;
}

export function resolveTasksDir(conversationId: string, stateRoot = agyCliStateRoot()): string | null {
  if (!conversationId) return null;
  const dir = join(stateRoot, "brain", conversationId, ".system_generated", "tasks");
  return existsSync(dir) ? dir : null;
}

export function createTailCursor(path: string, startAtEnd = false): JsonlTailCursor {
  let offset = 0;
  if (startAtEnd) {
    try {
      const st = statSync(path);
      if (st.isFile()) offset = st.size;
    } catch {
      offset = 0;
    }
  }
  return { path, offset, decoder: new StringDecoder("utf8"), rest: "" };
}

export function readTailLines(cursor: JsonlTailCursor): string[] {
  let size = 0;
  try {
    const st = statSync(cursor.path);
    if (!st.isFile()) return [];
    size = st.size;
  } catch {
    return [];
  }
  if (size < cursor.offset) {
    cursor.offset = 0;
    cursor.decoder = new StringDecoder("utf8");
    cursor.rest = "";
  }
  if (size === cursor.offset) return [];
  const len = size - cursor.offset;
  const buf = Buffer.allocUnsafe(len);
  let read = 0;
  try {
    const fd = openSync(cursor.path, "r");
    try {
      read = readSync(fd, buf, 0, len, cursor.offset);
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  if (read <= 0) return [];
  cursor.offset += read;
  const text = cursor.rest + cursor.decoder.write(buf.subarray(0, read));
  const lines = text.split(/\r?\n/);
  cursor.rest = lines.pop() ?? "";
  return lines.filter((l) => l.trim() !== "");
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function extractUsageFromRecord(rec: Record<string, unknown>): { usage?: RawUsage; contextTokens?: number } {
  const u = (rec.usage ?? rec.tokenUsage ?? rec.token_usage ?? rec.metadata) as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return {};
  const input = asNum(u.inputTokens) ?? asNum(u.input_tokens) ?? asNum(u.promptTokens) ?? asNum(u.prompt_tokens);
  const output = asNum(u.outputTokens) ?? asNum(u.output_tokens) ?? asNum(u.completionTokens) ?? asNum(u.completion_tokens);
  const cacheRead = asNum(u.cachedReadTokens) ?? asNum(u.cacheReadTokens) ?? asNum(u.cache_read_tokens) ?? asNum(u.cachedContentTokenCount);
  const cacheWrite = asNum(u.cachedWriteTokens) ?? asNum(u.cacheWriteTokens) ?? asNum(u.cache_write_tokens);
  const thinking = asNum(u.thoughtTokens) ?? asNum(u.thinkingTokens) ?? asNum(u.thinking_tokens);
  const total = asNum(u.totalTokens) ?? asNum(u.total_tokens);
  const usage: RawUsage = {};
  if (input !== undefined) usage.input_tokens = input;
  if (output !== undefined) usage.output_tokens = output;
  if (cacheRead !== undefined) usage.cache_read_tokens = cacheRead;
  if (cacheWrite !== undefined) usage.cache_write_tokens = cacheWrite;
  if (thinking !== undefined) usage.thinking_tokens = thinking;
  if (total !== undefined) usage.total_tokens = total;
  const contextTokens = input !== undefined ? input + (cacheRead ?? 0) : undefined;
  return {
    ...(Object.keys(usage).length > 0 ? { usage } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  };
}

export function parseTranscriptJsonlLine(line: string): ParsedTranscriptLine | null {
  let rec: Record<string, unknown>;
  try {
    rec = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!rec || typeof rec !== "object") return null;
  const type = typeof rec.type === "string" ? rec.type.toUpperCase() : "";
  const model =
    (typeof rec.model === "string" && rec.model.trim()) ||
    (typeof rec.modelName === "string" && rec.modelName.trim()) ||
    undefined;

  if (type === "PLANNER_RESPONSE" || rec.plannerResponse !== undefined) {
    const inner = (rec.plannerResponse && typeof rec.plannerResponse === "object"
      ? rec.plannerResponse
      : rec) as Record<string, unknown>;
    const innerModel =
      (typeof inner.model === "string" && inner.model.trim()) ||
      model;
    const extracted = extractUsageFromRecord(inner);
    return {
      kind: "planner_response",
      ...(innerModel ? { model: innerModel } : {}),
      ...extracted,
    };
  }

  return { kind: "other", ...(model ? { model } : {}) };
}

export class ConversationActivityTailer {
  private readonly conversationId: string;
  private readonly stateRoot: string;
  private transcriptCursor: JsonlTailCursor | null = null;
  private readonly taskCursors = new Map<string, JsonlTailCursor>();

  constructor(conversationId: string, stateRoot = agyCliStateRoot(), skipExisting = false) {
    this.conversationId = conversationId;
    this.stateRoot = stateRoot;
    // Seek only files that already exist before the next prompt starts.
    if (skipExisting) this.readAvailable(true);
  }

  poll() {
    return this.readAvailable(false);
  }

  private readAvailable(seekToEnd: boolean): {
    responses: ParsedTranscriptLine[];
    backgroundLogs: Array<{ taskId: string; lines: string[]; skipped: number }>;
  } {
    const responses: ParsedTranscriptLine[] = [];
    const backgroundLogs: Array<{ taskId: string; lines: string[]; skipped: number }> = [];

    const txFile = resolveBrainTranscriptFile(this.conversationId, this.stateRoot);
    if (txFile) {
      if (!this.transcriptCursor || this.transcriptCursor.path !== txFile) {
        this.transcriptCursor = createTailCursor(txFile, seekToEnd);
      }
      for (const line of readTailLines(this.transcriptCursor)) {
        const parsed = parseTranscriptJsonlLine(line);
        if (parsed && parsed.kind === "planner_response") {
          responses.push(parsed);
        }
      }
    }

    const tasksDir = resolveTasksDir(this.conversationId, this.stateRoot);
    if (tasksDir) {
      try {
        for (const name of readdirSync(tasksDir)) {
          if (!name.endsWith(".log")) continue;
          const taskId = name.replace(/\.log$/, "");
          const filePath = join(tasksDir, name);
          let cursor = this.taskCursors.get(taskId);
          if (!cursor) {
            cursor = createTailCursor(filePath, seekToEnd);
            this.taskCursors.set(taskId, cursor);
          }
          const lines = readTailLines(cursor);
          if (lines.length > 0) {
            const MAX_BATCH = 60;
            const skipped = lines.length > MAX_BATCH ? lines.length - MAX_BATCH : 0;
            backgroundLogs.push({
              taskId,
              lines: skipped > 0 ? lines.slice(-MAX_BATCH) : lines,
              skipped,
            });
          }
        }
      } catch {
        // ignore task directory read race
      }
    }

    return { responses, backgroundLogs };
  }
}
