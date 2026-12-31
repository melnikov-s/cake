import { createRoot } from "react-dom/client";
import { applySnapshot, createStore, effect, mount, untracked } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { defaultProjectSettings } from "../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import type { AutoMergeRequest, MergeQueue } from "../../src/contracts/worktrees/auto-merge";
import type {
  MergeBatchRecord,
  MergeCheckRun,
} from "../../src/contracts/worktrees/merge-queue-history";
import type { MergeQueueWork } from "../../src/contracts/worktrees/merge-queue-work";
import type { UncheckedMerge } from "../../src/contracts/worktrees/fast-track";
import {
  agentProblem,
  checkProblem,
  targetProblem,
} from "../../src/domain/worktrees/mergeQueueProblems";
import { browserMenus } from "../../src/renderer/client/BrowserMenus";
import { App } from "../../src/renderer/components/app";
import { ContextActionMenu } from "../../src/renderer/components/ui/context-action-menu";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationSnapshot } from "../../src/renderer/reducers/ConversationReducer";
import { applyMergeCheckOutput } from "../../src/renderer/reducers/MergeCheckLogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../../src/renderer/reducers/WorktreeOperationReducer";
import { BrowserMenuStore } from "../../src/renderer/stores/BrowserMenuStore";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The real app over real Stores. Only what the backend would send is made up. */
const path = "/project";
const chatId = `project-chat:${"a".repeat(64)}`;
const query = new URLSearchParams(location.search);
const state = query.get("state")!;
const now = Date.now();
const ago = (minutes: number) => now - minutes * 60_000;
const iso = (minutes: number) => new Date(ago(minutes)).toISOString();
const commit = (index: number) => index.toString(16).repeat(40);
const command = "pnpm typecheck && pnpm lint && pnpm test:unit && pnpm test:electron";

const titles = {
  passkey: "Sign in with a passkey",
  usage: "Show plan usage in the sidebar",
  scroll: "Keep the scroll position when a chat reopens",
  drafts: "Move drafts between projects",
  retry: "Retry failed requests",
  libraries: "Update vulnerable libraries",
  editor: "Protect the editor server from websites",
  repair: "Repair the merge batch of 2 sessions",
  count: "Count a resolved session only once",
};
type Id = keyof typeof titles;
const ids = Object.keys(titles) as Id[];
const at = (id: Id) => ({ sessionId: id, commit: commit(ids.indexOf(id) + 1) });
const inBatch = (id: Id) => ({ ...at(id), projectPath: path, title: titles[id] });

const run = (value: Partial<MergeCheckRun>): MergeCheckRun => ({
  id: "check",
  projectPath: path,
  command,
  of: "batch",
  sessionIds: [],
  startedAt: ago(7),
  estimate: { duration: 12 * 60_000, runs: 6 },
  ...value,
});
const steps = (...started: number[]) =>
  command.split(" && ").map((step, index) => ({
    command: step,
    ...(started[index] === undefined ? null : { startedAt: ago(started[index]) }),
  }));
const batch = (value: Partial<MergeBatchRecord>): MergeBatchRecord => ({
  id: "batch",
  repository: "/project/.git",
  projectPaths: [path],
  targetBranch: "main",
  startedBy: "user",
  startedAt: ago(7),
  sessions: [],
  checks: [],
  ...value,
});
const earlier = [
  batch({
    id: "yesterday",
    startedBy: "timer",
    startedAt: ago(190),
    endedAt: ago(171),
    sessions: [
      { ...inBatch("editor"), outcome: "merged", landedCommit: commit(11) },
      {
        ...inBatch("drafts"),
        outcome: "returned",
        reason: "The check fails with this change.",
        checkId: "part",
      },
    ],
    checks: [
      run({
        id: "part",
        of: "part",
        sessionIds: ["drafts"],
        startedAt: ago(180),
        endedAt: ago(174),
        result: "exit",
        steps: steps(180, 179, 178),
        logPath: "/logs/part.log",
        failedTests: {
          names: ["drafts.test.ts > keeps a draft", "drafts.test.ts > moves a draft"],
        },
      }),
    ],
  }),
  batch({
    id: "earlier",
    startedAt: ago(1500),
    endedAt: ago(1488),
    sessions: [
      { ...inBatch("libraries"), title: "Remove duplicate tests", outcome: "merged" },
      { ...inBatch("retry"), title: "Tidy the release notes", outcome: "merged" },
    ],
  }),
];
const rework: MergeQueueWork["workers"][number] = {
  sessionId: "drafts",
  projectPath: path,
  role: "rework",
  task: "Fixing 2 failing tests",
  since: ago(171),
  checkId: "part",
};
const rebase: MergeQueueWork["workers"][number] = {
  sessionId: "libraries",
  projectPath: path,
  role: "rebase",
  task: "Fixing a conflict in auto-merge.md",
  since: ago(16),
};
const waiting = (...waitingIds: Id[]) =>
  waitingIds.map((sessionId) => ({ sessionId, inBatch: false }));
const failedTests = {
  names: [
    "tests/app/renderer/sidebar.test.tsx > counts the delegated sessions",
    "tests/app/renderer/sidebar.test.tsx > keeps the count when a session resolves",
  ],
};
const testError = "AssertionError: expected 'Delegated 2' to be 'Delegated 3'";
/** One run of a check whose steps run beside each other once the first ones passed. */
const beside = (
  step: string,
  started: number,
  usual: number,
  value: Partial<MergeCheckRun> = {},
): MergeCheckRun =>
  run({
    id: step,
    round: "round",
    command: step,
    commit: commit(12),
    sessionIds: ["passkey", "usage"],
    startedAt: ago(started),
    estimate: { duration: usual * 60_000, runs: 6 },
    steps: [{ command: step, startedAt: ago(started), logPath: `/logs/${step}.log` }],
    ...value,
  });
const install = beside("pnpm install --frozen-lockfile", 1.2, 0.2, {
  id: "install",
  endedAt: ago(1),
  result: "passed",
  next: ["pnpm format:check", "pnpm lint", "pnpm typecheck", "pnpm test"],
});
const besideFailed = { result: "exit", exitCode: 1 } as const;
/** The check failed, and so did its failed tests alone. Then an agent got the batch. */
const failedBatch = batch({
  startedBy: "timer",
  startedAt: ago(16),
  sessions: [inBatch("passkey"), inBatch("usage")],
  agent: { sessionId: "repair", worktreePath: "/worktrees/repair", startedAt: ago(4) },
  combined: {
    commit: commit(12),
    steps: command.split(" && ").map((step) => ({ projectPath: path, command: step })),
  },
  checks: [
    run({
      id: "together",
      sessionIds: ["passkey", "usage"],
      commit: commit(12),
      startedAt: ago(16),
      endedAt: ago(5),
      result: "exit",
      steps: steps(16, 15.5, 15),
      logPath: "/Users/me/.cake/logs/worktrees/merge-check-2c3fbd992ba6-eafa65aa.log",
      failedTests,
    }),
    run({
      id: "again",
      retry: true,
      command: "pnpm test:unit",
      sessionIds: ["passkey", "usage"],
      commit: commit(12),
      startedAt: ago(5),
      endedAt: ago(4),
      result: "exit",
      steps: [{ command: "pnpm test:unit", startedAt: ago(5) }],
      logPath: "/Users/me/.cake/logs/worktrees/merge-check-2c3fbd992ba6-d6ca0b10.log",
      failedTests,
      error: testError,
    }),
  ],
});
const repairing: MergeQueueWork["workers"][number] = {
  sessionId: "repair",
  projectPath: path,
  role: "repair-batch",
  task: "Repairing the merge check: 2 failing tests",
  since: ago(4),
  checkId: "again",
};
/** The agent has ended its turn, and Cake runs what failed on main alone. */
const awaited: MergeQueueWork["workers"][number] = {
  ...repairing,
  run: {
    id: "alone",
    command: "pnpm test:unit tests/app/renderer/sidebar.test.tsx",
    targetBranch: "main",
    sessionIds: [],
    repeats: "failed-tests",
    startedAt: ago(2.2),
  },
};
/** A failed check, and what the backend knows about it. */
const failedCheck = (
  check: Partial<MergeCheckRun>,
  more: Partial<Parameters<typeof checkProblem>[0][0]> = {},
) => {
  const failed = run({ result: "exit", ...check });
  return {
    passed: false as const,
    reason: "exit" as const,
    message: "Output",
    logPath: failed.logPath ?? "",
    failedTests: failed.failedTests,
    error: failed.error,
    slept: failed.slept,
    run: failed,
    ...more,
  };
};
const limits = { runs: 3, timeLimit: 60 * 60_000 };
const failure = {
  ...agentProblem(
    {
      summary: "The agent stopped the batch",
      detail:
        "The merge check failed, and an agent had to find out how the batch goes on. It gave up, for this reason:\nBoth tests also fail on main, since the last change to the sidebar. Somebody has to repair main first.",
      fix: "What the agent describes has to be solved, or the session that causes it left out.",
      cause: "batch",
    },
    [failedCheck(failedBatch.checks[1]!)],
    limits,
  ),
  merged: [],
};
const paused = {
  ...targetProblem(
    {
      branch: "main",
      target: commit(10),
      command: "pnpm test:unit",
      failedTests,
      error: testError,
    },
    "Both tests also fail on main without this batch, since “Hide empty sidebar groups”.",
    [failedCheck(failedBatch.checks[1]!)],
  ),
  merged: [],
};
const napped = failedCheck(
  {
    id: "napped",
    result: "sleep",
    slept: 60 * 60_000,
    sessionIds: ["passkey", "usage"],
    startedAt: ago(69),
    endedAt: ago(4),
    steps: steps(69, 68, 67, 66),
    logPath: "/Users/me/.cake/logs/worktrees/merge-check-c5e5b66c44b0-13d22cb0.log",
  },
  { reason: "sleep" },
);
const slept = {
  ...checkProblem([napped], limits),
  merged: [],
};

/** A step that runs on another service and says how far it is. */
const reporting = (value: Partial<MergeCheckRun>, status: string) =>
  beside("pnpm check:github", 6.8, 12, {
    steps: [
      {
        command: "pnpm check:github",
        startedAt: ago(6.8),
        logPath: "/logs/github.log",
        report: {
          status,
          link: { name: "View on GitHub", url: "https://github.com/me/app/runs/7" },
        },
      },
    ],
    ...value,
  });
const reportedFailedRun = reporting(
  { ...besideFailed, endedAt: ago(1), failedTests, error: testError },
  "GitHub: 11 of 11 jobs done, 1 failed · This Mac: passed",
);
const reportedFailure = {
  ...checkProblem([failedCheck(reportedFailedRun)], limits),
  merged: [],
};

interface Scene {
  automatic: boolean;
  queue?: Omit<MergeQueue, "projectPaths">;
  work?: Partial<MergeQueueWork>;
  /** Why Project Chat holds the held session. */
  landingHold?: string;
  /** Sessions that skip the queue. */
  fastTracks?: Id[];
  batches: MergeBatchRecord[];
  outside?: UncheckedMerge[];
}
const held = { sessionId: "libraries", inBatch: false, held: true as const };
const repairBy = (agent: MergeQueueWork["workers"][number]): Scene => ({
  automatic: true,
  queue: {
    sessions: [
      { sessionId: "passkey", inBatch: true },
      { sessionId: "usage", inBatch: true },
      ...waiting("scroll"),
    ],
    activity: "repairing",
    agentSessionId: "repair",
    startsAt: now + 21.5 * 60_000,
  },
  work: { workers: [agent, rework, rebase], unfinished: ["retry"] },
  batches: [failedBatch, ...earlier],
});
const collecting: Scene = {
  automatic: true,
  queue: {
    sessions: [...waiting("passkey", "usage", "scroll"), held],
    startsAt: now + 7.5 * 60_000,
    workingSessions: 2,
    readySessions: 3,
    triggerSessions: 5,
  },
  work: { workers: [rework], unfinished: ["retry"] },
  batches: earlier,
};
/** More work waits while a check runs. */
const adding: Scene = {
  automatic: true,
  queue: {
    sessions: [
      { sessionId: "passkey", inBatch: true },
      { sessionId: "usage", inBatch: true },
      ...waiting("scroll", "drafts", "retry"),
    ],
    activity: "checking",
    startsAt: now + 21.5 * 60_000,
  },
  work: { unfinished: ["libraries"] },
  batches: [
    batch({
      startedBy: "timer",
      sessions: [inBatch("passkey"), inBatch("usage")],
      combined: { commit: commit(12), steps: [] },
      checks: [
        run({
          commit: commit(12),
          sessionIds: ["passkey", "usage"],
          steps: steps(7, 6.2, 5.1),
        }),
      ],
    }),
    ...earlier,
  ],
};
const fastTrack: Scene = { ...collecting, fastTracks: ["retry"] };
const manual: Scene = {
  ...collecting,
  automatic: false,
  queue: { sessions: collecting.queue!.sessions },
};
const scenes: Record<string, Scene> = {
  "fast-track-menu": fastTrack,
  "fast-track-confirm": fastTrack,
  "fast-track-history": {
    automatic: true,
    batches: earlier,
    outside: [
      {
        operationId: "count",
        sessionId: "count",
        title: titles.count,
        repository: "/project/.git",
        projectPath: path,
        targetBranch: "main",
        commit: commit(13),
        mergedAt: ago(42),
        how: "fast-track",
      },
    ],
  },
  paused: {
    automatic: true,
    fastTracks: ["count"],
    queue: { sessions: waiting("passkey", "usage"), paused },
    work: {
      workers: [
        {
          sessionId: "count",
          projectPath: path,
          role: "repair-target",
          task: "Repairing main: 2 failing tests",
          since: ago(3),
        },
      ],
      unfinished: ["retry"],
    },
    batches: [
      {
        ...failedBatch,
        endedAt: ago(4),
        sessions: [
          { ...inBatch("passkey"), outcome: "left" },
          { ...inBatch("usage"), outcome: "left" },
        ],
        problem: paused,
      },
      ...earlier,
    ],
  },
  waiting: collecting,
  "add-all": adding,
  "add-selected": adding,
  "add-confirm": adding,
  selected: manual,
  starting: manual,
  settings: collecting,
  "queue-settings": collecting,
  history: { automatic: true, batches: earlier },
  rechecking: {
    automatic: true,
    queue: {
      sessions: [
        { sessionId: "passkey", inBatch: true },
        { sessionId: "usage", inBatch: true },
      ],
      activity: "checking",
      agentSessionId: "repair",
    },
    batches: [
      {
        ...failedBatch,
        startedAt: ago(30),
        sessions: [inBatch("passkey"), { ...inBatch("usage"), joinedAt: ago(1.3) }],
        earlierAgents: [
          {
            sessionId: "repair-lint",
            worktreePath: "/worktrees/repair-lint",
            startedAt: ago(25),
            failure: "pnpm lint fails",
            repair: { reason: "Remove an import that nothing uses", commit: commit(11) },
          },
        ],
        repair: {
          managerSessionId: "repair",
          reason: "Count a resolved session only once",
          commit: commit(14),
        },
        checks: [
          ...failedBatch.checks,
          { ...install, commit: commit(14) },
          beside("pnpm format:check", 1, 0.05, {
            commit: commit(14),
            endedAt: ago(0.95),
            result: "passed",
          }),
          beside("pnpm lint", 1, 0.2, { commit: commit(14), endedAt: ago(0.8), result: "passed" }),
          beside("pnpm typecheck", 1, 0.5, {
            commit: commit(14),
            endedAt: ago(0.5),
            result: "passed",
          }),
          beside("pnpm test", 1, 3, { id: "check", commit: commit(14) }),
        ],
      },
      ...earlier,
    ],
  },
  "landing-hold": { ...collecting, landingHold: "Waiting for the full check of main" },
  "all-held": {
    ...collecting,
    queue: {
      sessions: [...waiting("passkey", "usage", "scroll")].map((session) => ({
        ...session,
        held: true as const,
        holdReason: "Waiting for the full check of main",
      })),
    },
  },
  checking: {
    automatic: true,
    queue: {
      sessions: [
        { sessionId: "passkey", inBatch: true },
        { sessionId: "usage", inBatch: true },
        ...waiting("scroll"),
      ],
      activity: "checking",
      startsAt: now + 21.5 * 60_000,
    },
    work: { workers: [rework], unfinished: ["retry", "libraries"] },
    batches: [
      batch({
        startedBy: "timer",
        sessions: [inBatch("passkey"), inBatch("usage")],
        checks: [run({ sessionIds: ["passkey", "usage"], steps: steps(7, 6.2, 5.1) })],
      }),
      ...earlier,
    ],
  },
  parallel: {
    automatic: true,
    queue: {
      sessions: [
        { sessionId: "passkey", inBatch: true },
        { sessionId: "usage", inBatch: true },
        ...waiting("scroll"),
      ],
      activity: "checking",
      startsAt: now + 21.5 * 60_000,
    },
    work: { workers: [rework], unfinished: ["retry", "libraries"] },
    batches: [
      batch({
        startedBy: "timer",
        startedAt: ago(1.2),
        sessions: [inBatch("passkey"), inBatch("usage")],
        checks: [
          install,
          beside("pnpm format:check", 1, 0.05, { endedAt: ago(0.95), result: "passed" }),
          beside("pnpm lint", 1, 0.2, { ...besideFailed, endedAt: ago(0.8) }),
          beside("pnpm typecheck", 1, 1.2),
          beside("pnpm test", 1, 14),
        ],
      }),
      ...earlier,
    ],
  },
  reporting: {
    automatic: true,
    queue: {
      sessions: [
        { sessionId: "passkey", inBatch: true },
        { sessionId: "usage", inBatch: true },
        ...waiting("scroll"),
      ],
      activity: "checking",
      startsAt: now + 21.5 * 60_000,
    },
    batches: [
      batch({
        startedBy: "timer",
        startedAt: ago(7),
        sessions: [inBatch("passkey"), inBatch("usage")],
        checks: [
          {
            ...install,
            startedAt: ago(7),
            endedAt: ago(6.8),
            steps: [{ command: install.command, startedAt: ago(7) }],
            next: ["pnpm check:github"],
          },
          reporting(
            {},
            "GitHub: 9 of 11 jobs done, 1 waiting for a machine · This Mac: running the macOS tests",
          ),
        ],
      }),
      ...earlier,
    ],
  },
  "reported-failure": {
    automatic: true,
    queue: {
      sessions: waiting("passkey", "usage"),
      problem: reportedFailure,
      stopped: "problem",
    },
    batches: [
      batch({
        startedBy: "timer",
        startedAt: ago(16),
        endedAt: ago(1),
        sessions: [
          { ...inBatch("passkey"), outcome: "left" },
          { ...inBatch("usage"), outcome: "left" },
        ],
        checks: [reportedFailedRun],
        problem: reportedFailure,
      }),
      ...earlier,
    ],
  },
  repairing: repairBy(repairing),
  "repair-waiting": repairBy(awaited),
  "repair-session": repairBy(awaited),
  "repair-idle": repairBy({ ...repairing, idleSince: ago(1.4) }),
  "merge-now": {
    automatic: true,
    queue: {
      sessions: [
        { sessionId: "passkey", inBatch: true },
        {
          sessionId: "usage",
          inBatch: true,
          held: true,
          holdReason: "Waiting for the new plan names",
        },
        ...waiting("scroll"),
      ],
      activity: "repairing",
      agentSessionId: "repair",
      startsAt: now + 21.5 * 60_000,
    },
    work: { workers: [repairing, rework], unfinished: ["retry"] },
    batches: [failedBatch, ...earlier],
  },
  repaired: {
    automatic: true,
    batches: [
      {
        ...failedBatch,
        endedAt: ago(1),
        sessions: [
          { ...inBatch("passkey"), outcome: "merged", landedCommit: commit(13) },
          {
            ...inBatch("usage"),
            outcome: "left",
            reason:
              "Rejected: It counts sessions that the sidebar hides. The rule has to be agreed.",
          },
        ],
        carriedRepairs: [
          {
            batchId: "stopped",
            sessionId: "repair-clock",
            reason: "Wait for the saved line instead of a fixed time",
            from: commit(12),
            commit: commit(13),
            sessionIds: ["passkey"],
            applied: { onto: commit(14), commit: commit(15) },
          },
          {
            batchId: "interrupted",
            sessionId: "repair-export",
            reason: "Stop exporting two types.",
            from: commit(16),
            commit: commit(17),
            sessionIds: ["usage", "search"],
            problem:
              "It was made together with work that is not in this batch: “Search in archived chats”.",
          },
        ],
        earlierAgents: [
          {
            sessionId: "repair-lint",
            worktreePath: "/worktrees/repair-lint",
            startedAt: ago(14),
            failure: "pnpm lint fails",
            repair: { reason: "Remove an import that nothing uses", commit: commit(11) },
          },
        ],
        agent: { ...failedBatch.agent!, failure: "2 failing tests" },
        repair: {
          managerSessionId: "repair",
          reason: "Count a resolved session only once",
          commit: commit(14),
        },
        checks: [
          ...failedBatch.checks,
          run({
            id: "after",
            sessionIds: ["passkey"],
            commit: commit(14),
            startedAt: ago(3),
            endedAt: ago(1),
            result: "passed",
            decisions: [
              {
                step: "pnpm typecheck",
                from: commit(12),
                reason: "The fix changes one expression in a test helper",
              },
              {
                step: "pnpm test:unit",
                from: commit(12),
                command: "pnpm test:unit tests/app/renderer/sidebar.test.tsx",
                reason: "Nothing else uses the helper",
              },
            ],
          }),
        ],
      },
      ...earlier,
    ],
  },
  closing: {
    automatic: true,
    queue: {
      sessions: waiting("scroll"),
      closing: ["passkey", "usage"],
      workingSessions: 2,
      readySessions: 1,
      triggerSessions: 5,
      startsAt: now + 7.5 * 60_000,
    },
    work: { workers: [rework], unfinished: ["retry"] },
    batches: [
      batch({
        startedBy: "timer",
        endedAt: now,
        sessions: [
          { ...inBatch("passkey"), outcome: "merged", landedCommit: commit(13) },
          { ...inBatch("usage"), outcome: "merged", landedCommit: commit(14) },
        ],
      }),
      ...earlier,
    ],
  },
  stopped: {
    automatic: true,
    queue: {
      sessions: waiting("passkey", "usage"),
      problem: failure,
      stopped: "problem",
    },
    work: { workers: [rework], unfinished: ["retry"] },
    batches: [
      {
        ...failedBatch,
        endedAt: ago(1),
        sessions: [
          { ...inBatch("passkey"), outcome: "left" },
          { ...inBatch("usage"), outcome: "left" },
        ],
        problem: failure,
      },
      ...earlier,
    ],
  },
  slept: {
    automatic: true,
    queue: { sessions: waiting("passkey", "usage"), problem: slept, stopped: "problem" },
    work: { workers: [], unfinished: ["retry"] },
    batches: [
      batch({
        startedBy: "timer",
        startedAt: ago(200),
        endedAt: ago(4),
        sessions: [
          { ...inBatch("passkey"), outcome: "left" },
          { ...inBatch("usage"), outcome: "left" },
        ],
        checks: [napped.run],
        problem: slept,
      }),
      ...earlier,
    ],
  },
  empty: { automatic: true, batches: [] },
};
const scene = scenes[state]!;
const listed = ids.filter(
  (id) =>
    id !== "editor" &&
    (id !== "count" || state === "paused") &&
    (id !== "repair" || scene.queue?.agentSessionId === "repair"),
);
const working = new Set<string>([
  ...(scene.work?.unfinished ?? []),
  ...(scene.work?.workers ?? []).flatMap(({ sessionId, run, idleSince }) =>
    run || idleSince !== undefined ? [] : [sessionId],
  ),
]);

const menus = mount(createStore(BrowserMenuStore));
const fixture = createRendererStoreFixture({
  client: {
    projectSessions: { open: async () => undefined },
    // The desktop app shows this menu natively, which no page can draw.
    electron: browserMenus(menus),
    managedWorktrees: {
      setFastTrack: async () => ({ outcome: "confirm", inBatch: false }),
      // Cake has not answered yet.
      startMergeBatch: () => new Promise(() => undefined),
    },
  },
  browserHost: query.has("browser"),
  projects: [
    {
      ...projectRecord({ path, name: "Cake" }),
      settings: {
        ...defaultProjectSettings(),
        mergeCheckCommand: command,
      },
    },
    projectRecord({ path: "/docs", name: "Docs" }),
  ],
  sessions:
    state === "empty"
      ? []
      : listed.map((id, index) =>
          sessionSummary({
            sessionId: id,
            title: titles[id],
            projectPath: path,
            workingDirectory: `/worktrees/${id}`,
            purpose: "delegated",
            createdAt: iso(60 + index * 9),
            modifiedAt: iso(3 + index * 6),
            running: working.has(id),
            ...(working.has(id) ? { workingStartedAt: ago(3 + index) } : null),
          }),
        ),
});
applySnapshot(fixture.models.cakeChatCatalog, {
  loaded: true,
  sessions: [
    { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
    { sessionId: chatId, title: "Project Chat", projectPath: path },
  ].map((chat) => ({
    ...chat,
    createdAt: iso(9_000),
    modifiedAt: iso(9),
    messageCount: 1,
    resolved: false,
    unread: false,
  })),
});
applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
  operations: [],
  autoMergeProjects: [{ projectPath: path, enabled: scene.automatic, epoch: "one", status: "" }],
  autoMergeRequests: (scene.queue?.sessions ?? []).map(
    ({ sessionId }, index): AutoMergeRequest => ({
      ...at(sessionId as Id),
      id: sessionId,
      projectPath: path,
      workspacePath: `/worktrees/${sessionId}`,
      readyToMerge: true,
      epoch: "one",
      runId: "run",
      state: "ready",
      queuedAt: ago(7.5 - index * 2),
    }),
  ),
  landingHolds: scene.landingHold ? [{ sessionId: held.sessionId, reason: scene.landingHold }] : [],
  fastTracks: listed
    .filter((id) => id !== "repair")
    .map((sessionId) => ({
      sessionId,
      enabled: scene.fastTracks?.includes(sessionId) ?? false,
    })),
  mergeQueues: scene.queue ? [{ projectPaths: [path], ...scene.queue }] : [],
  mergeQueueWork: scene.work
    ? [{ projectPath: path, unfinished: [], workers: [], abandoned: [], ...scene.work }]
    : [],
});
applySnapshot(fixture.models.mergeBatches, {
  projectPath: path,
  batches: scene.batches,
  outside: scene.outside ?? [],
});
/** Made-up output, whichever step is open. */
const output = [
  " ✓ tests/app/domain/mergeQueue.test.ts (41 tests) 812ms",
  " ✓ tests/app/domain/worktreeLifecycle.test.ts (18 tests) 390ms",
  " ✓ tests/app/renderer/drafts.test.tsx (12 tests) 1240ms",
  " ✓ tests/app/renderer/sidebar.test.tsx (27 tests) 2011ms",
].join("\n");
effect(() => {
  const target = fixture.root.mergeQueueStore.openLog;
  if (target)
    untracked(() =>
      applyMergeCheckOutput(fixture.models.mergeCheckLog, target, {
        from: 0,
        to: output.length,
        text: output,
      }),
    );
});

if (query.has("browser")) document.documentElement.dataset.host = "browser";
const theme = query.get("theme") === "dark" ? "dark" : "light";
// The app applies the theme of its own settings once it renders.
fixture.root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
if (query.has("browser")) fixture.root.workspaceNavigatorStore.close();
else fixture.root.workspaceNavigatorStore.show("sessions");
await fixture.root.navigationStore.openMergeQueue(path);
if (state === "repair-session") {
  applyConversationSnapshot(
    fixture.root.sessionRegistry.load("repair", "/worktrees/repair").model,
    {
      sessionId: "repair",
      sessionFile: "/sessions/repair.jsonl",
      parts: [
        {
          id: "1",
          entryId: "1",
          kind: "text",
          role: "assistant",
          text: "Both tests count sessions, which neither session changed. I run them on main alone to see whether they fail there too.",
          status: "complete",
        },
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
    },
  );
  fixture.root.navigationStore.selectProjectSession("repair");
  fixture.root.projectWorkbenchStore.showLoadedSession("repair");
  fixture.root.sessionLayoutStore.showSession("repair");
}
if (state === "settings") fixture.root.projectSettingsStore.open(path);
createRoot(document.getElementById("root")!).render(
  <StoreProvider store={fixture.root}>
    <App browserMode={query.has("browser")} />
    <ContextActionMenu store={menus} />
  </StoreProvider>,
);
