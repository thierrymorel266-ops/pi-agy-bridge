import { asRecord } from "../common/types.ts";
import type { ExposedMcpTool } from "./mcp-bridge.ts";

type Args = Record<string, unknown>;

/** Translate common question spellings only when the installed tool declares the destination field. */
function questionArgs(input: Args, properties: Args): Args {
  const args = { ...input };
  const rename = (...names: string[]) => {
    const target = names.find((name) => Object.hasOwn(properties, name));
    if (!target) return;
    for (const name of names) {
      if (name === target || !Object.hasOwn(args, name) || Object.hasOwn(properties, name)) continue;
      if (!Object.hasOwn(args, target)) args[target] = args[name];
      delete args[name];
    }
  };
  rename("question", "Question");
  rename("options", "Options");
  rename("allowMultiple", "multiSelect", "multi_select", "is_multi_select", "MultiSelect");
  rename("allowFreeform", "allow_freeform");
  const item = asRecord(asRecord(properties.options)?.items);
  const fields = asRecord(item?.properties);
  const keys = ["title", "label", "Title", "Label"];
  const titleKeys = keys.filter((key) => fields && Object.hasOwn(fields, key));
  const titleKey = titleKeys.length === 1 ? titleKeys[0] : undefined;
  if (Array.isArray(args.options) && (titleKey || item?.type === "string")) {
    args.options = args.options.map((option) => {
      if (typeof option === "string") return titleKey ? { [titleKey]: option } : option;
      const obj = asRecord(option);
      if (!obj || (titleKey && Object.hasOwn(obj, titleKey))) return option;
      const key = keys.find((k) => typeof obj[k] === "string");
      if (!key) return option;
      const { [key]: text, ...rest } = obj;
      return titleKey ? { ...rest, [titleKey]: text } : text;
    });
  }
  return args;
}

export function piToolArguments(tool: ExposedMcpTool, input: Args): Args {
  if (tool.piName !== "ask_user") return input;
  const props = asRecord(tool.inputSchema.properties);
  if (!props) return input;
  const batch = asRecord(props.questions);
  const itemProps = asRecord(asRecord(batch?.items)?.properties);
  const args = questionArgs(input, props);
  const questions = args.questions ?? args.Questions;
  if (Array.isArray(questions)) {
    const needsSingle = !batch || (typeof batch.minItems === "number" && batch.minItems > 1);
    if (questions.length === 1 && props.question && needsSingle) {
      const only = asRecord(questions[0]);
      if (only) {
        const { questions: _batch, Questions: _alias, ...shared } = args;
        return { ...shared, ...questionArgs(only, props) };
      }
    }
    if (itemProps) {
      delete args.Questions;
      args.questions = questions.map((q) => {
        const obj = asRecord(q);
        return obj ? questionArgs(obj, itemProps) : q;
      });
    }
  } else if (!props.question && itemProps?.question && typeof args.question === "string") {
    return { questions: [questionArgs(args, itemProps)] };
  }
  return args;
}

/** Only give Pi-specific scheduling advice for Pi's bundled subagent example. */
export function hostToolInstructions(server: string, tools: readonly ExposedMcpTool[]): string {
  const lines: string[] = [];
  for (const tool of tools) {
    if (tool.piName === "ask_user") {
      lines.push("For user decisions call ask_user separately using its current schema. Wait for the answer and respect cancellations and skipped questions. If unavailable, ask in chat.");
    }
    if (tool.piName === "subagent") {
      const p = asRecord(tool.inputSchema.properties);
      if (p?.agent && p.task && p.tasks && p.chain) {
        lines.push("For Pi delegation use subagent on this server. Choose one mode: agent + task, tasks for parallel work, or chain with {previous} for sequential work. Pi schedules the work and returns the completed result in this call.");
      }
    }
  }
  return lines.length
    ? `[Pi tools via MCP server ${server}]\nUse these tools only if available in this session.\n${lines.join("\n")}`
    : "";
}
