import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { KnipConfig } from "knip";
import { validationCommands } from "./scripts/validation-run.mjs";

export default {
  entry: [
    "playwright.foreground.config.ts",
    "playwright.performance.config.ts",
    "playwright.churn.config.ts",
    "src/renderer/index.html",
    // Browser HTML loads this content-hashed script directly from Vite's public directory.
    "src/renderer/public/assets/first-paint-*.js",
    "src/assets/vscode-companion/extension.js",
    "src/server/main.ts",
    // Started by `pnpm check`.
    "scripts/check-files.mjs",
    "scripts/visual-capture/cli.ts",
    "scripts/visual-capture/activity-pill-fixture.tsx",
    "scripts/visual-capture/background-jobs-fixture.tsx",
    "scripts/visual-capture/merge-queue-view-fixture.tsx",
    "scripts/visual-capture/session-waits-fixture.tsx",
    "scripts/visual-capture/chat-item-errors-fixture.tsx",
    "scripts/visual-capture/ephemeral-instructions-fixture.tsx",
    "scripts/visual-capture/source-update-fixture.tsx",
    "scripts/visual-capture/stop-options-fixture.tsx",
    "scripts/visual-capture/voice-mode-controls-fixture.tsx",
    "scripts/performance/session-references.ts",
    "scripts/performance/session-list.mjs",
    "scripts/performance/backend-amplification.mjs",
    "scripts/performance/worktree-scale.ts",
    "scripts/performance/state-writes.ts",
    // Added to every source file by the build that records used code.
    "scripts/used-code/runtime.js",
    "tests/integration/fixtures/headless-backend.ts",
    // Bundled dynamically by the scripted integration tests.
    "tests/integration/fixtures/integration-acceptance-backend.ts",
    "tests/integration/fixtures/restart-backend.ts",
    "tests/integration/fixtures/claude-backend.ts",
    "tests/integration/fixtures/claude-background-backend.ts",
    "tests/integration/fixtures/permanent-chat-backend.ts",
    "tests/integration/fixtures/merge-check-starter.ts",
    "tests/integration/fixtures/merge-wait-backend.ts",
    "tests/integration/fixtures/image-generation-backend.ts",
    "tests/integration/fixtures/source-update-build.ts",
    // Run as the native speech helper by the phone dictation test.
    "tests/integration/fixtures/speech-helper.mjs",
    // Installed by path by the scripted integration tests.
    "tests/fixtures/catalog-integration.ts",
    // Run as the `claude` and `agy` programs by the built-in integration tests.
    "tests/fixtures/fake-claude.ts",
    "tests/fixtures/fake-agy.ts",
    // Installed as a plugin by the shared-session Electron test.
    "tests/fixtures/shared-integration.ts",
    // Bundled dynamically by the isolated tooltip lifecycle Electron test.
    "tests/electron/tooltip-lifecycle-fixture.tsx",
    // Bundled dynamically by the isolated user-message overflow Electron test.
    "tests/electron/user-message-overflow-fixture.tsx",
    // Stands in for the `electron` module in the full-app tests, through an alias.
    "tests/full-app/harness/electron.ts",
    // Forked dynamically by the Node validation-queue suite.
    "tests/fixtures/validation-queue-client.mjs",
    "tests/fixtures/validation-queue-job.mjs",
    "tests/tooling/check.test.mjs",
    "tests/tooling/effect-tooling.test.mjs",
    "tests/tooling/test-time.test.mjs",
    "tests/tooling/typecheck.test.mjs",
    "tests/tooling/update-packages.test.mjs",
  ],
  // Configs reached through the queue must be loaded before graph analysis so
  // these plugins discover browser HTML, test includes, setup and global setup.
  vite: { config: ["vite.config.ts", "vite.browser.config.ts"] },
  vitest: {
    // vitest.config.ts names its files per project, which Knip does not read.
    entry: ["tests/{app,full-app,integration}/**/*.test.{ts,tsx}"],
    config: [
      "vitest.config.ts",
      "vitest.integration.config.ts",
      "tests/fixtures/widgets/vitest.config.ts",
    ],
  },
  ignore: [
    // Widget runtime source read as text and evaluated as an AsyncFunction body, not a module.
    "tests/fixtures/widgets/*.runtime.js",
  ],
  ignoreDependencies: [
    "vscode",
    // The native Effect compiler loads this plugin name from tsconfig; its package is @effect/tsgo.
    "@effect/language-service",
    // r-state-tree/lint/v2 requires this alias for the TypeScript 6 compiler API alongside TS 7.
    "typescript-compiler",
  ],
  ignoreBinaries: ["swift"],
  ignoreExportsUsedInFile: false,
  compilers: {
    ".mjs": (source: string, path: string) => {
      if (resolve(path) !== resolve(import.meta.dirname, "scripts/validation-run.mjs"))
        return source;

      // Knip understands literal spawn calls, not our queued command registry.
      // Expose the same commands for analysis only; nothing here executes them.
      const commands = Object.values(validationCommands).flatMap(({ steps }) =>
        steps.map(([command, ...args]) => {
          // Knip resolves spawned paths from this module's directory, while the
          // validation runner executes them from the repository root.
          const rootedArgs = args.map((arg) => {
            const absolute = resolve(import.meta.dirname, arg);
            return existsSync(absolute) ? absolute : arg;
          });
          return `spawnSync(${JSON.stringify(command)}, ${JSON.stringify(rootedArgs)});`;
        }),
      );
      return `${source}\nimport { spawnSync } from "node:child_process";\n${commands.join("\n")}\n`;
    },
  },
} satisfies KnipConfig;
