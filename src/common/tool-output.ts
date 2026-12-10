/** Strip agy CLI status envelopes (`Created At:` / `Completed At:` / `Command exited with code N`) and unwrap MCP payloads. */
export function cleanToolOutput(
  toolName: string,
  rawText: string,
): { body: string; exitCode?: number } {
  let text = rawText.replace(/\r\n/g, "\n").trimEnd();
  let exitCode: number | undefined;

  // Unwrap JSON CallToolResult if an MCP tool returned `{ content: [{ type: 'text', text }] }`
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (Array.isArray(parsed.content)) {
        const joined = parsed.content
          .map((c) => (c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string" ? (c as Record<string, unknown>).text as string : ""))
          .filter(Boolean)
          .join("\n");
        if (joined) text = joined.trimEnd();
      }
    } catch {
      // keep raw
    }
  }

  // Strip agy terminal/command wrapper envelope lines
  const lines = text.split("\n");
  const filtered: string[] = [];
  let skippingOutputHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^(?:Created|Completed) At:\s*/i.test(line)) {
      continue;
    }
    const exitMatch = line.match(/^Command exited with code (\d+)\s*\.?$/i);
    if (exitMatch) {
      exitCode = parseInt(exitMatch[1]!, 10);
      continue;
    }
    if (/^Command output:\s*$/i.test(line)) {
      skippingOutputHeader = true;
      continue;
    }
    if (skippingOutputHeader && line === "" && filtered.length === 0) {
      skippingOutputHeader = false;
      continue;
    }
    skippingOutputHeader = false;
    filtered.push(line);
  }

  const body = filtered.join("\n").trimEnd();
  if (/^(?:run_command|bash|sh|shell|execute_command)$/i.test(toolName) && exitCode === undefined) {
    const m = /\[exit code (\d+)\]/i.exec(text) ?? /The command exited with code (\d+)/i.exec(text);
    if (m?.[1]) exitCode = parseInt(m[1], 10);
  }
  return { body, ...(exitCode !== undefined ? { exitCode } : {}) };
}
