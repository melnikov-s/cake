import { matchesGlob } from "node:path";

/**
 * Vitest finds affected tests by following imports. These rules cover files that reach a test
 * another way: read from disk, spawned, bundled by path or loaded by URL.
 *
 * A change to `files` counts as a change to `affects`, which are tests or modules that tests
 * import. `tests/app/affected-tests.test.ts` fails when a test names a file that no rule covers.
 */
export type AffectedTestRule = {
  files: string[];
  affects: string[];
  /** Printed as a suggestion, never run. */
  consider?: string[];
};

export const affectedTestRules: AffectedTestRule[] = [
  // Read from disk.
  {
    files: ["src/renderer/styles.css", "src/renderer/browser/index.html"],
    affects: [
      "tests/app/renderer/first-paint.test.ts",
      "tests/app/services/remote-access/sign-in-pages.test.ts",
    ],
  },
  {
    files: ["src/renderer/public/assets/*.js"],
    affects: ["tests/app/renderer/first-paint.test.ts"],
  },
  {
    files: ["src/renderer/**/*.{ts,tsx,css}"],
    affects: ["tests/app/renderer/typography.test.ts"],
  },
  {
    files: ["src/services/agent/runtime/prompts/**", "src/services/agent/skills/prototype-ui/**"],
    affects: ["tests/app/agent/cake-owned-prompt-catalog.test.ts"],
  },
  { files: ["docs/agent/**"], affects: ["tests/app/agent/cake-agent-documentation.test.ts"] },
  {
    files: ["src/integration-sdk.ts"],
    affects: ["tests/app/services/pi/cake-builtin-skills.test.ts"],
  },
  {
    files: ["src/assets/vscode-companion/**"],
    affects: ["tests/app/services/vscode/companion-extension.test.ts"],
  },
  {
    files: ["electron-builder.yml"],
    affects: ["tests/app/config/r-state-tree-production.test.ts"],
  },
  {
    files: ["oxlint.config.ts", "tsconfig.oxlint.json", "tools/oxlint/**"],
    affects: ["tests/app/config/r-state-tree-lint.test.ts"],
  },
  {
    // It checks how every script and spec starts Electron.
    files: [
      "package.json",
      "playwright*.config.ts",
      "scripts/**/*.{ts,mjs}",
      "tests/{electron,integration}/**/*.ts",
      "src/main/main-bootstrap.ts",
      "src/server/main.ts",
    ],
    affects: ["tests/app/electron-run-queue.test.ts"],
  },
  {
    // It compares the jobs, and looks for tests that only macOS runs.
    files: [
      ".github/workflows/merge-check.yml",
      "tests/electron/**/*.spec.ts",
      "tests/{app,full-app,integration}/**/*.test.{ts,tsx}",
    ],
    affects: ["tests/app/github-check.test.ts"],
  },
  {
    // It checks that the specs which run alone exist.
    files: ["tests/electron/**/*.spec.ts"],
    affects: ["tests/app/electron-suite.test.ts"],
  },
  {
    files: ["tests/{app,helpers}/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
    affects: ["tests/app/affected-tests.test.ts"],
  },

  {
    files: ["AGENTS.md"],
    affects: ["tests/integration/cake-session-runtime-characterization.test.ts"],
  },

  // Spawned, or bundled by path.
  {
    files: ["tests/fixtures/electron-queue-*.mjs", "src/main/electron-run-boundary.ts"],
    affects: ["tests/app/electron-run-queue.test.ts"],
  },
  { files: ["scripts/vitest-cache.ts"], affects: ["tests/app/vitest-cache.test.ts"] },
  {
    files: ["scripts/guarded-claude"],
    affects: ["tests/app/services/integrations/guarded-claude.test.ts"],
  },
  { files: ["tests/fixtures/fake-claude.ts"], affects: ["tests/helpers/fakeClaude.ts"] },
  { files: ["tests/fixtures/fake-agy.ts"], affects: ["tests/helpers/fakeAgy.ts"] },
  { files: ["tests/fixtures/fake-codex.ts"], affects: ["tests/helpers/fakeCodex.ts"] },
  {
    files: ["src/services/storage/chat-memory-sql-program.ts"],
    affects: ["tests/app/domain/chatMemoryQuery.test.ts"],
  },
  {
    files: [
      "src/services/local-mcp/**",
      "src/contracts/mcp/local-mcp.ts",
      "src/contracts/serialization/json-contract.ts",
      "src/utils/promise-operation.ts",
    ],
    affects: ["tests/app/backend/lazy-imports.test.ts"],
  },
  {
    files: [
      "scripts/{validation,electron}-*.mjs",
      "scripts/checkout-lock.mjs",
      "tests/tooling/**",
      "tests/fixtures/validation-queue-*.mjs",
    ],
    affects: [],
    consider: ["pnpm test:validation"],
  },

  // Loaded by URL. The unit tests replace the worker itself; only the built app loads it.
  {
    files: ["src/renderer/workers/syntax-highlighter.worker.ts"],
    affects: ["tests/app/renderer/syntax-highlighter.test.ts"],
  },
  {
    files: ["src/renderer/workers/diagram.worker.ts"],
    affects: [
      "tests/app/renderer/diagram.test.ts",
      "tests/app/renderer/diagram-rendering-workflow.test.tsx",
    ],
    consider: ["pnpm test:electron:run tests/electron/diagram-rendering.smoke.spec.ts"],
  },
];

export type TestSuite = "app" | "integration" | "electron";

/** These change how tests are resolved, compiled, chosen or run, so all of a suite runs. */
export const affectsEveryTest: { files: string[]; suites: TestSuite[] }[] = [
  {
    files: [
      "pnpm-lock.yaml",
      "tsconfig.json",
      // What was chosen by a changed selection says nothing.
      "scripts/{affected-*,merge-check*}.ts",
    ],
    suites: ["app", "integration", "electron"],
  },
  {
    files: [
      "scripts/vitest-*.ts",
      "scripts/vite-standard-decorators.ts",
      "scripts/real-git-path.ts",
      "tests/setup.ts",
    ],
    suites: ["app", "integration"],
  },
  { files: ["vitest.config.ts"], suites: ["app"] },
  {
    files: ["vitest.integration.config.ts", "tests/integration/global-setup.ts"],
    suites: ["integration"],
  },
  {
    files: [
      "electron.vite.config.ts",
      "vite.browser.config.ts",
      "scripts/{build,build-*,native-build-*}.mjs",
    ],
    suites: ["integration", "electron"],
  },
  {
    files: [
      "playwright.config.ts",
      "scripts/{queued-electron,electron-*}.{ts,mjs,sh}",
      "scripts/{vite-standard-decorators,real-git-path}.ts",
      "scripts/used-code/**",
    ],
    suites: ["electron"],
  },
];

/** No end-to-end spec uses these, unless it names or imports one. The merge check builds Cake
 * without its native helpers. */
const withoutElectron = [
  "*.md",
  "{docs,.agents,.github,tools,native,scripts}/**",
  "tests/**",
  "vitest*.config.ts",
  "playwright.{churn,foreground,performance}.config.ts",
  "{oxlint.config,knip}.ts",
  "{components,package,.oxfmtrc,tsconfig.oxlint}.json",
  "electron-builder.yml",
  ".gitignore",
];
export const outsideElectron = (path: string) => matchesAny(path, withoutElectron);

/**
 * Integration tests that run without a build, a browser or a long wait: all of them together take
 * about 90 seconds. `pnpm test:affected` only suggests the others. Add a new file here if it passes with no `out/`
 * directory and takes at most a few seconds.
 */
export const quickIntegrationTests = [
  "application-storage",
  "cake-artifact-diagnostic",
  "cake-structured-output",
  "durable-artifact-references",
  "extension-embedding",
  "extension-provider-resolution",
  "github-check",
  "local-mcp",
  "mcp-runtime-contract",
  "merge-check",
  "message-board-runtime",
  "message-references",
  "model-catalog-background",
  "model-catalog-refresh",
  "native-image-runtime",
  "node-stderr",
  "non-chat-model-runtime",
  "passkey-sharing",
  "passkey-sign-in",
  "preview-leases",
  "preview-proxy",
  "preview-tls-target",
  "preview-trusted-tls",
  "prototype-source",
  "renderer-css-build",
  "rich-content-node-imports",
  "selected-text-script",
  "semantic-review",
  "session-churn-cli",
  "sessionless-runtime",
  "shared-session-discovery",
  "sharing-without-sign-in",
  "slim-native-build",
  "subagent-context-limit",
  "temporary-agent",
  "upstream-retry-runtime",
  "widget-branch-tools",
  "widget-build-session-context",
  "widget-generation-context",
  "worktree-changes-base",
  "worktree-commands",
  "worktree-configured-lifecycle",
  "worktree-dirty-base-creation",
].map((name) => `tests/integration/${name}.test.ts`);

/** The changed file that makes all of a suite run. */
export const everyTestCause = (suite: TestSuite, changed: string[]) =>
  changed.find((path) =>
    affectsEveryTest.some(({ files, suites }) => suites.includes(suite) && matchesAny(path, files)),
  );

const matchesAny = (path: string, globs: string[]) => globs.some((glob) => matchesGlob(path, glob));

/** The changed file behind every file that a rule adds, and the suggestions of the rules that match. */
export function applyRules(changed: string[], rules = affectedTestRules) {
  const added = new Map<string, string>();
  const consider = new Set<string>();
  for (const rule of rules) {
    const cause = changed.find((path) => matchesAny(path, rule.files));
    if (!cause) continue;
    for (const path of rule.affects) if (!added.has(path)) added.set(path, cause);
    for (const suggestion of rule.consider ?? []) consider.add(suggestion);
  }
  return { added, consider: [...consider] };
}
