import { createRoot } from "react-dom/client";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { defaultProjectSettings } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { ConversationNavigator } from "../../src/renderer/components/conversation-navigator";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyManagedWorktreeCatalogUpdate } from "../../src/renderer/reducers/WorktreeCatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../../src/renderer/reducers/WorktreeOperationReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The real list over real Stores. Only what the backend would send is made up. */
const path = "/project";
const minutes = 60_000;
const now = Date.now();
const ago = (time: number) => new Date(now - time * minutes).toISOString();
const rows = [
  { id: "decision", title: "Retry failed requests", branch: "retry-failed-requests", age: 4 },
  { id: "blocked", title: "Move drafts between projects", branch: "move-drafts", age: 12 },
  { id: "queued", title: "Show plan usage in the sidebar", branch: "plan-usage", age: 20 },
  { id: "checking", title: "Sign in with a passkey", branch: "passkey-sign-in", age: 26 },
  { id: "held-queue", title: "Compare branches faster", branch: "compare-branches", age: 27 },
  { id: "stopped", title: "Keep the scroll position", branch: "scroll-position", age: 28 },
  { id: "held", title: "Load long chats faster", branch: "long-chats", age: 29 },
  { id: "waiting", title: "Run the merge check in parallel", branch: "parallel-check", age: 30 },
  { id: "working", title: "Remove duplicate Electron tests", branch: "electron-tests", age: 31 },
  { id: "background", title: "Update vulnerable libraries", branch: "update-libraries", age: 35 },
  { id: "tests", title: "Test merge queue changes", branch: "test-queue", age: 36 },
  { id: "idle", title: "Investigate a flaky test", branch: "flaky-test", age: 95 },
];
const sessions = rows.map(({ id, title, age }) =>
  Object.assign(
    sessionSummary({
      sessionId: id,
      title,
      projectPath: path,
      workingDirectory: `/worktrees/${id}`,
      purpose: "delegated",
      createdAt: ago(age),
      modifiedAt: ago(age),
      running: id === "working",
      ...(id === "blocked" ? { recoveryIssue: "Interrupted" } : null),
      ...(id === "working" ? { workingStartedAt: now - 3 * minutes } : null),
    }),
    id === "background" || id === "tests"
      ? {
          waitingForBackground: true,
          backgroundJobs: [
            {
              id,
              state: "running",
              since: now - (id === "tests" ? 8 : 1) * minutes,
              description:
                id === "tests"
                  ? "Run all merge queue integration tests"
                  : "Commit, then run the full-app merge batch tests and check for regressions",
            },
          ],
        }
      : null,
  ),
);
const mine = sessionSummary({
  sessionId: "mine",
  title: "Plan the March release",
  projectPath: path,
  purpose: "user",
  modifiedAt: ago(50),
  unread: true,
});
const query = new URLSearchParams(location.search);
const fixture = createRendererStoreFixture({
  projects: [
    {
      ...projectRecord({ path, name: "Cake" }),
      settings: { ...defaultProjectSettings(), mergeCheckCommand: "pnpm test" },
      todos: {
        ...emptyProjectTodos(),
        items: [
          {
            id: "00000000-0000-4000-8000-000000000011",
            title: "Retry failed requests",
            description: "",
            status: "",
            state: "open",
            revision: 0,
            needsAttention: true,
            attentionReason: "Choose how often a failed request is retried",
            // Its attention stays on the to-do: of these, only the session that asks is yellow.
            associations: ["decision", "queued", "checking", "idle"].map((sessionId) => ({
              kind: "session",
              sessionId,
              title: sessionId,
            })),
          },
        ],
      },
    },
  ],
  sessions: [mine, ...sessions],
});
applySnapshot(fixture.models.cakeChatCatalog, {
  loaded: true,
  sessions: [
    { sessionId: `project-chat:${"a".repeat(64)}`, title: "Project Chat", projectPath: path },
  ],
});
applyManagedWorktreeCatalogUpdate(fixture.models.worktrees, {
  _tag: "Snapshot",
  worktrees: rows.map(({ id, branch, age }) => ({
    projectPath: path,
    worktreePath: `/worktrees/${id}`,
    branch: `agent/${branch}`,
    baseBranch: "main",
    createdAt: ago(age),
    state: "active",
    contributionStats:
      id === "tests"
        ? { additions: 0, deletions: 0 }
        : id === "checking"
          ? { additions: 3001, deletions: 435 }
          : {
              additions: age * 7,
              deletions: age * 2,
              // Sessions that still edit, also one with a long status beside the counts.
              ...(id === "working" || id === "background" || id === "decision"
                ? {
                    split: {
                      committed: { additions: age * 6, deletions: age * 2 },
                      uncommitted: { additions: age * 2, deletions: age },
                    },
                  }
                : null),
            },
  })),
});
applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
  operations: [],
  autoMergeProjects: [{ projectPath: path, enabled: true, epoch: "one", status: "" }],
  landingHolds: [
    {
      sessionId: "held",
      reason:
        "Waiting for the open merge queue changes to land because they replace the test file this session edits",
    },
  ],
  mergeWaits: [
    { sessionId: "waiting", waitsFor: { sessionId: "working", title: "Remove duplicate tests" } },
  ],
  mergeQueues: [
    {
      projectPaths: [path],
      sessions: [
        { sessionId: "checking", inBatch: true },
        { sessionId: "queued", inBatch: false },
        { sessionId: "held-queue", inBatch: false, held: true },
      ],
      activity: "checking",
      startsAt: now + 12.5 * minutes,
    },
    // One repository has one queue. A second one shows a stopped queue beside the running one.
    {
      projectPaths: [path],
      sessions: [{ sessionId: "stopped", inBatch: false }],
      problem: {
        summary: "Check fails on main",
        detail: "The check fails on main alone. Repair main, then start the merge queue again.",
      },
    },
  ],
});

fixture.root.sessionRegistry.load("decision", "/worktrees/decision").receive({
  type: "interview-requested",
  operationId: "operation",
  interviewRequestId: "request",
  record: {
    id: "call",
    sessionId: "decision",
    request: {
      protocol: "cake.request/v1",
      id: "question",
      title: "How often is a failed request retried?",
      responseSchema: { type: "object" },
      view: { type: "form", fields: [{ id: "count", label: "Retries", type: "text" }] },
      fallback: { markdown: "How often is a failed request retried?" },
    },
  },
});
if (!query.has("collapsed")) fixture.root.navigationStore.selectProjectSession("held");
applyDocumentTheme(query.get("theme") === "dark" ? "dark" : "light");
createRoot(document.getElementById("root")!).render(
  <StoreProvider store={fixture.root}>
    <aside
      data-slot="session-waits"
      className="flex h-full flex-col bg-sidebar text-foreground"
      style={{ width: Number(query.get("width")) }}
    >
      <ConversationNavigator projectPath={query.has("collapsed") ? undefined : path} />
    </aside>
  </StoreProvider>,
);
