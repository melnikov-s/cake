import { globSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { pathWithRealGit } from "./scripts/real-git-path.ts";
import { standardDecorators } from "./scripts/vite-standard-decorators.ts";
import { vitestCache } from "./scripts/vitest-cache.ts";
import QuietReporter from "./scripts/vitest-quiet-reporter.ts";
import { testWorkers } from "./scripts/vitest-workers.ts";
import { needsOwnWorker, unitTestProjects } from "./scripts/vitest-unit-projects.ts";

const fullAppTests = "tests/full-app/**/*.test.{ts,tsx}";
const isolatedFullAppTests = globSync(fullAppTests, { cwd: import.meta.dirname }).filter(
  needsOwnWorker,
);

/** The real backend and window in one jsdom process, on a stand-in for Electron itself. */
function fullAppProject(
  name: string,
  files: { include: string[]; exclude?: string[]; isolate: boolean },
) {
  return {
    extends: true as const,
    resolve: {
      alias: { electron: resolve(import.meta.dirname, "tests/full-app/harness/electron.ts") },
    },
    test: {
      name,
      ...files,
      environment: "jsdom",
      setupFiles: ["./tests/full-app/harness/setup.ts"],
      // A limit for hangs only. A failed wait ends by itself after ten seconds.
      testTimeout: 60_000,
    },
  };
}

const fullAppProjects = [
  // Loading both halves of Cake takes longer than any of these tests, so files share it.
  fullAppProject("full-app", {
    include: [fullAppTests],
    exclude: isolatedFullAppTests,
    isolate: false,
  }),
  fullAppProject("full-app-isolated", { include: isolatedFullAppTests, isolate: true }),
];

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
    // With three test runs at once two workers each finish first; more slow every run down.
    // From the fourth on, each gets one.
    maxWorkers: testWorkers(2),
    // A shared worker lives long enough to collect gigabytes of garbage without a limit.
    execArgv: ["--max-old-space-size=768"],
    coverage: { reporter: ["text", "html"] },
    projects: [...unitTestProjects, ...fullAppProjects],
    env: { PATH: pathWithRealGit() },
    setupFiles: ["./tests/setup.ts"],
    // Workflow tests render the full app in jsdom and take 2-4s alone. On a loaded machine or a
    // small CI runner they starve past the 5s default and fail at random, not on a real defect.
    testTimeout: 15_000,
    reporters: [new QuietReporter()],
  },
});
