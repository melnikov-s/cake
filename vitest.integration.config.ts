import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { pathWithRealGit } from "./scripts/real-git-path.ts";
import { standardDecorators } from "./scripts/vite-standard-decorators.ts";
import { vitestCache } from "./scripts/vitest-cache.ts";
import QuietReporter from "./scripts/vitest-quiet-reporter.ts";
import { testWorkers } from "./scripts/vitest-workers.ts";

export default defineConfig({
  plugins: [standardDecorators()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src/renderer"),
    },
  },
  test: {
    ...vitestCache(import.meta.dirname),
    include: ["tests/integration/**/*.test.{ts,tsx}"],
    env: { PATH: pathWithRealGit() },
    globalSetup: ["./tests/integration/global-setup.ts"],
    setupFiles: ["./tests/setup.ts"],
    // Suites launch real backends, browsers and bundlers. As many workers as there
    // are cores exhaust the Mac and time out unrelated process startups.
    maxWorkers: testWorkers(1),
    reporters: [new QuietReporter()],
    testTimeout: 30_000,
  },
});
