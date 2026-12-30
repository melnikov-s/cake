import { createRoot } from "react-dom/client";
import type { BackgroundJob } from "../../src/contracts/conversations/background-work";
import { RendererRoot } from "../../src/renderer/components/renderer-root";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationSnapshot } from "../../src/renderer/reducers/ConversationReducer";
import { applyManagedWorktreeCatalogUpdate } from "../../src/renderer/reducers/WorktreeCatalogReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The whole app over real Stores. Only the sessions, messages, jobs and output are made up. */
const query = new URLSearchParams(location.search);
const phone = query.has("phone");
if (phone) document.documentElement.dataset.host = "browser";

const path = "/project";
const seconds = 1_000;
const minutes = 60 * seconds;
const now = Date.now();
const ago = (time: number) => new Date(now - time * minutes).toISOString();
const job = (
  id: string,
  description: string,
  state: BackgroundJob["state"],
  started: number,
): BackgroundJob => ({
  id,
  description,
  state,
  since: now - started * minutes,
  hasOutput: true,
  runs: "command",
});

const suite = job("suite", "Run the full Electron suite", "running", 53);
const captures = job("captures", "Capture the composer screenshots", "queued", 26);
const embedding = job("embedding", "Embed the message history for search", "running", 72);
const checks = job("checks", "Run all five full checks once on the final commit", "running", 19);
const commands: Record<string, string> = {
  suite: "pnpm test:electron",
  captures: "pnpm visual:capture",
  embedding: "node scripts/embed-history.mjs --all",
  checks: [
    "set -u",
    "commit=$(git rev-parse --short HEAD)",
    'logs="$TMPDIR/final-checks-$commit"',
    'mkdir -p "$logs"',
    "",
    "for check in typecheck lint format:check test test:electron; do",
    '  if pnpm "$check" > "$logs/${check//:/-}.log" 2>&1; then',
    '    echo "$check passed" >> "$logs/summary.txt"',
    "  else",
    '    echo "$check failed with exit code $?, see $logs/${check//:/-}.log for the complete output" >> "$logs/summary.txt"',
    "  fi",
    "done",
  ].join("\n"),
};
const output: Record<string, string> = {
  suite: [
    "[cake:validation] running #2341 (4/4): pnpm test:electron",
    "Running 1184 tests using 1 worker",
    ...Array.from(
      { length: 40 },
      (_, index) =>
        `[${574 + index}/1184] tests/electron/composer-undo.smoke.spec.ts:${20 + index * 9}:3 › undo restores the text before edit ${index + 1}`,
    ),
    // Markdown would change what stands between these fences.
    "```md",
    "**1 flaky** in cake://artifact/undo-report, see src/renderer/composer.tsx:12",
    "![last screen](./shots/undo.png)",
    "```",
  ].join("\n"),
  captures: [
    "[cake:validation] queued #2352 pnpm visual:capture, position 4 (4/4 running); Ctrl-C cancels",
    "[cake:validation] queued #2352 pnpm visual:capture, position 2 (4/4 running); Ctrl-C cancels",
  ].join("\n"),
};

const rows: readonly { id: string; title: string; branch: string; jobs?: BackgroundJob[] }[] = [
  {
    id: "two",
    title: "Undo dictation as one edit",
    branch: "dictation-undo",
    jobs: [suite, captures],
  },
  {
    id: "queued",
    title: "Align the composer toolbar",
    branch: "composer-toolbar",
    jobs: [captures],
  },
  {
    id: "checks",
    title: "Check the final commit",
    branch: "final-checks",
    jobs: [checks],
  },
  {
    id: "embedding",
    title: "Search old messages by meaning",
    branch: "semantic-search",
    jobs: [embedding],
  },
  {
    id: "unknown",
    title: "Update the release notes",
    branch: "release-notes",
    jobs: [{ id: "background", state: "running", since: now - 12 * minutes }],
  },
  { id: "working", title: "Remove duplicate Electron tests", branch: "electron-tests" },
  { id: "idle", title: "Investigate a flaky test", branch: "flaky-test" },
];
const view = rows.find(({ id }) => id === (query.get("session") ?? "two"))!;

const fixture = createRendererStoreFixture({
  browserHost: phone,
  projects: [projectRecord({ path, name: "Cake" })],
  sessions: rows.map(({ id, title, jobs }, index) =>
    Object.assign(
      sessionSummary({
        sessionId: id,
        title,
        projectPath: path,
        workingDirectory: `/worktrees/${id}`,
        purpose: "delegated",
        createdAt: ago(100 + index),
        modifiedAt: ago(id === "idle" ? 95 : 2 + index),
        running: id === "working",
        ...(id === "idle" ? null : { workingStartedAt: now - 3 * minutes }),
      }),
      jobs && { waitingForBackground: true, backgroundJobs: jobs },
    ),
  ),
  client: {
    projectSessions: {
      open: async () => undefined,
      readBackgroundJob: async ({ jobId }) => ({ text: output[jobId] ?? "" }),
      readBackgroundJobCommand: async ({ jobId }) => ({ text: commands[jobId] ?? "" }),
    },
  },
});
applyManagedWorktreeCatalogUpdate(fixture.models.worktrees, {
  _tag: "Snapshot",
  worktrees: rows.map(({ id, branch }, index) => ({
    projectPath: path,
    worktreePath: `/worktrees/${id}`,
    branch: `agent/${branch}`,
    baseBranch: "main",
    createdAt: ago(100 + index),
    state: "active",
    contributionStats: { additions: 214 - index * 21, deletions: 80 - index * 9 },
  })),
});

const text = (id: string, role: "user" | "assistant", content: string) => ({
  id,
  entryId: id,
  kind: "text" as const,
  role,
  text: content,
  status: "complete" as const,
});
const directory = `/worktrees/${view.id}`;
const session = fixture.root.sessionRegistry.load(view.id, directory);
applyConversationSnapshot(session.model, {
  sessionId: view.id,
  sessionFile: `/sessions/${view.id}.jsonl`,
  parts: [
    text("1", "user", `${view.title}. Run the checks before you report.`),
    text(
      "2",
      "assistant",
      [
        "The change is in place. What it does now:",
        ...[
          "One dictated sentence is one step in undo.",
          "A sentence that replaced a selection brings the selection back.",
          "Sending the message clears the history, so a sent sentence cannot return.",
          "Typed text before and after a sentence keeps its own steps.",
          "A cancelled dictation leaves no step.",
        ].map((line) => `- ${line}`),
        "\nThe tests for the composer pass.",
      ].join("\n"),
    ),
    text("3", "user", "Also check the layout at every width."),
    text("4", "assistant", "The checks run in the background. I'll report when they are done."),
  ],
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
  backgroundOutput: { suite: now - 8 * seconds, captures: now - 11 * minutes },
});
fixture.root.navigationStore.selectProjectSession(view.id);
fixture.root.projectWorkbenchStore.showLoadedSession(view.id);
fixture.root.sessionLayoutStore.showSession(view.id);
if (phone) fixture.root.workspaceNavigatorStore.close();

const theme = query.get("theme") === "dark" ? "dark" : "light";
fixture.root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
const nothing = () => {};
createRoot(document.getElementById("root")!).render(
  <RendererRoot
    rootStore={fixture.root}
    openExternalUrl={nothing}
    openSession={nothing}
    openSubagent={nothing}
    openTodo={nothing}
  />,
);
