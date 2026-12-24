import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";

test("cold startup registers a provider without running agy models", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-agy-startup-"));
  const env = process.env;
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env = { HOME: dir, USERPROFILE: dir, PI_AGY_STATE_DIR: dir, PI_AGY_BIN: process.execPath };
  const { default: register } = await import("../index.ts");

  // Observe launch synchronously, even if discovery is started without awaiting it.
  const calls: string[][] = [];
  const child = ChildProcess.prototype as ChildProcess & { spawn(options: { args: string[] }): void };
  t.mock.method(child, "spawn", ({ args }: { args: string[] }) => {
    calls.push(args.slice(1));
    throw new Error("No subprocesses during the startup test");
  });
  let provider: ProviderConfig | undefined;
  const pi: Partial<ExtensionAPI> = {
    registerProvider: (_: unknown, config?: ProviderConfig) => { provider = config; },
    registerTool() {},
    registerEntryRenderer() {},
    registerCommand() {},
    registerShortcut() {},
    on() { return () => {}; },
  };
  await register(pi as ExtensionAPI);
  assert.ok(provider?.models?.length && provider.refreshModels);
  const context = { signal: new AbortController().signal, publish: async () => true };
  const restored = await provider.refreshModels({ ...context, allowNetwork: false });
  assert.deepEqual(restored, provider.models);
  assert.deepEqual(calls.filter(([command]) => command === "models"), []);
  await provider.refreshModels({ ...context, allowNetwork: true, force: true });
  assert.deepEqual(calls, [["models"]]);
});
