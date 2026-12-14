import { parseChecklistSteps } from "../../common/checklist.ts";
import { seatForModel, shortModelName } from "../../common/seat.ts";
import type { SeatRole } from "../../common/types.ts";
import { formatMirrorCallLine, unwrapAgyMcpName } from "../../provider/mirror-present.ts";

const MAX_STEPS = 120;
const MAX_SESSIONS = 8;
const MAX_PLAN_CHARS = 12_000;
const MAX_BRIEF_CHARS = 120;
const MAX_BACKGROUND_LINES = 40;

const PLAIN_THEME = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
};

export type OrchestrationStepState = "ACTIVE" | "DONE" | "ERROR" | "CANCELED";
export type OrchestrationTodoState = "pending" | "in_progress" | "done";

export interface OrchestrationSeat {
  role: SeatRole;
  model: string;
  short: string;
  calls: number;
  contextTokens?: number;
  cacheReadTokens?: number;
  inputTokens: number;
  outputTokens: number;
  lastAt: number;
}

export interface OrchestrationStep {
  seq: number;
  callId: string;
  tool: string;
  brief: string;
  seat: SeatRole;
  model?: string;
  state: OrchestrationStepState;
  startedAt: number;
  endedAt?: number;
}

export interface OrchestrationTodo {
  text: string;
  state: OrchestrationTodoState;
}

export interface OrchestrationSubagent {
  conversationId: string;
  role: string;
  typeName: string;
  running: boolean;
  lastAction: string;
  startedAt: number;
  lastAt: number;
}

export interface OrchestrationBackground {
  taskId: string;
  lines: string[];
  skipped: number;
  updatedAt: number;
}

export interface OrchestrationSnapshot {
  session: string;
  conversationId: string;
  live: boolean;
  isOrchestrator: boolean;
  orchestratorModel?: string;
  seats: OrchestrationSeat[];
  steps: OrchestrationStep[];
  todos: OrchestrationTodo[];
  plan?: { text: string; at: number };
  mode?: string;
  title?: string;
  context: { used?: number; size?: number; seat?: SeatRole; at: number };
  subagents: OrchestrationSubagent[];
  background: OrchestrationBackground[];
  updatedAt: number;
}

function normalizeStepState(raw: unknown): OrchestrationStepState {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "" || s === "ACTIVE" || s === "PENDING" || s === "IN_PROGRESS" || s === "RUNNING") return "ACTIVE";
  if (s === "ERROR" || s === "FAILED" || s === "FAILURE") return "ERROR";
  if (s === "CANCELED" || s === "CANCELLED") return "CANCELED";
  return "DONE";
}

function briefForTool(tool: string, args: unknown): string {
  try {
    const line = formatMirrorCallLine({ tool, input: args }, PLAIN_THEME).replace(/\s+/g, " ").trim();
    return line.length > MAX_BRIEF_CHARS ? `${line.slice(0, MAX_BRIEF_CHARS - 1)}…` : line;
  } catch {
    return tool.slice(0, MAX_BRIEF_CHARS);
  }
}

export class OrchestrationLedger {
  readonly session: string;
  private readonly onChange: (snapshot: OrchestrationSnapshot) => void;
  conversationId: string;
  live = false;
  isOrchestrator = false;
  orchestratorModel?: string;
  private readonly seats = new Map<string, OrchestrationSeat>();
  private readonly steps: OrchestrationStep[] = [];
  private readonly openByCallId = new Map<string, OrchestrationStep>();
  private todos: OrchestrationTodo[] = [];
  private plan?: { text: string; at: number };
  private mode?: string;
  private title?: string;
  private context: { used?: number; size?: number; seat?: SeatRole; at: number } = { at: 0 };
  private trackSubagents = true;
  private readonly subagents = new Map<string, OrchestrationSubagent>();
  private readonly background = new Map<string, OrchestrationBackground>();
  private seqCounter = 0;
  private lastSeat: SeatRole = "unknown";
  private lastModel = "";
  private touchedAt = Date.now();

  constructor(
    session: string,
    conversationId: string,
    onChange: (snapshot: OrchestrationSnapshot) => void,
  ) {
    this.session = session;
    this.conversationId = conversationId;
    this.onChange = onChange;
  }

  private emit(): void {
    this.touchedAt = Date.now();
    this.onChange(this.snapshot());
  }

  beginTurn(orchestratorModel?: string, trackSubagents = true): void {
    this.trackSubagents = trackSubagents;
    if (!trackSubagents) this.subagents.clear();
    this.live = true;
    this.isOrchestrator = Boolean(orchestratorModel);
    if (orchestratorModel) this.orchestratorModel = orchestratorModel;
    this.emit();
  }

  setConversationId(id: string): void {
    if (!id || id === this.conversationId) return;
    this.conversationId = id;
    this.emit();
  }

  settle(state: "DONE" | "ERROR" | "CANCELED" = "DONE"): void {
    if (!this.live) return;
    this.live = false;
    for (const step of this.openByCallId.values()) {
      step.state = state;
      step.endedAt = Date.now();
    }
    this.openByCallId.clear();
    for (const agent of this.subagents.values()) {
      if (!agent.running) continue;
      agent.running = false;
      agent.lastAction = state.toLowerCase();
      agent.lastAt = Date.now();
    }
    this.emit();
  }

  noteSeatResponse(input: {
    role?: SeatRole;
    model: string;
    contextTokens?: number;
    cacheReadTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
  }): void {
    const role = input.role ?? seatForModel(input.model);
    const key = `${role}:${input.model}`;
    const existing = this.seats.get(key) ?? {
      role,
      model: input.model,
      short: shortModelName(input.model),
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      lastAt: 0,
    };
    existing.calls += 1;
    if (input.contextTokens !== undefined) existing.contextTokens = input.contextTokens;
    if (input.cacheReadTokens !== undefined) existing.cacheReadTokens = input.cacheReadTokens;
    if (input.inputTokens !== undefined) existing.inputTokens += input.inputTokens;
    if (input.outputTokens !== undefined) existing.outputTokens += input.outputTokens;
    existing.lastAt = Date.now();
    this.seats.set(key, existing);
    this.lastSeat = role;
    this.lastModel = input.model;
    this.emit();
  }

  noteContext(used?: number, size?: number): void {
    this.context = {
      ...(used !== undefined ? { used } : this.context.used !== undefined ? { used: this.context.used } : {}),
      ...(size !== undefined ? { size } : this.context.size !== undefined ? { size: this.context.size } : {}),
      ...(this.lastSeat !== "unknown" ? { seat: this.lastSeat } : {}),
      at: Date.now(),
    };
    this.emit();
  }

  noteToolStep(input: {
    callId: string;
    tool: string;
    args?: unknown;
    seat?: SeatRole;
    model?: string;
    state?: string;
  }): void {
    const state = normalizeStepState(input.state);
    const unwrapped = unwrapAgyMcpName(input.tool, input.args);
    const effTool = unwrapped.tool.toLowerCase();

    if (effTool === "update_steps" || effTool === "todo_write") {
      const items = parseChecklistSteps(unwrapped.input);
      if (items.length > 0) {
        this.todos = items.map((it) => ({ text: it.title, state: it.status }));
      }
    }
    if (effTool === "exit_plan_mode" || effTool === "write_plan") {
      const p = unwrapped.input.plan ?? unwrapped.input.Plan ?? unwrapped.input.text;
      if (typeof p === "string" && p.trim()) this.notePlan(p);
    }
    if (this.trackSubagents && effTool === "invoke_subagent") {
      const prior = this.subagents.get(input.callId);
      const role = typeof unwrapped.input.Role === "string" ? unwrapped.input.Role : prior?.role ?? "subagent";
      const typeName = typeof unwrapped.input.TypeName === "string" ? unwrapped.input.TypeName : prior?.typeName ?? "agent";
      const id = input.callId;
      this.subagents.set(id, {
        conversationId: id,
        role,
        typeName,
        running: state === "ACTIVE",
        lastAction: state === "ACTIVE" ? "running" : state.toLowerCase(),
        startedAt: prior?.startedAt ?? Date.now(),
        lastAt: Date.now(),
      });
    }

    const seat = input.seat && input.seat !== "unknown" ? input.seat : this.lastSeat;
    const model = input.model || this.lastModel || undefined;
    const open = this.openByCallId.get(input.callId);
    if (open) {
      open.state = state;
      if (input.args !== undefined) open.brief = briefForTool(input.tool, input.args);
      if (state !== "ACTIVE") {
        open.endedAt = Date.now();
        this.openByCallId.delete(input.callId);
      }
      this.emit();
      return;
    }

    const now = Date.now();
    const step: OrchestrationStep = {
      seq: ++this.seqCounter,
      callId: input.callId,
      tool: input.tool,
      brief: briefForTool(input.tool, input.args),
      seat,
      ...(model ? { model } : {}),
      state,
      startedAt: now,
      ...(state !== "ACTIVE" ? { endedAt: now } : {}),
    };
    this.steps.push(step);
    if (state === "ACTIVE") this.openByCallId.set(input.callId, step);
    if (this.steps.length > MAX_STEPS) {
      this.steps.splice(0, this.steps.length - MAX_STEPS);
    }
    this.emit();
  }

  notePlanEntries(entries: Array<{ text: string; state: OrchestrationTodoState }>): void {
    if (entries.length === 0) return;
    this.todos = entries;
    this.emit();
  }

  notePlan(text: string): void {
    const body = text.trim();
    if (!body) return;
    this.plan = {
      text: body.length > MAX_PLAN_CHARS ? `${body.slice(0, MAX_PLAN_CHARS)}\n\n…` : body,
      at: Date.now(),
    };
    this.emit();
  }

  noteMode(modeId: string): void {
    if (!modeId.trim()) return;
    this.mode = modeId.trim();
    this.emit();
  }

  noteTitle(title: string): void {
    if (!title.trim()) return;
    this.title = title.trim();
    this.emit();
  }

  noteBackground(taskId: string, lines: readonly string[], skipped = 0): void {
    const id = taskId || "task";
    let entry = this.background.get(id);
    if (!entry) {
      entry = { taskId: id, lines: [], skipped: 0, updatedAt: 0 };
      this.background.set(id, entry);
    }
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) entry.lines.push(trimmed);
    }
    if (entry.lines.length > MAX_BACKGROUND_LINES) {
      entry.lines.splice(0, entry.lines.length - MAX_BACKGROUND_LINES);
    }
    entry.skipped += Math.max(0, skipped);
    entry.updatedAt = Date.now();
    this.emit();
  }

  snapshot(): OrchestrationSnapshot {
    return {
      session: this.session,
      conversationId: this.conversationId,
      live: this.live,
      isOrchestrator: this.isOrchestrator,
      ...(this.orchestratorModel ? { orchestratorModel: this.orchestratorModel } : {}),
      seats: [...this.seats.values()].sort((a, b) => a.role.localeCompare(b.role)),
      steps: [...this.steps],
      todos: [...this.todos],
      ...(this.plan ? { plan: { ...this.plan } } : {}),
      ...(this.mode ? { mode: this.mode } : {}),
      ...(this.title ? { title: this.title } : {}),
      context: { ...this.context },
      subagents: [...this.subagents.values()],
      background: [...this.background.values()].map((b) => ({ ...b, lines: [...b.lines] })),
      updatedAt: this.touchedAt,
    };
  }
}

export class OrchestrationHub {
  private readonly ledgers = new Map<string, OrchestrationLedger>();
  private readonly listeners = new Set<(snapshot: OrchestrationSnapshot) => void>();
  private latestSessionKey = "";

  attach(sessionKey: string, conversationId: string, isOrchestrator: boolean): OrchestrationLedger {
    const key = sessionKey || "default";
    this.latestSessionKey = key;
    let ledger = this.ledgers.get(key);
    if (!ledger) {
      ledger = new OrchestrationLedger(key, conversationId, (snap) => {
        for (const fn of [...this.listeners]) {
          try {
            fn(snap);
          } catch {
            // ignore
          }
        }
      });
      this.ledgers.set(key, ledger);
    } else {
      if (conversationId) ledger.setConversationId(conversationId);
      // refresh LRU
      this.ledgers.delete(key);
      this.ledgers.set(key, ledger);
    }
    ledger.isOrchestrator = isOrchestrator;
    while (this.ledgers.size > MAX_SESSIONS) {
      const oldest = this.ledgers.keys().next();
      if (oldest.done || oldest.value === key) break;
      this.ledgers.delete(oldest.value);
    }
    return ledger;
  }

  snapshot(sessionKey?: string): OrchestrationSnapshot | null {
    const key = sessionKey || this.latestSessionKey;
    if (!key) return null;
    return this.ledgers.get(key)?.snapshot() ?? null;
  }

  subscribe(listener: (snapshot: OrchestrationSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clear(): void {
    this.ledgers.clear();
    this.latestSessionKey = "";
  }
}
