# Changelog

## [0.1.0] - 2026-12-10

- Initial public release of `pi-agy-bridge`.
- Single-account Google Antigravity (`agy` CLI / ACP) custom provider (`antigravity/*`, configurable via `providerId` / `PI_AGY_PROVIDER_ID`) reusing the local signed-in `agy` CLI account.
- Model lineup collapsing with exact `thinkingLevelMap` for native `Shift+Tab`, and `reasoning: false` on `Orchestrator` models with Web-configured Planner/Executor role inheritance.
- Conservative conflict-safe defaults (`permissionMode: "accept-edits"`, `orchestrationShortcut: ""`, `btwEnabled: false`, `slashCommandsEnabled: false`, `askTool: false`, `mcpBridge: false` with lazy startup and `host-only` built-in filtering).
- On-demand localhost Web Console (`/agy-console`) with SSE orchestration live view, 1-line TUI summary widget, and `/agy orch` overlay.
- Optional integration with [`pi-fold-kit`](https://github.com/thierrymorel266-ops/pi-fold-kit) via `Symbol.for("pi-fold-kit.api.v1")` with standalone fallback renderers.
