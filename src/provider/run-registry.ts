import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { AgyToolStep, RawUsage, SeatRole } from "../common/types.ts";

const MAX_PRE_EDIT_SNAPSHOT_BYTES = 512 * 1024;
const MAX_RECORDINGS = 32;

export interface RecordedToolStep extends AgyToolStep {
  stepIndex: number;
  previousContent?: string;
  fileExistedBeforeWrite?: boolean;
  filePath?: string;
}

export class RunRecording {
  readonly runId: string;
  readonly cwd: string;
  readonly isOrchestrator: boolean;
  readonly steps: RecordedToolStep[] = [];
  private readonly callIdToStepIndex = new Map<string, number>();

  constructor(
    runId: string,
    cwd: string,
    isOrchestrator: boolean,
  ) {
    this.runId = runId;
    this.cwd = cwd;
    this.isOrchestrator = isOrchestrator;
  }

  noteStart(step: AgyToolStep): RecordedToolStep {
    const existingIdx = this.callIdToStepIndex.get(step.callId);
    if (existingIdx !== undefined) {
      const existing = this.steps[existingIdx]!;
      if (step.args !== undefined) existing.args = step.args;
      if (step.seat) existing.seat = step.seat;
      if (step.model) existing.model = step.model;
      return existing;
    }

    const filePath = extractCandidatePath(step.args);
    let previousContent: string | undefined;
    let fileExistedBeforeWrite: boolean | undefined;
    if (filePath && isEditOrWriteToolName(step.name)) {
      const snap = trySnapshotFile(filePath, this.cwd);
      previousContent = snap.content;
      fileExistedBeforeWrite = snap.existed;
    }

    const rec: RecordedToolStep = {
      ...step,
      stepIndex: this.steps.length,
      ...(filePath ? { filePath } : {}),
      ...(previousContent !== undefined ? { previousContent } : {}),
      ...(fileExistedBeforeWrite !== undefined ? { fileExistedBeforeWrite } : {}),
    };
    this.callIdToStepIndex.set(step.callId, rec.stepIndex);
    this.steps.push(rec);
    return rec;
  }

  noteFinish(step: AgyToolStep): RecordedToolStep {
    const rec = this.noteStart(step);
    rec.name = step.name || rec.name;
    if (step.args !== undefined) rec.args = step.args;
    if (step.output !== undefined) rec.output = step.output;
    if (step.error !== undefined) rec.error = step.error;
    if (step.status !== undefined) rec.status = step.status;
    if (step.seat) rec.seat = step.seat;
    if (step.model) rec.model = step.model;
    return rec;
  }

  stepAt(index: number): RecordedToolStep | null {
    return index >= 0 && index < this.steps.length ? (this.steps[index] ?? null) : null;
  }
}

export interface PendingBridgeToolCall {
  callId: string;
  piToolName: string;
  rawArgs: Record<string, unknown>;
  isDirectActive: boolean;
  resolve: (result: { ok: boolean; text: string; isError: boolean }) => void;
  reject: (err: Error) => void;
}

export type TurnQueueItem =
  | { kind: "stream_chunk"; chunkKind: "text" | "thought"; delta: string }
  | { kind: "mirror_tool"; stepIndex: number; step: RecordedToolStep }
  | { kind: "bridge_tool"; bridgeCall: PendingBridgeToolCall }
  | { kind: "turn_done"; ok: boolean; conversationId?: string; error?: string; usage?: RawUsage }
  | { kind: "turn_abort"; reason: string };

export class ActiveTurnController {
  readonly sessionKey: string;
  readonly runId: string;
  readonly recording: RunRecording;
  readonly abortController: AbortController;
  readonly queue: TurnQueueItem[] = [];
  private waiters: Array<() => void> = [];
  private readonly pendingBridgeCalls = new Map<string, PendingBridgeToolCall>();
  declaredTools?: ReadonlySet<string>;
  awaitingToolCallId?: string;
  messageWatermark = 0;
  hasBridgedTool = false;
  finished = false;
  conversationId?: string;
  finalUsage?: RawUsage;
  activeSeat: SeatRole = "unknown";
  activeModel = "";

  constructor(
    sessionKey: string,
    runId: string,
    recording: RunRecording,
    abortController: AbortController,
  ) {
    this.sessionKey = sessionKey;
    this.runId = runId;
    this.recording = recording;
    this.abortController = abortController;
  }

  enqueue(item: TurnQueueItem): void {
    if (this.abortController.signal.aborted && item.kind !== "turn_abort") return;
    if (item.kind === "turn_done") {
      this.finished = true;
      for (const id of this.pendingBridgeCalls.keys()) this.rejectBridgeCall(id, item.error || "Antigravity turn ended");
    }
    this.queue.push(item);
    const w = this.waiters.splice(0);
    for (const wake of w) wake();
  }

  async nextEvent(): Promise<TurnQueueItem> {
    while (this.queue.length === 0) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    return this.queue.shift()!;
  }

  registerBridgeCall(callId: string, call: PendingBridgeToolCall): void {
    this.hasBridgedTool = true;
    this.pendingBridgeCalls.set(callId, call);
    this.enqueue({ kind: "bridge_tool", bridgeCall: call });
  }

  resolveBridgeResult(toolCallId: string, outcome: { ok: boolean; text: string; isError: boolean }): boolean {
    const call = this.pendingBridgeCalls.get(toolCallId);
    if (!call) return false;
    this.pendingBridgeCalls.delete(toolCallId);
    call.resolve(outcome);
    return true;
  }

  rejectBridgeCall(toolCallId: string, reason: string): void {
    const call = this.pendingBridgeCalls.get(toolCallId);
    if (!call) return;
    this.pendingBridgeCalls.delete(toolCallId);
    const index = this.queue.findIndex((item) => item.kind === "bridge_tool" && item.bridgeCall === call);
    if (index >= 0) this.queue.splice(index, 1);
    call.reject(new Error(reason));
  }

  private outerSignal?: AbortSignal;
  private readonly abortFromHost = () => this.cancelAllPending("Aborted by user");

  watchAbort(signal?: AbortSignal): void {
    if (signal === this.outerSignal) return;
    this.outerSignal?.removeEventListener("abort", this.abortFromHost);
    this.outerSignal = signal;
    if (signal?.aborted) this.abortFromHost();
    else signal?.addEventListener("abort", this.abortFromHost, { once: true });
  }

  cancelAllPending(reason: string): void {
    if (this.abortController.signal.aborted) return;
    this.finished = true;
    this.queue.length = 0;
    for (const call of this.pendingBridgeCalls.values()) {
      call.reject(new Error(reason));
    }
    this.pendingBridgeCalls.clear();
    this.abortController.abort();
    this.enqueue({ kind: "turn_abort", reason });
  }
}

export class RunRegistry {
  private readonly runs = new Map<string, RunRecording>();
  private readonly activeTurns = new Map<string, ActiveTurnController>();

  createRecording(runId: string, cwd: string, isOrchestrator: boolean): RunRecording {
    const rec = new RunRecording(runId, cwd, isOrchestrator);
    this.runs.set(runId, rec);
    while (this.runs.size > MAX_RECORDINGS) {
      const oldest = this.runs.keys().next();
      if (oldest.done) break;
      this.runs.delete(oldest.value);
    }
    return rec;
  }

  get(runId: string): RunRecording | undefined {
    return this.runs.get(runId);
  }

  setActiveTurn(sessionKey: string, turn: ActiveTurnController): void {
    this.activeTurns.set(sessionKey, turn);
    turn.abortController.signal.addEventListener("abort", () => this.clearActiveTurn(sessionKey, turn), { once: true });
  }

  getActiveTurn(sessionKey: string): ActiveTurnController | undefined {
    return this.activeTurns.get(sessionKey);
  }

  clearActiveTurn(sessionKey: string, turn: ActiveTurnController): void {
    if (this.activeTurns.get(sessionKey) === turn) {
      turn.watchAbort(undefined);
      this.activeTurns.delete(sessionKey);
    }
  }

  cancelAllActiveTurns(reason: string): void {
    for (const turn of this.activeTurns.values()) {
      turn.cancelAllPending(reason);
    }
    this.activeTurns.clear();
  }
}

function isEditOrWriteToolName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return [
    "edit_file",
    "replace_file_content",
    "replace_in_file",
    "multi_replace_file_content",
    "write_file",
    "write_to_file",
    "create_file",
    "edit",
    "write",
  ].includes(n);
}

function extractCandidatePath(args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const r = args as Record<string, unknown>;
  for (const k of ["TargetFile", "target_file", "path", "file_path", "Path", "FilePath", "AbsolutePath", "filename"]) {
    const v = r[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return undefined;
}

function trySnapshotFile(filePath: string, cwd: string): { existed: boolean; content?: string } {
  const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  if (!existsSync(abs)) return { existed: false };
  try {
    const st = statSync(abs);
    if (!st.isFile()) return { existed: false };
    if (st.size > MAX_PRE_EDIT_SNAPSHOT_BYTES) return { existed: true };
    return { existed: true, content: readFileSync(abs, "utf8") };
  } catch {
    return { existed: false };
  }
}
