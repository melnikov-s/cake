import { execFileSync } from "node:child_process";
import { delimiter, dirname, resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { standardDecorators } from "./scripts/vite-standard-decorators.ts";
import { vitestCache } from "./scripts/vitest-cache.ts";
import QuietReporter from "./scripts/vitest-quiet-reporter.ts";
import { unitTestProjects } from "./scripts/vitest-unit-projects.ts";

/**
 * On macOS `/usr/bin/git` is a launcher for the real Git, and the system checks it
 * again on every call. The hundreds of calls in these tests keep that check so busy
 * that starting any new program on the computer can take a minute.
 */
function pathWithRealGit() {
  const path = process.env.PATH ?? "";
  if (process.platform !== "darwin") return path;
  try {
    const git = execFileSync("xcrun", ["--find", "git"], { encoding: "utf8" }).trim();
    return `${dirname(git)}${delimiter}${path}`;
  } catch {
    return path;
  }
}

/** The real backend and window in one jsdom process, on a stand-in for Electron itself. */
const fullAppProject = {
  extends: true as const,
  resolve: {
    alias: { electron: resolve(import.meta.dirname, "tests/full-app/harness/electron.ts") },
  },
  test: {
    name: "full-app",
    include: ["tests/full-app/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["./tests/full-app/harness/setup.ts"],
    // Loading both halves of Cake takes longer than any of these tests.
    isolate: false,
    // A limit for hangs only. A failed wait ends by itself after ten seconds.
    testTimeout: 60_000,
  },
};

export default defineConfig({
  plugins: [standardDecorators()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src/renderer"),
    },
  },
  // Watch mode must not follow the cache that its own runs write.
  server: { watch: { ignored: ["**/.vitest-cache/**"] } },
  test: {
    ...vitestCache(import.meta.dirname),
    // Three test runs may share a Mac with 10 cores and 16 GB. Under that load two workers
    // finish first; three or more slow every run down. CI runners have fewer cores.
    maxWorkers: process.env.CI ? 1 : 2,
    // A shared worker lives long enough to collect gigabytes of garbage without a limit.
    execArgv: ["--max-old-space-size=768"],
    coverage: { reporter: ["text", "html"] },
    projects: [...unitTestProjects, fullAppProject],
    env: { PATH: pathWithRealGit() },
    setupFiles: ["./tests/setup.ts"],
    // Workflow tests render the full app in jsdom and take 2-4s alone. On a loaded machine or a
    // small CI runner they starve past the 5s default and fail at random, not on a real defect.
    testTimeout: 15_000,
    reporters: [new QuietReporter()],
  },
});
