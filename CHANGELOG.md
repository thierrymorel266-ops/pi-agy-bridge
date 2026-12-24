# Changelog

## [0.1.5] - 2026-12-24

- Stop waiting for `agy models` during Pi startup and cache-only refreshes. Start with cached or built-in models and refresh missing or stale catalogs in the background.

## [0.1.4] - 2026-12-14

- Move the npm package to `@thierrymorel266/pi-agy-bridge`. The GitHub installation source and runtime behavior are unchanged.

## [0.1.3] - 2026-12-14

- Separate ACP form elicitation from tool permissions. Pi question extensions now own their dialogs and return answers once. Adapt common option and multi-select spellings to the declared `ask_user` schema.
- Preserve the single, parallel and chained calls of Pi's bundled `subagent` example. Respect restricted worker tool sets and avoid duplicate MCP tool cards.
- Fix stale tool availability, interrupted turns, duplicated answers and usage on resume, CLI final response delivery and failure reporting. Keep concurrent CLI bridge settings separate and refresh cached ACP sessions when their MCP server attachment changes.
- Serialize session index updates across Pi workers to prevent lost conversation bindings during parallel subagent runs.
- Refresh the console's MCP tool list after changes, preserve hidden disabled entries and keep orchestration events scoped to the current Pi session.

## [0.1.2] - 2026-12-10

- Extract `tool_info.parameters` and `tool_info.output` (plus `tool_info.error`) from `agy --output-format stream-json` tool step updates so mirrored `agy_tool` cards carry full arguments and output in CLI fallback / CLI mode.
- Explicitly ignore `step_type: "user_input"` in CLI NDJSON parsing.
- Detect `denied_actions` (and headless `jetski: no output produced` stderr) on empty CLI results and surface a clear permission error instead of returning an empty successful message.

## [0.1.1] - 2026-12-10

- Fix ACP model selection when `agy acp` fails to advertise available models on startup (attempt `session/set_model` even before `availableModels` populates, fall back across base model / config options, and throw explicitly if no model could be selected so pre-stream fallback to `agy -p` activates cleanly).
- Close failed/aborted pre-stream ACP sessions before falling back, and avoid persisting `conversationId` in `sessions.json` when a turn ends with an error.
- Fix a leading newline emitted on the first plain-text fallback line in the CLI stream parser.

## [0.1.0] - 2026-12-10

- Initial public release of `pi-agy-bridge`.
- Single-account Google Antigravity (`agy` CLI / ACP) custom provider (`antigravity/*`, configurable via `providerId` / `PI_AGY_PROVIDER_ID`) reusing the local signed-in `agy` CLI account.
- Model lineup collapsing with exact `thinkingLevelMap` for native `Shift+Tab`, and `reasoning: false` on `Orchestrator` models with Web-configured Planner/Executor role inheritance.
- Conservative conflict-safe defaults (`permissionMode: "accept-edits"`, `orchestrationShortcut: ""`, `btwEnabled: false`, `slashCommandsEnabled: false`, `askTool: false`, `mcpBridge: false` with lazy startup and `host-only` built-in filtering).
- On-demand localhost Web Console (`/agy-console`) with SSE orchestration live view, 1-line TUI summary widget, and `/agy orch` overlay.
- Optional integration with [`pi-fold-kit`](https://github.com/thierrymorel266-ops/pi-fold-kit) via `Symbol.for("pi-fold-kit.api.v1")` with standalone fallback renderers.
