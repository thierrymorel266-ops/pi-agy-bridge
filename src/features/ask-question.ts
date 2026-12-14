import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { asRecord } from "../common/types.ts";
import type { AcpFormResult, AcpFormValue } from "../runtime/acp-protocol.ts";

type Dialogs = Pick<ExtensionUIContext, "input" | "select">;
type Schema = Record<string, unknown>;
type Choice = { value: string | number | boolean; label: string };
const SKIP = "跳过此项";
const DONE = "完成选择";

// Titles are for display only. Return the original enum values, even for duplicate titles.
function choicesFor(schema: Schema): Choice[] | undefined {
  const entries = schema.oneOf ?? schema.anyOf ?? schema.enum;
  if (!Array.isArray(entries)) return undefined;
  const titles = Array.isArray(schema.enumNames) ? schema.enumNames : [];
  const choices: Choice[] = [];
  for (const [index, entry] of entries.entries()) {
    const item = asRecord(entry);
    const value = item ? item.const : entry;
    if (typeof value !== "string" && typeof value !== "boolean" && typeof value !== "number") return [];
    const expected = schema.type ?? "string";
    if (expected === "integer" ? !Number.isSafeInteger(value) : typeof value !== expected) return [];
    const title = item?.title ?? titles[index];
    const detail = typeof item?.description === "string" ? ` — ${item.description}` : "";
    choices.push({ value, label: `${index + 1}. ${typeof title === "string" ? title : value}${detail}` });
  }
  return choices;
}

// Validate the whole schema before opening any dialog. An unsupported later
// question must not discard earlier answers after the user has typed them.
function parseField(key: string, raw: unknown, optional: boolean) {
  const field = asRecord(raw);
  if (!field || typeof field.type !== "string" || !["string", "integer", "number", "boolean", "array"].includes(field.type)) return null;
  const isArray = field.type === "array";
  const source = isArray ? asRecord(field.items) : field;
  if (!source) return null;
  const choices = choicesFor(source);
  if (choices?.length === 0 || (isArray && !choices)) return null;
  if (choices && new Set(choices.map((choice) => choice.value)).size !== choices.length) return null;
  const min = isArray ? field.minItems : field.type === "string" ? field.minLength : field.minimum;
  const max = isArray ? field.maxItems : field.type === "string" ? field.maxLength : field.maximum;
  if (typeof min === "number" && typeof max === "number" && min > max) return null;
  if (isArray && choices && (choices.some((c) => typeof c.value !== "string") || (typeof min === "number" && min > choices.length))) return null;
  return { field, choices, key, optional };
}

function parseInput(value: string, field: Schema): AcpFormValue | undefined {
  if (field.type === "string") {
    const length = [...value].length;
    if (typeof field.minLength === "number" && length < field.minLength) return undefined;
    if (typeof field.maxLength === "number" && length > field.maxLength) return undefined;
    return value;
  }
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || (field.type === "integer" && !Number.isSafeInteger(number))) return undefined;
  if (typeof field.minimum === "number" && number < field.minimum) return undefined;
  if (typeof field.maximum === "number" && number > field.maximum) return undefined;
  return number;
}

/** ACP elicitation/create is a form. session/request_permission never carries answers. */
export async function promptQuestionViaPiUi(
  ui: Dialogs | undefined,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AcpFormResult | undefined> {
  if (!ui || signal?.aborted) return { action: "cancel" };
  const schema = asRecord(params.requestedSchema);
  const properties = asRecord(schema?.properties);
  if ((params.mode ?? "form") !== "form" || schema?.type !== "object" || !properties) return undefined;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  if ([...required].some((key) => typeof key !== "string" || !Object.hasOwn(properties, key))) return undefined;
  const title = `Antigravity · ${typeof params.message === "string" ? params.message : "请回答"}`;
  const fields = Object.entries(properties).map(([key, raw]) => parseField(key, raw, !required.has(key)));
  const supported = fields.filter((f) => f !== null);
  if (supported.length !== fields.length) return undefined;
  const opts = { signal };
  while (!signal?.aborted) {
    const answers: Record<string, AcpFormValue> = Object.create(null);
    for (const { field, key, optional, choices } of supported) {
      const prompt = [title, field.title || key, field.description].filter(Boolean).join("\n");
      if (field.type === "array" && choices) {
        const min = typeof field.minItems === "number" ? field.minItems : 0;
        const max = typeof field.maxItems === "number" ? field.maxItems : choices.length;
        const selected = new Set<string>();
        while (!signal?.aborted) {
          const labels = choices.map((c) => `${selected.has(String(c.value)) ? "✓" : "○"} ${c.label}`);
          if (selected.size >= min) labels.push(DONE);
          if (optional) labels.push(SKIP);
          const reply = await ui.select(`${prompt}\n可多选，最多 ${max} 项`, labels, opts);
          if (reply === undefined) return { action: "cancel" };
          if (reply === SKIP && optional) break;
          if (reply === DONE && selected.size >= min) {
            answers[key] = [...selected];
            break;
          }
          const item = choices[labels.indexOf(reply)];
          if (!item || typeof item.value !== "string") return { action: "cancel" };
          if (!selected.delete(item.value) && selected.size < max) selected.add(item.value);
        }
      } else if (choices || field.type === "boolean") {
        const labels = choices ? choices.map((c) => c.label) : ["是", "否"];
        if (optional) labels.push(SKIP);
        const reply = await ui.select(prompt, labels, opts);
        if (reply === undefined || !labels.includes(reply)) return { action: "cancel" };
        if (reply !== SKIP) answers[key] = choices ? choices[labels.indexOf(reply)]!.value : reply === "是";
      } else {
        const hint = field.type === "string" ? "文本" : field.type === "integer" ? "整数" : "数字";
        const limits = [field.minimum ?? field.minLength, field.maximum ?? field.maxLength];
        const range = limits.some((v) => v !== undefined) ? ` (${limits[0] ?? ""}–${limits[1] ?? ""})` : "";
        let error = "";
        while (!signal?.aborted) {
          const reply = await ui.input(prompt + error, `${hint}${range}${optional ? "，留空跳过" : ""}`, opts);
          if (reply === undefined) return { action: "cancel" };
          if (optional && !reply) break;
          const parsed = parseInput(reply, field);
          if (parsed !== undefined) {
            answers[key] = parsed;
            break;
          }
          error = "\n输入无效，请检查类型和范围。";
        }
      }
      if (signal?.aborted) return { action: "cancel" };
    }
    const review = Object.entries(answers).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join("\n");
    const decision = await ui.select(`${title}\n${review}`, ["提交", "修改", "拒绝"], opts);
    if (signal?.aborted || !decision) return { action: "cancel" };
    if (decision === "提交") return { action: "accept", content: { ...answers } };
    if (decision !== "修改") return { action: "decline" };
  }
  return { action: "cancel" };
}
