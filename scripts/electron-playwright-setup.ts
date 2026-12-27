import type { FullConfig } from "@playwright/test";

export default function setup(config: FullConfig) {
  if (config.workers !== 1)
    throw new Error("Electron runs require --workers=1; parallel runners share the machine queue.");
  if (!process.env.CAKE_ELECTRON_QUEUE_SOCKET)
    throw new Error("Electron Playwright runs must use the shared run queue.");
  // Never start the `claude`, `agy` or `codex` installed on this computer. A test that needs one names the fake.
  process.env.CAKE_CLAUDE_EXECUTABLE = "/nowhere/claude";
  process.env.CAKE_ANTIGRAVITY_EXECUTABLE = "/nowhere/agy";
  process.env.CAKE_CODEX_EXECUTABLE = "/nowhere/codex";
}
