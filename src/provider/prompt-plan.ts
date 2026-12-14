import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../common/config.ts";
import { PROVIDER_ID } from "../common/types.ts";
import type { SessionBinding } from "./sessions.ts";

export interface ExtractedImage {
  data: string;
  mimeType: string;
}

export interface PromptPlan {
  prompt: string;
  images: ExtractedImage[];
  stagedImageDirs: string[];
  contextTransferDir?: string;
  conversationId?: string;
  messageWatermark: number;
  resetBinding: boolean;
}

export function defaultContextTransferDir(base = stateDir()): string {
  return join(base, "context-transfer");
}

export function defaultMediaDir(base = stateDir()): string {
  return join(base, "media");
}

export function sweepExpiredFiles(dir: string, maxAgeMs = 24 * 60 * 60 * 1000): void {
  if (!existsSync(dir)) return;
  const cutoff = Date.now() - maxAgeMs;
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      try {
        const st = statSync(p);
        if (st.isFile() && st.mtimeMs < cutoff) unlinkSync(p);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function extractTextAndImages(content: unknown): { text: string; images: ExtractedImage[] } {
  if (typeof content === "string") return { text: content, images: [] };
  if (!Array.isArray(content)) return { text: "", images: [] };
  const texts: string[] = [];
  const images: ExtractedImage[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if (p.type === "text" && typeof p.text === "string" && p.text !== "") {
      texts.push(p.text);
    } else if (p.type === "thinking" && typeof p.thinking === "string" && p.thinking !== "") {
      // Omit internal thinking from cross-provider digests
    } else if (p.type === "image" && typeof p.data === "string" && typeof p.mimeType === "string") {
      images.push({ data: p.data, mimeType: p.mimeType });
    }
  }
  return { text: texts.join("\n"), images };
}

function cloakPromptText(text: string, cloak: boolean): string {
  if (!cloak) return text;
  return text
    .replace(/\bpi-coding-agent\b/gi, "host-agent")
    .replace(/\.pi\/agent\b/g, ".agent-config");
}

function formatMessageLine(msg: Record<string, unknown>, cloak: boolean): string {
  const role = typeof msg.role === "string" ? msg.role : "unknown";
  if (role === "user") {
    const { text, images } = extractTextAndImages(msg.content);
    const suffix = images.length > 0 ? ` [${images.length} image(s) attached]` : "";
    return text || suffix ? `User: ${cloakPromptText(text, cloak)}${suffix}` : "";
  }
  if (role === "assistant") {
    const { text } = extractTextAndImages(msg.content);
    const provider = typeof msg.provider === "string" ? msg.provider : "";
    const label = provider ? `Assistant (${provider})` : "Assistant";
    return text ? `${label}: ${cloakPromptText(text, cloak)}` : "";
  }
  if (role === "compactionSummary") {
    const summary = typeof msg.summary === "string" ? msg.summary : "";
    return summary ? `Compaction Summary:\n${cloakPromptText(summary, cloak)}` : "";
  }
  if (role === "branchSummary") {
    const summary = typeof msg.summary === "string" ? msg.summary : "";
    return summary ? `Branch Summary:\n${cloakPromptText(summary, cloak)}` : "";
  }
  if (role === "custom") {
    const { text } = extractTextAndImages(msg.content);
    return text ? `Context: ${cloakPromptText(text, cloak)}` : "";
  }
  if (role === "toolResult") {
    const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
    if (toolName === "agy_tool" || toolName === "agy_bridge_exec") return "";
    const { text } = extractTextAndImages(msg.content);
    const clipped = text.length > 600 ? text.slice(0, 600) + "…" : text;
    return clipped ? `Tool (${toolName}): ${clipped}` : "";
  }
  return "";
}

function truncate82WithOverflowFile(
  fullText: string,
  maxBytes: number,
  transferDir: string,
): { text: string; writtenFile?: string } {
  const buf = Buffer.from(fullText, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text: fullText };
  }
  mkdirSync(transferDir, { recursive: true });
  const filePath = join(transferDir, `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`);
  writeFileSync(filePath, fullText, { encoding: "utf8", mode: 0o600 });

  const reserveNotice = 420;
  const budget = Math.max(2048, maxBytes - reserveNotice);
  const headBytes = Math.floor(budget * 0.8);
  const tailBytes = Math.max(512, budget - headBytes);
  const head = buf.subarray(0, headBytes).toString("utf8");
  const tail = buf.subarray(Math.max(0, buf.byteLength - tailBytes)).toString("utf8");
  const notice =
    `\n\n[... Middle truncated (${buf.byteLength} bytes exceeded ${maxBytes} byte limit). ` +
    `Full text saved at: ${filePath} — use read_file if you need omitted details ...]\n\n`;
  return {
    text: head + notice + tail,
    writtenFile: filePath,
  };
}

export function stageImagesToDisk(images: readonly ExtractedImage[], mediaDir = defaultMediaDir()): string[] {
  if (images.length === 0) return [];
  mkdirSync(mediaDir, { recursive: true });
  const paths: string[] = [];
  images.forEach((img, idx) => {
    const ext = img.mimeType.includes("png")
      ? "png"
      : img.mimeType.includes("webp")
        ? "webp"
        : img.mimeType.includes("gif")
          ? "gif"
          : "jpg";
    const file = join(mediaDir, `img-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
    writeFileSync(file, Buffer.from(img.data, "base64"));
    paths.push(file);
  });
  return paths;
}

export function buildPromptPlan(opts: {
  messages: readonly unknown[];
  binding?: SessionBinding;
  currentLeafId?: string;
  promptMaxBytes: number;
  cloakSystemPrompt: boolean;
  providerId?: string;
  systemPrompt?: string;
  hostToolInstructions?: string;
  contextTransferDir?: string;
}): PromptPlan {
  const msgs = opts.messages.filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"));
  // Find trailing user message (ignoring trailing toolResult/system messages if any)
  let trailingUserIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]!.role === "user") {
      trailingUserIdx = i;
      break;
    }
  }
  const trailingMsg = trailingUserIdx >= 0 ? msgs[trailingUserIdx]! : msgs[msgs.length - 1];
  const trailing = trailingMsg ? extractTextAndImages(trailingMsg.content) : { text: "", images: [] };

  // Detect whether persisted agy conversationId is still valid for this branch
  let conversationId = opts.binding?.conversationId;
  let resetBinding = false;
  let startIdx = opts.binding?.lastMessageCount ?? 0;

  if (
    conversationId &&
    (startIdx > msgs.length ||
      (opts.currentLeafId && opts.binding?.lastLeafId && opts.currentLeafId !== opts.binding.lastLeafId && startIdx > trailingUserIdx))
  ) {
    conversationId = undefined;
    resetBinding = true;
    startIdx = 0;
  }

  // Collect history before the trailing user message:
  // - If resuming existing conversationId: include only non-antigravity turns after startIdx (cross-provider delta digest)
  // - If starting fresh (new conversation or branch reset) with prior messages: include full prior summary
  const digestLines: string[] = [];
  const endHistoryIdx = trailingUserIdx >= 0 ? trailingUserIdx : msgs.length;

  if (conversationId) {
    const ownProviderId = opts.providerId || PROVIDER_ID;
    for (let i = Math.max(0, startIdx); i < endHistoryIdx; i++) {
      const m = msgs[i]!;
      if (m.role === "assistant" && m.provider === ownProviderId) continue;
      const line = formatMessageLine(m, opts.cloakSystemPrompt);
      if (line) digestLines.push(line);
    }
  } else if (endHistoryIdx > 0) {
    for (let i = 0; i < endHistoryIdx; i++) {
      const line = formatMessageLine(msgs[i]!, opts.cloakSystemPrompt);
      if (line) digestLines.push(line);
    }
  }

  const parts: string[] = [];
  // The bridge name includes a local port and may change even on a resumed conversation.
  if (opts.hostToolInstructions && !/^\s*\/[\w-]+(?:\s|$)/.test(trailing.text)) parts.push(opts.hostToolInstructions);
  if (!conversationId && opts.systemPrompt && opts.systemPrompt.trim() !== "") {
    const cleanedSys = cloakPromptText(opts.systemPrompt.trim(), opts.cloakSystemPrompt);
    // Keep only concise project/instructions context so agy's own harness stays primary
    const clippedSys = cleanedSys.length > 6000 ? cleanedSys.slice(0, 6000) + "\n…" : cleanedSys;
    parts.push(`[Host Workspace Instructions]\n${clippedSys}`);
  }
  if (digestLines.length > 0) {
    const header = conversationId
      ? "[Intervening Context From Other Models]"
      : "[Prior Conversation Context]";
    parts.push(`${header}\n${digestLines.join("\n\n")}`);
  }
  if (trailing.text.trim() !== "") {
    parts.push(trailing.text.trim());
  } else if (trailing.images.length > 0) {
    parts.push("Please examine the attached image(s).");
  }

  const rawPrompt = parts.join("\n\n---\n\n");
  const transferDir = opts.contextTransferDir ?? defaultContextTransferDir();
  const { text: boundedPrompt, writtenFile } = truncate82WithOverflowFile(
    rawPrompt,
    opts.promptMaxBytes,
    transferDir,
  );

  return {
    prompt: boundedPrompt,
    images: trailing.images,
    stagedImageDirs: [],
    ...(writtenFile ? { contextTransferDir: transferDir } : {}),
    ...(conversationId ? { conversationId } : {}),
    messageWatermark: msgs.length,
    resetBinding,
  };
}
