import type { FullConfig } from "@playwright/test";
import { pathWithRealGit } from "./real-git-path.ts";

export default function setup(config: FullConfig) {
  const admitted = Number(process.env.CAKE_ELECTRON_WORKERS || 1);
  if (config.workers > admitted)
    throw new Error(
      `This Electron run may use ${admitted} worker(s), not ${config.workers}. The shared limit in playwright.config.ts sets the number.`,
    );
  if (!process.env.CAKE_ELECTRON_QUEUE_SOCKET)
    throw new Error("Electron Playwright runs must use the shared run queue.");
  // For the specs' own Git calls and for the applications they start.
  process.env.PATH = pathWithRealGit();
  // Never start the `claude`, `agy` or `codex` installed on this computer. A test that needs one names the fake.
  process.env.CAKE_CLAUDE_EXECUTABLE = "/nowhere/claude";
  process.env.CAKE_ANTIGRAVITY_EXECUTABLE = "/nowhere/agy";
  process.env.CAKE_CODEX_EXECUTABLE = "/nowhere/codex";
}
