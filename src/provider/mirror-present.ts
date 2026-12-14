import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseChecklistSteps } from "../common/checklist.ts";
import { cleanToolOutput } from "../common/tool-output.ts";
import type { SeatRole } from "../common/types.ts";

export type MirrorFoldCategory = "read" | "search" | "bash" | "edit" | "custom" | "mcp";

export interface MirrorDiffData {
  filePath?: string;
  diff?: string;
  content?: string;
  previousContent?: string;
  fileExistedBeforeWrite?: boolean;
  headerLabel?: string;
}

export interface MirrorCallArgs {
  run: string;
  step: number;
  tool: string;
  input?: unknown;
  seat?: SeatRole;
  isOrchestrator?: boolean;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function pickString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}

export function unwrapAgyMcpName(toolName: string, input: unknown): { tool: string; server?: string; input: Record<string, unknown> } {
  const obj = asObj(input);
  const clean = toolName.trim();
  if (/^(?:call_mcp_tool|callMcpTool|call_mcp|mcp_call)$/i.test(clean)) {
    const innerTool = pickString(obj, "tool", "toolName", "name", "ToolName", "tool_name") ?? clean;
    const server = pickString(obj, "server", "serverName", "ServerName", "server_name");
    const innerArgs = asObj(obj.arguments ?? obj.Arguments ?? obj.args ?? obj.input);
    return { tool: innerTool, ...(server ? { server } : {}), input: innerArgs };
  }
  // agy uses single underscores. Only split that ambiguous form for our known server prefix.
  const namespaced = clean.match(/^mcp_(pi-agy-bridge-\d+)_(.+)$/i) ?? clean.match(/^mcp__(.+?)__(.+)$/i);
  if (namespaced) return { tool: namespaced[2]!, server: namespaced[1]!, input: obj };
  return { tool: clean, input: obj };
}

export function resolveMirrorCategory(args: unknown): MirrorFoldCategory {
  const a = asObj(args);
  const rawTool = typeof a.tool === "string" ? a.tool : "";
  const { tool, server } = unwrapAgyMcpName(rawTool, a.input);
  const norm = tool.toLowerCase();
  if (server || /^mcp[_-]/i.test(rawTool)) return "mcp";
  if (["read_file", "view_file", "read", "view_file_outline", "view_code_item"].includes(norm)) return "read";
  if (
    [
      "edit_file",
      "replace_file_content",
      "replace_in_file",
      "multi_replace_file_content",
      "write_file",
      "write_to_file",
      "create_file",
      "edit",
      "write",
    ].includes(norm)
  ) {
    return "edit";
  }
  if (["run_command", "bash", "execute_command", "sh", "shell", "ops_bash"].includes(norm)) return "bash";
  if (["grep_search", "grep", "find_by_name", "find", "list_dir", "ls", "glob", "search"].includes(norm)) {
    return "search";
  }
  return "custom";
}

export function resolveCanonicalToolName(args: unknown): string {
  const a = asObj(args);
  const rawTool = typeof a.tool === "string" ? a.tool : "";
  const { tool, server } = unwrapAgyMcpName(rawTool, a.input);
  const norm = tool.toLowerCase();
  if (server) return `mcp_${server}_${tool}`;
  if (["read_file", "view_file", "read"].includes(norm)) return "read";
  if (["edit_file", "replace_file_content", "replace_in_file", "multi_replace_file_content", "edit"].includes(norm))
    return "edit";
  if (["write_file", "write_to_file", "create_file", "write"].includes(norm)) return "write";
  if (["run_command", "bash", "execute_command", "sh", "shell", "ops_bash"].includes(norm)) return "bash";
  if (["grep_search", "grep"].includes(norm)) return "grep";
  if (["find_by_name", "find", "glob"].includes(norm)) return "find";
  if (["list_dir", "ls"].includes(norm)) return "ls";
  return tool || "agy_tool";
}

function shortenPath(p: string | undefined, maxLen = 48): string {
  if (!p || !p.trim()) return "…";
  const norm = p.replace(/\\/g, "/");
  if (norm.length <= maxLen) return norm;
  const tail = norm.slice(-maxLen);
  return `…${tail.startsWith("/") ? tail.slice(1) : tail}`;
}

export interface SimpleTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

export function formatMirrorCallLine(args: unknown, theme: SimpleTheme): string {
  const a = asObj(args);
  const rawTool = typeof a.tool === "string" ? a.tool : "tool";
  const seat = typeof a.seat === "string" ? (a.seat as SeatRole) : "unknown";
  const isOrch = a.isOrchestrator === true;
  const { tool, server, input } = unwrapAgyMcpName(rawTool, a.input);
  const cat = resolveMirrorCategory(args);
  const canon = resolveCanonicalToolName(args);

  const seatPrefix =
    isOrch && seat === "planner"
      ? `${theme.fg("accent", "[P]")} `
      : isOrch && seat === "executor"
        ? `${theme.fg("success", "[E]")} `
        : "";

  if (cat === "read") {
    const filePath = shortenPath(
      pickString(input, "AbsolutePath", "absolute_path", "TargetFile", "target_file", "path", "file_path", "Path"),
    );
    const start =
      typeof input.StartLine === "number"
        ? input.StartLine
        : typeof input.offset === "number"
          ? input.offset + 1
          : undefined;
    const end = typeof input.EndLine === "number" ? input.EndLine : undefined;
    const range = start !== undefined ? (end !== undefined ? `:${start}-${end}` : `:${start}`) : "";
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("read"))} ${theme.fg("accent", filePath)}${theme.fg("warning", range)}`;
  }

  if (cat === "edit") {
    const filePath = shortenPath(
      pickString(input, "TargetFile", "target_file", "path", "file_path", "Path", "AbsolutePath", "filename"),
    );
    const label = canon === "write" ? "write" : "edit";
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold(label))} ${theme.fg("accent", filePath)}`;
  }

  if (cat === "bash") {
    const cmd = (pickString(input, "CommandLine", "command_line", "command", "cmd", "Cmd") ?? "").replace(/\s+/g, " ").trim();
    const shortCmd = cmd.length > 76 ? `${cmd.slice(0, 75)}…` : cmd;
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("bash"))} ${theme.fg("accent", `$ ${shortCmd}`)}`;
  }

  if (cat === "search") {
    const scope = shortenPath(pickString(input, "SearchPath", "SearchDirectory", "path", "directory", "DirectoryPath") ?? ".");
    const pattern = pickString(input, "Query", "query", "Pattern", "pattern", "regex", "Regex");
    if (canon === "grep" && pattern) {
      return `${seatPrefix}${theme.fg("toolTitle", theme.bold("grep"))} ${theme.fg("accent", `/${pattern}/`)} ${theme.fg("muted", `in ${scope}`)}`;
    }
    if (canon === "find") {
      return `${seatPrefix}${theme.fg("toolTitle", theme.bold("find"))} ${theme.fg("accent", pattern ?? "…")} ${theme.fg("muted", `in ${scope}`)}`;
    }
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("ls"))} ${theme.fg("accent", scope)}`;
  }

  if (cat === "mcp") {
    const target = server ? `${server}:${tool}` : tool;
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("MCP"))} ${theme.fg("accent", target)}`;
  }

  const norm = tool.toLowerCase();
  if (norm === "update_steps" || norm === "todo_write") {
    const items = parseChecklistSteps(input);
    const done = items.filter((i) => i.status === "done").length;
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold(tool))} ${theme.fg("muted", `(${done}/${items.length})`)}`;
  }
  if (norm === "search_web" || norm === "web_search") {
    const q = pickString(input, "query", "Query") ?? "";
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("web_search"))} ${theme.fg("accent", q.slice(0, 64))}`;
  }
  if (norm === "web_fetch" || norm === "read_url_content" || norm === "fetch_url") {
    const u = pickString(input, "url", "Url", "URL") ?? "";
    return `${seatPrefix}${theme.fg("toolTitle", theme.bold("web_fetch"))} ${theme.fg("accent", u.slice(0, 64))}`;
  }

  const count = Object.keys(input).length;
  const suffix = count === 0 ? "" : ` (${count} ${count === 1 ? "arg" : "args"})`;
  return `${seatPrefix}${theme.fg("toolTitle", theme.bold(tool))}${theme.fg("muted", suffix)}`;
}

export function buildMirrorUnifiedDiff(oldText: string, newText: string, filePath: string): string {
  const oldLines = oldText === "" ? [] : oldText.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText === "" ? [] : newText.replace(/\r\n/g, "\n").split("\n");
  const out = [`--- a/${filePath}`, `+++ b/${filePath}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
  for (const l of oldLines) out.push(`-${l}`);
  for (const l of newLines) out.push(`+${l}`);
  return out.join("\n");
}

export function getGitHeadContent(filePath: string, cwd = process.cwd()): string | undefined {
  try {
    const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
    if (!existsSync(abs)) return undefined;
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      timeout: 2000,
    }).trim();
    if (!top) return undefined;
    const rel = relative(top, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) return undefined;
    return execFileSync("git", ["show", `HEAD:${rel}`], {
      cwd: top,
      encoding: "utf8",
      timeout: 2000,
    });
  } catch {
    return undefined;
  }
}

export function extractMirrorEditDiff(
  args: unknown,
  result: unknown,
  cwd = process.cwd(),
): MirrorDiffData | undefined {
  const a = asObj(args);
  const resObj = asObj(result);
  const details = asObj(resObj.details);

  const rawTool = typeof a.tool === "string" ? a.tool : "";
  const { tool, input } = unwrapAgyMcpName(rawTool, a.input);
  const filePath =
    (typeof details.filePath === "string" && details.filePath) ||
    pickString(input, "TargetFile", "target_file", "path", "file_path", "Path", "AbsolutePath", "filename");

  if (typeof details.diff === "string" && details.diff.trim() !== "") {
    return {
      filePath,
      diff: details.diff,
    };
  }

  const norm = tool.toLowerCase();
  if (["write_file", "write_to_file", "create_file", "write"].includes(norm)) {
    const content =
      (typeof details.nextContent === "string" ? details.nextContent : undefined) ??
      pickString(input, "CodeContent", "code_content", "content", "Content", "FileContents", "contents");
    if (content === undefined) return undefined;
    const previousContent =
      (typeof details.previousContent === "string" ? details.previousContent : undefined) ??
      (filePath ? getGitHeadContent(filePath, cwd) : undefined);
    const fileExistedBeforeWrite =
      typeof details.fileExistedBeforeWrite === "boolean"
        ? details.fileExistedBeforeWrite
        : previousContent !== undefined;
    return {
      filePath,
      content,
      previousContent,
      fileExistedBeforeWrite,
    };
  }

  // Edit tool with explicit TargetContent / ReplacementContent or ReplacementChunks
  const oldText = pickString(input, "TargetContent", "target_content", "old_string", "oldText", "OldString", "OldText", "Target");
  const newText = pickString(input, "ReplacementContent", "replacement_content", "new_string", "newText", "NewString", "NewText", "Replacement");
  if (oldText !== undefined || newText !== undefined) {
    const diff = buildMirrorUnifiedDiff(oldText ?? "", newText ?? "", filePath ?? "file");
    return { filePath, diff };
  }

  const chunks = Array.isArray(input.ReplacementChunks) ? input.ReplacementChunks : undefined;
  if (chunks && chunks.length > 0) {
    const hunks: string[] = [`--- a/${filePath ?? "file"}`, `+++ b/${filePath ?? "file"}`];
    for (const c of chunks) {
      const rec = asObj(c);
      const tc = typeof rec.TargetContent === "string" ? rec.TargetContent : "";
      const rc = typeof rec.ReplacementContent === "string" ? rec.ReplacementContent : "";
      const start = typeof rec.StartLine === "number" ? rec.StartLine : 1;
      const oldL = tc ? tc.split("\n") : [];
      const newL = rc ? rc.split("\n") : [];
      hunks.push(`@@ -${start},${oldL.length} +${start},${newL.length} @@`);
      for (const l of oldL) hunks.push(`-${l}`);
      for (const l of newL) hunks.push(`+${l}`);
    }
    return { filePath, diff: hunks.join("\n") };
  }

  return undefined;
}

export function cleanMirrorStepOutput(toolName: string, raw: string): { body: string; exitCode?: number } {
  return cleanToolOutput(toolName, raw);
}
