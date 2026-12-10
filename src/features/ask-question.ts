import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { asRecord } from "../common/types.ts";
import {
  describePermissionRequest,
  resolvePermissionOutcome,
  type AcpPermissionOutcome,
} from "../runtime/acp-protocol.ts";

export interface AgyQuestionItem {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
}

export function extractAgyQuestions(rawInput: unknown): AgyQuestionItem[] {
  const obj = asRecord(rawInput);
  if (!obj) return [];
  const rawList = obj.questions ?? obj.Questions;
  if (!Array.isArray(rawList)) return [];
  const out: AgyQuestionItem[] = [];
  for (const item of rawList) {
    const r = asRecord(item);
    if (!r) continue;
    const question = typeof r.question === "string" ? r.question.trim() : "";
    if (!question) continue;
    const header = typeof r.header === "string" ? r.header.trim() : undefined;
    const multiSelect = r.multiSelect === true || r.multi_select === true || r.is_multi_select === true;
    const rawOpts = Array.isArray(r.options) ? r.options : [];
    const options = rawOpts
      .map((o) => {
        if (typeof o === "string") return { label: o.trim() };
        const rec = asRecord(o);
        const label = typeof rec?.label === "string" ? rec.label.trim() : "";
        const description = typeof rec?.description === "string" ? rec.description.trim() : undefined;
        return label ? { label, ...(description ? { description } : {}) } : null;
      })
      .filter((o): o is { label: string; description?: string } => o !== null);
    out.push({ question, ...(header ? { header } : {}), options, ...(multiSelect ? { multiSelect } : {}) });
  }
  return out;
}

export async function promptQuestionViaPiUi(
  ui: ExtensionUIContext | undefined,
  params: Record<string, unknown>,
): Promise<AcpPermissionOutcome | null> {
  if (!ui) return null;
  const desc = describePermissionRequest(params);
  if (!/ask_question|ask_user/i.test(desc.toolName)) return null;

  const questions = extractAgyQuestions(desc.rawInput);
  if (questions.length > 0) {
    const first = questions[0]!;
    if (first.options.length > 0) {
      const labels = first.options.map((o) => (o.description ? `${o.label} — ${o.description}` : o.label));
      const choice = await ui.select(first.question, labels);
      if (choice === undefined) return resolvePermissionOutcome(params, "cancel");
      return resolvePermissionOutcome(params, "allow");
    }
    const ans = await ui.input(first.question);
    if (ans === undefined) return resolvePermissionOutcome(params, "cancel");
    return resolvePermissionOutcome(params, "allow");
  }

  const confirmed = await ui.confirm(
    `Antigravity permission: ${desc.toolName}`,
    desc.reason ?? "Allow tool call?",
  );
  return resolvePermissionOutcome(params, confirmed ? "allow" : "deny");
}
