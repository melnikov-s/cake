/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  defaultApplicationState,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { AutoMergeRequest, MergeQueue } from "../../../src/contracts/worktrees/auto-merge";
import type {
  MergeBatchRecord,
  MergeCheckOutput,
  MergeCheckRun,
} from "../../../src/contracts/worktrees/merge-queue-history";
import type { SessionFastTrack, UncheckedMerge } from "../../../src/contracts/worktrees/fast-track";
import type { MergeQueueWork } from "../../../src/contracts/worktrees/merge-queue-work";
import type { Client } from "../../../src/renderer/client/Client";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { AppSurface } from "../../../src/renderer/components/app-surface";
import { WorkspaceNavigatorContent } from "../../../src/renderer/components/workspace-navigator-content";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../../../src/renderer/reducers/WorktreeOperationReducer";
import { applyMergeCheckOutput } from "../../../src/renderer/reducers/MergeCheckLogReducer";
import { fixtureTimestamp, projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { installHistoryEdges } from "./history-edges";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const cake = "/cake";
const docs = "/docs";
const cakeChat = `project-chat:${"a".repeat(64)}`;
const docsChat = `project-chat:${"b".repeat(64)}`;
const commits = { first: "1".repeat(40), second: "2".repeat(40), third: "3".repeat(40) };
const sessions = [
  sessionSummary({ sessionId: "planner", projectPath: cake, purpose: "user" }),
  ...["first", "second", "third", "fixer"].map((sessionId) =>
    sessionSummary({ sessionId, projectPath: cake, purpose: "delegated" }),
  ),
  sessionSummary({ sessionId: "linter", projectPath: cake, purpose: "delegated", resolved: true }),
];
const waiting = (...ids: string[]) => ids.map((sessionId) => ({ sessionId, inBatch: false }));
const batch = (...ids: string[]) => ids.map((sessionId) => ({ sessionId, inBatch: true }));

type Commands = Client["managedWorktrees"];

function setup(settings: Partial<ProjectSettings> = {}) {
  let enabled = true;
  let latest: { queue?: MergeQueue; work?: MergeQueueWork } = {};
  let landingHolds: { sessionId: string; reason: string }[] = [];
  let fastTracks: SessionFastTrack[] = [];
  const setAutoMerge = vi.fn<Commands["setAutoMerge"]>(async (_path, next) => {
    enabled = next;
    act(publish);
  });
  const startMergeBatch = vi.fn<Commands["startMergeBatch"]>(async () => undefined);
  const addToMergeBatch = vi.fn<Commands["addToMergeBatch"]>(async (_path, { batchId }) => ({
    batchId,
    notAdded: [],
  }));
  const stopMergeBatch = vi.fn<Commands["stopMergeBatch"]>(async () => undefined);
  const mergeNow = vi.fn<Commands["mergeNow"]>(async () => ({
    outcome: "merging",
    batchId: "batch",
  }));
  const holdMergeWork = vi.fn<Commands["holdMergeWork"]>(async () => undefined);
  const returnMergeWork = vi.fn<Commands["returnMergeWork"]>(async () => undefined);
  const readMergeCheckOutput = vi.fn<Commands["readMergeCheckOutput"]>();
  const saveProject = (next: Partial<ProjectSettings>, manager?: string) =>
    act(() =>
      applySnapshot(fixture.models.projects, {
        projects: fixture.models.projects.projects.map((item) => ({
          ...projectRecord({ path: item.path, name: item.name }),
          settings: { ...item.settings, ...(item.path === cake ? next : null) },
          ...(item.path === cake && manager ? { mergeManagerSessionId: manager } : null),
        })),
      }),
    );
  const setProjectSettings = vi.fn<Client["workspaces"]["setProjectSettings"]>(
    async (_path, next) => {
      saveProject(next);
      return defaultApplicationState();
    },
  );
  const fixture = createRendererStoreFixture({
    projects: [
      projectRecord({ path: cake, name: "Cake" }),
      projectRecord({ path: docs, name: "Docs" }),
    ],
    sessions,
    client: {
      managedWorktrees: {
        setAutoMerge,
        startMergeBatch,
        addToMergeBatch,
        stopMergeBatch,
        mergeNow,
        holdMergeWork,
        returnMergeWork,
        readMergeCheckOutput,
      },
      workspaces: { setProjectSettings },
      projectSessions: { open: async () => undefined },
    },
  });
  function publish() {
    applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
      operations: [],
      autoMergeProjects: [{ projectPath: cake, enabled, epoch: String(enabled), status: "" }],
      autoMergeRequests: Object.entries(commits).map(([sessionId, commit]): AutoMergeRequest => ({
        id: sessionId,
        sessionId,
        projectPath: cake,
        workspacePath: `/worktrees/${sessionId}`,
        commit,
        readyToMerge: true,
        epoch: "1",
        runId: "run",
        state: "ready",
        queuedAt: Date.parse(fixtureTimestamp),
      })),
      landingHolds,
      fastTracks,
      mergeQueues: latest.queue ? [latest.queue] : [],
      mergeQueueWork: latest.work ? [latest.work] : [],
    });
  }
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      ...[
        [cakeChat, cake],
        [docsChat, docs],
      ].map(([sessionId, projectPath]) => ({
        sessionId,
        projectPath,
        title: "Project Chat",
        createdAt: fixtureTimestamp,
        modifiedAt: fixtureTimestamp,
        messageCount: 1,
        resolved: false,
        unread: false,
      })),
    ],
  });
  saveProject({ mergeCheckCommand: "pnpm test", mergeBatchStart: "manual", ...settings });
  fixture.root.workspaceNavigatorStore.show("sessions");
  fixture.root.navigationStore.selectCakeChat(cakeChat);
  publish();
  const openExternalUrl = vi.fn<(url: string) => void>();
  render(
    <StoreProvider store={fixture.root}>
      <MarkdownLinkProvider actions={{ openExternalUrl, openSession: () => undefined }}>
        <main>
          <AppSurface browserMode={false} />
        </main>
        <WorkspaceNavigatorContent />
      </MarkdownLinkProvider>
    </StoreProvider>,
  );
  const user = userEvent.setup();
  return {
    ...fixture,
    user,
    openExternalUrl,
    setAutoMerge,
    startMergeBatch,
    addToMergeBatch,
    stopMergeBatch,
    mergeNow,
    holdMergeWork,
    returnMergeWork,
    readMergeCheckOutput,
    setProjectSettings,
    saveProject,
    show: (queue?: Omit<MergeQueue, "projectPaths">, work?: Partial<MergeQueueWork>) => {
      latest = {
        ...(queue ? { queue: { projectPaths: [cake], ...queue } } : null),
        ...(work
          ? { work: { projectPath: cake, unfinished: [], workers: [], abandoned: [], ...work } }
          : null),
      };
      act(publish);
    },
    holdLanding: (...holds: typeof landingHolds) => {
      landingHolds = holds;
      act(publish);
    },
    showBatches: (...batches: MergeBatchRecord[]) =>
      act(() => applySnapshot(fixture.models.mergeBatches, { projectPath: cake, batches })),
    showHistory: (batches: MergeBatchRecord[], outside: UncheckedMerge[]) =>
      act(() =>
        applySnapshot(fixture.models.mergeBatches, { projectPath: cake, batches, outside }),
      ),
    fastTrack: (...sessionIds: string[]) => {
      fastTracks = sessionIds.map((sessionId) => ({ sessionId, enabled: true }));
      act(publish);
    },
    /** What the backend sends for the open log. */
    print: (part: Partial<MergeCheckOutput> & { text: string }) => {
      const target = fixture.root.mergeQueueStore.openLog;
      if (!target) throw new Error("No log is open");
      act(() =>
        applyMergeCheckOutput(fixture.models.mergeCheckLog, target, {
          from: 0,
          to: (part.from ?? 0) + part.text.length,
          ...part,
        }),
      );
      return target;
    },
    open: () => user.click(queueRow()),
    [Symbol.dispose]() {
      cleanup();
      fixture[Symbol.dispose]();
    },
  };
}

const list = () => within(screen.getByRole("region", { name: "Project Sessions" }));
const queueRow = () => list().getByRole("button", { name: /^Merge queue: / });
const main = () => within(screen.getByRole("main"));
const view = () => within(main().getByRole("region", { name: "Merge queue" }));
const part = (name: string) => within(view().getByRole("region", { name }));
const facts = () => view().getByRole("banner").textContent;
const rowText = () => queueRow().textContent;
const headline = () => view().getByRole("heading", { level: 1 }).textContent;
const record = (value: Partial<MergeBatchRecord>): MergeBatchRecord => ({
  id: "batch",
  repository: "/cake/.git",
  projectPaths: [cake],
  targetBranch: "main",
  startedBy: "user",
  startedAt: Date.now() - 120_000,
  sessions: [],
  checks: [],
  ...value,
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("opens the queue in place of Project Chat, and leaves it for the chat or a session", async () => {
  using fixture = setup();
  fixture.show(
    { sessions: waiting("first") },
    {
      workers: [
        {
          sessionId: "fixer",
          projectPath: cake,
          role: "repair-target",
          task: "Repairing main: 2 failing tests",
          since: 1,
        },
      ],
    },
  );
  expect(main().queryByRole("region", { name: "Merge queue" })).toBeNull();
  await fixture.open();
  expect(headline()).toBe("1 session waits for you to start");
  expect(queueRow().getAttribute("aria-current")).toBe("page");
  expect(list().getAllByRole("button", { current: "page" })).toHaveLength(1);
  expect(main().queryByRole("textbox", { name: /message/i })).toBeNull();

  // The path of a session that the queue lists leads back to it.
  await fixture.user.click(part("Working for the queue").getByRole("button", { name: "fixer" }));
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("fixer"),
  );
  await fixture.user.click(main().getByRole("button", { name: "Merge queue" }));
  await waitFor(() => expect(headline()).toBe("1 session waits for you to start"));

  // Back from a session returns to the queue; choosing Project Chat shows the chat.
  await fixture.user.click(part("Next batch").getByRole("button", { name: "first" }));
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("first"),
  );
  await act(async () => fixture.root.navigationStore.navigateBack());
  await waitFor(() => expect(headline()).toBe("1 session waits for you to start"));
  await act(() => fixture.root.navigationStore.openProjectChat(cake));
  expect(main().queryByRole("region", { name: "Merge queue" })).toBeNull();
});

it("starts only what the user selected, at the commits that were shown", async () => {
  using fixture = setup();
  fixture.show({ sessions: waiting("first", "second", "third") });
  await fixture.open();
  const next = part("Next batch");
  await fixture.user.click(next.getByRole("checkbox", { name: "Select first" }));
  await fixture.user.click(next.getByRole("checkbox", { name: "Select third" }));
  await fixture.user.click(next.getByRole("button", { name: "Check and merge 2 selected" }));
  expect(fixture.startMergeBatch.mock.calls).toEqual([
    [
      cake,
      [
        { sessionId: "first", commit: commits.first },
        { sessionId: "third", commit: commits.third },
      ],
    ],
  ]);
  // That batch began and ended.
  fixture.show({ sessions: batch("first", "third"), activity: "checking" });
  fixture.show({ sessions: waiting("first", "second", "third") });
  await fixture.user.click(next.getByRole("button", { name: "Check and merge all" }));
  expect(fixture.startMergeBatch.mock.calls[1]).toEqual([cake, undefined]);
  fixture.show({ sessions: batch("first", "second", "third"), activity: "checking" });
  fixture.show({ sessions: waiting("first", "second", "third") });

  // Work that left the queue meanwhile is not selected any more.
  await fixture.user.click(next.getByRole("checkbox", { name: "Select all" }));
  fixture.show({ sessions: waiting("second") });
  expect(next.getByRole("button", { name: "Check and merge 1 selected" })).toBeTruthy();
});

/** An answer of Cake that the test gives later. */
function delayed<T>() {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return {
    promise,
    accept: (value: T) => act(async () => resolve(value)),
    refuse: (message: string) => act(async () => reject(new Error(message))),
  };
}
const included = () =>
  within(view().getByRole("list", { name: "Sessions in this batch" }))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("button")?.getAttribute("aria-label"));
const checked = () =>
  part("Next batch")
    .getAllByRole<HTMLInputElement>("checkbox", { name: /^Select (?!all)/ })
    .flatMap((box) => (box.checked ? [box.getAttribute("aria-label")] : []));

it("shows the starting batch at the press, in the place of the running one, and starts it once", async () => {
  using fixture = setup();
  const answer = delayed<undefined>();
  fixture.startMergeBatch.mockReturnValue(answer.promise);
  const held = { ...waiting("third")[0]!, held: true as const };
  fixture.show({ sessions: [...waiting("first", "second"), held] });
  await fixture.open();
  const start = part("Next batch").getByRole("button", { name: "Check and merge all" });
  act(() => {
    start.click();
    start.click();
  });
  const isStarting = () => {
    expect(headline()).toBe("Starting a batch of 2 sessions");
    expect(rowText()).toBe("Merge queueStarting 2");
    expect(included()).toEqual(["first", "second"]);
    for (const name of ["Merge now…", "Stop batch…"])
      expect(part("Current batch").getByRole("button", { name })).toHaveProperty("disabled", true);
  };
  isStarting();
  expect(part("Current batch").getByText(/elapsed$/)).toBeTruthy();
  expect(part("Next batch").queryByRole("checkbox", { name: "Select first" })).toBeNull();
  expect(part("Next batch").getByText("Held")).toBeTruthy();
  const row = view().getByRole("button", { name: "first" });

  // Cake accepted it, and its queue still shows the time before that. More work joins meanwhile.
  await answer.accept(undefined);
  isStarting();
  fixture.show({ sessions: [...waiting("first", "second", "planner"), held] });
  isStarting();
  const next = part("Next batch").getByRole("button", { name: "Check and merge all next" });
  expect(next).toHaveProperty("disabled", true);
  expect(fixture.startMergeBatch.mock.calls).toEqual([[cake, undefined]]);

  // One of them was not ready any more. What Cake says counts.
  fixture.showBatches(record({ startedAt: Date.now() }));
  fixture.show({
    sessions: [...batch("first"), ...waiting("second", "planner"), held],
    activity: "combining",
  });
  expect(headline()).toBe("Combining 1 session");
  expect(included()).toEqual(["first"]);
  expect(view().getByRole("button", { name: "first" })).toBe(row);
  expect(part("Current batch").getByRole("button", { name: "Stop batch…" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(next).toHaveProperty("disabled", false);

  // Nothing of the request is left once that batch is over.
  fixture.show({ sessions: waiting("second") });
  expect(headline()).toBe("1 session waits for you to start");
});

it("puts the work and the selection back with the reason if Cake refuses the start", async () => {
  using fixture = setup();
  const answer = delayed<undefined>();
  fixture.startMergeBatch.mockReturnValueOnce(answer.promise);
  fixture.show({ sessions: waiting("first", "second", "third") });
  await fixture.open();
  await fixture.user.click(part("Next batch").getByRole("checkbox", { name: "Select first" }));
  await fixture.user.click(part("Next batch").getByRole("checkbox", { name: "Select third" }));
  const press = () =>
    fixture.user.click(
      part("Next batch").getByRole("button", { name: "Check and merge 2 selected" }),
    );
  await press();
  expect(included()).toEqual(["first", "third"]);
  expect(checked()).toEqual([]);

  await answer.refuse("Nothing started: look at the queue again.");
  expect(headline()).toBe("3 sessions wait for you to start");
  expect(view().queryByRole("list", { name: "Sessions in this batch" })).toBeNull();
  expect(checked()).toEqual(["Select first", "Select third"]);
  expect(fixture.root.toastStore.toasts).toMatchObject([
    {
      title: "Could not start the merge queue",
      message: "Nothing started: look at the queue again.",
    },
  ]);
  await press();
  expect(headline()).toBe("Starting a batch of 2 sessions");
  expect(fixture.startMergeBatch).toHaveBeenCalledTimes(2);
});

it("does not wait forever for a batch that Cake accepted and never began", async () => {
  using fixture = setup();
  fixture.show({ sessions: waiting("first", "second") });
  await fixture.open();
  await fixture.user.click(part("Next batch").getByRole("checkbox", { name: "Select first" }));
  vi.useFakeTimers({ now: Date.now() });
  await act(async () =>
    part("Next batch").getByRole("button", { name: "Check and merge 1 selected" }).click(),
  );
  act(() => vi.advanceTimersByTime(9_000));
  expect(headline()).toBe("Starting a batch of 1 session");
  act(() => vi.advanceTimersByTime(1_000));
  expect(headline()).toBe("2 sessions wait for you to start");
  expect(checked()).toEqual(["Select first"]);
  expect(fixture.root.toastStore.toasts).toMatchObject([
    { title: "The merge queue has not changed yet" },
  ]);
});

it("shows a new stop that came before the batch was seen", async () => {
  using fixture = setup();
  const stop = (summary: string) => ({
    sessions: waiting("first"),
    problem: { summary, detail: "Nothing was merged.", merged: [], cause: "batch" as const },
    stopped: "problem" as const,
  });
  fixture.show(stop("Check failed"));
  await fixture.open();
  await fixture.user.click(view().getByRole("button", { name: "Start again" }));
  expect(headline()).toBe("Starting a batch of 1 session");
  expect(view().queryByRole("region", { name: "Problem" })).toBeNull();
  fixture.show(stop("Check failed again"));
  expect(headline()).toBe("Check failed again");
  expect(facts()).toContain("Stopped Nothing was merged 1 session waiting");
});

it("shows at the press what joins the next or the current batch, and what is held or stops", async () => {
  using fixture = setup();
  fixture.showBatches(checkOfFirst());
  const queue = (...others: MergeQueue["sessions"]) =>
    fixture.show({ sessions: [...batch("first"), ...others], activity: "checking" });
  queue(...waiting("second", "third"));
  await fixture.open();
  const next = part("Next batch");
  const rowOf = (name: string) =>
    next.getByRole("checkbox", { name: `Select ${name}` }).closest("li")?.textContent;
  const button = (name: string) => next.getByRole("button", { name });
  const select = (name: string) =>
    fixture.user.click(next.getByRole("checkbox", { name: `Select ${name}` }));

  const start = delayed<undefined>();
  fixture.startMergeBatch.mockReturnValueOnce(start.promise);
  await select("second");
  await fixture.user.click(button("Check and merge 1 selected next"));
  expect(rowOf("second")).toContain("In the next batch");
  expect(rowOf("third")).not.toContain("In the next batch");
  expect(headline()).toBe("Checking 1 session");
  expect(button("Check and merge all next")).toHaveProperty("disabled", true);
  await start.refuse("Not now.");
  expect(rowOf("second")).not.toContain("In the next batch");
  expect(checked()).toEqual(["Select second"]);

  const hold = delayed<undefined>();
  fixture.holdMergeWork.mockReturnValueOnce(hold.promise);
  await fixture.user.click(button("Hold"));
  expect(rowOf("second")).toContain("Held");
  await hold.accept(undefined);
  // The queue does not show the hold yet, and the user changes that decision.
  await select("second");
  await fixture.user.click(button("Release"));
  expect(rowOf("second")).not.toContain("Held");
  expect(fixture.holdMergeWork.mock.calls.map(([, { held }]) => held)).toEqual([true, false]);

  const add = delayed<Awaited<ReturnType<Commands["addToMergeBatch"]>>>();
  fixture.addToMergeBatch.mockReturnValueOnce(add.promise);
  await fixture.user.click(button("Add all to current batch"));
  const dialog = within(screen.getByRole("dialog"));
  await fixture.user.click(dialog.getByRole("button", { name: "Add and check again" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(rowOf("second")).toContain("Joins the current batch");
  expect(rowOf("third")).toContain("Joins the current batch");
  await add.accept({ batchId: "batch", notAdded: [{ sessionId: "third", reason: "Held" }] });
  expect(rowOf("second")).toContain("Joins the current batch");
  expect(rowOf("third")).not.toContain("Joins the current batch");

  const stop = delayed<undefined>();
  fixture.stopMergeBatch.mockReturnValueOnce(stop.promise);
  const stopButton = () => part("Current batch").getByRole("button", { name: "Stop batch…" });
  await fixture.user.click(stopButton());
  await fixture.user.click(screen.getByRole("button", { name: "Stop batch" }));
  expect(headline()).toBe("Stopping the batch");
  expect(stopButton()).toHaveProperty("disabled", true);
  await stop.refuse("Nothing was stopped.");
  expect(headline()).toBe("Checking 1 session");
  expect(stopButton()).toHaveProperty("disabled", false);
});

it("holds, releases and sends back what the user selected", async () => {
  using fixture = setup();
  fixture.show({ sessions: [...waiting("first"), { ...waiting("second")[0]!, held: true }] });
  await fixture.open();
  const next = part("Next batch");
  const button = (name: string) => next.getByRole("button", { name });
  expect(next.getByText("Held")).toBeTruthy();
  // They act on a selection, so without one they are not there.
  for (const name of ["Hold", "Release", "Request changes…"])
    expect(next.queryByRole("button", { name })).toBeNull();
  await fixture.user.click(next.getByRole("checkbox", { name: "Select first" }));
  expect(next.queryByRole("button", { name: "Release" })).toBeNull();
  await fixture.user.click(button("Hold"));
  const held = (...ids: string[]) =>
    waiting("first", "second").map((session) =>
      ids.includes(session.sessionId) ? { ...session, held: true as const } : session,
    );
  fixture.show({ sessions: held("first", "second") });
  await fixture.user.click(next.getByRole("checkbox", { name: "Select second" }));
  expect(next.queryByRole("button", { name: "Hold" })).toBeNull();
  expect(button("Check and merge all")).toHaveProperty("disabled", true);
  await fixture.user.click(button("Release"));
  expect(fixture.holdMergeWork.mock.calls).toEqual([
    [cake, { sessionIds: ["first"], held: true }],
    [cake, { sessionIds: ["second"], held: false }],
  ]);

  // The user releases what Project Chat holds the same way.
  fixture.show({ sessions: held() });
  fixture.show({ sessions: held("second") });
  fixture.holdLanding({ sessionId: "second", reason: "Waiting for the full check of main" });
  expect(next.getByText("On hold: Waiting for the full check of main")).toBeTruthy();
  await fixture.user.click(next.getByRole("checkbox", { name: "Select second" }));
  await fixture.user.click(button("Release"));
  expect(fixture.holdMergeWork.mock.calls[2]).toEqual([
    cake,
    { sessionIds: ["second"], held: false },
  ]);

  await fixture.user.click(next.getByRole("checkbox", { name: "Select all" }));
  await fixture.user.click(button("Request changes…"));
  const dialog = within(screen.getByRole("dialog", { name: "Request changes from 2 sessions" }));
  const send = dialog.getByRole("button", { name: "Request changes" });
  expect(send).toHaveProperty("disabled", true);
  await fixture.user.type(dialog.getByRole("textbox"), "Keep the old name");
  fixture.returnMergeWork.mockRejectedValueOnce(new Error("Look at the queue again."));
  await fixture.user.click(send);
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Keep the old name");
  await fixture.user.click(send);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fixture.returnMergeWork.mock.calls[1]).toEqual([
    cake,
    {
      sessions: [
        { sessionId: "first", commit: commits.first },
        { sessionId: "second", commit: commits.second },
      ],
      note: "Keep the old name",
    },
  ]);
});

it("counts down to the next batch, in seconds at the end, beside what is held", async () => {
  using fixture = setup();
  await fixture.user.click(queueRow());
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  await fixture.user.click(screen.getByRole("button", { name: "Automatically" }));
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  vi.useFakeTimers({ now: Date.now() });
  const sessions = waiting("first", "second");
  const startsAt = Date.now() + 12.5 * 60_000;
  const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1_000));
  fixture.show({ sessions, startsAt });
  expect(headline()).toBe("Next batch starts in 13 min");
  expect(rowText()).toBe("Merge queue2 in 13 min");

  const held = { ...waiting("third")[0]!, held: true as const, holdReason: "Waiting for main" };
  fixture.show({ sessions: [...sessions, held], startsAt });
  expect(headline()).toBe("Next batch starts in 13 min");
  expect(facts()).toContain("2 sessions waiting 1 held");
  expect(rowText()).toBe("Merge queue2 in 13 min · 1 held");
  expect(within(queueRow()).getByText(/1 held/).dataset.tooltip).toBe("On hold: Waiting for main");
  pass(30);
  expect(rowText()).toBe("Merge queue2 in 12 min · 1 held");
  pass(11 * 60);
  expect(rowText()).toBe("Merge queue2 in 60 s · 1 held");
  pass(1);
  expect(rowText()).toBe("Merge queue2 in 59 s · 1 held");
  expect(headline()).toBe("Next batch starts in 59 s");
  // A screen reader does not read every second.
  expect(view().getByRole("status").getAttribute("aria-live")).toBe("off");
  pass(59);
  expect(rowText()).toBe("Merge queue2 starting · 1 held");
  expect(headline()).toBe("Next batch is starting");
  expect(view().getByRole("status").getAttribute("aria-live")).toBeNull();
});

it("says what the queue waits for while no timer runs", async () => {
  using fixture = setup();
  await fixture.open();
  const held = { ...waiting("third")[0]!, held: true as const };
  fixture.show({ sessions: [held] });
  expect(headline()).toBe("1 session held");
  expect(facts()).toContain("Waits for release");
  expect(rowText()).toBe("Merge queue1 heldWaits for release");

  const reason = "Waiting for the full check of main";
  const label = `On hold: ${reason}`;
  fixture.show({ sessions: [{ ...held, holdReason: reason }] });
  expect(rowText()).toBe(`Merge queue1 held${label}`);
  expect(facts()).toContain(label);
  // The heading has the reason of all that is held, so the session does not repeat it.
  expect(part("Next batch").getByText("Held")).toBeTruthy();
  expect(queueRow().getAttribute("aria-description")).toBe(label);
  // Two sessions that wait for the same thing say it once, whoever holds them.
  fixture.show({
    sessions: [
      { ...held, holdReason: reason },
      { ...waiting("second")[0]!, held: true },
    ],
  });
  fixture.holdLanding({ sessionId: "second", reason });
  expect(rowText()).toBe(`Merge queue2 held${label}`);
  fixture.holdLanding({ sessionId: "second", reason: "Waiting for a decision" });
  expect(part("Next batch").getByText(label)).toBeTruthy();
  expect(part("Next batch").getByText("On hold: Waiting for a decision")).toBeTruthy();
  expect(rowText()).toBe(`Merge queue2 held${label}; Waiting for a decision`);
  fixture.holdLanding();

  fixture.show({ sessions: [...waiting("first"), held] });
  expect(headline()).toBe("1 session waits for you to start");
  expect(facts()).toContain("1 held");
  expect(rowText()).toBe("Merge queue1 waiting · 1 heldWaits for you to start");

  fixture.saveProject({}, "planner");
  expect(headline()).toBe("1 session waits for the merge manager");
  expect(rowText()).toBe("Merge queue1 waiting · 1 heldMerge manager decides");
  const problem = "it was resolved";
  fixture.show({
    sessions: waiting("first"),
    managers: [{ projectPath: cake, sessionId: "planner", problem }],
  });
  expect(rowText()).toBe("Merge queue1 waitingMerge manager is gone");
});

it("sets Auto-merge, the merge queue and when batches start each on its own", async () => {
  using fixture = setup();
  expect(list().getByRole("switch", { name: "Auto-merge: on" })).toBeTruthy();
  fixture.show({ sessions: waiting("first") });
  await fixture.open();
  expect(screen.queryByRole("group", { name: "Start batches" })).toBeNull();
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  const settings = () => within(screen.getByRole("dialog", { name: "Merge queue settings" }));
  const option = (name: string) => settings().getByRole("button", { name });
  const minutes = () => settings().queryByRole("textbox", { name: "Maximum wait in minutes" });
  expect(option("When I start it").getAttribute("aria-pressed")).toBe("true");
  expect(minutes()).toBeNull();
  await fixture.user.click(option("Automatically"));
  await waitFor(() => expect(fixture.setProjectSettings).toHaveBeenCalledOnce());
  expect(fixture.setProjectSettings.mock.calls[0]?.[1].mergeBatchStart).toBe("automatic");
  expect(fixture.setAutoMerge).not.toHaveBeenCalled();
  await fixture.user.click(settings().getByRole("switch", { name: "Auto-merge" }));
  expect(fixture.setAutoMerge.mock.calls).toEqual([[cake, false]]);
  expect(option("Automatically").getAttribute("aria-pressed")).toBe("true");
  // No batch takes agents' work by itself now.
  expect(headline()).toBe("1 session waits for you to start");
  await fixture.user.click(settings().getByRole("switch", { name: "Auto-merge" }));
  fixture.setProjectSettings.mockClear();
  fixture.show({ sessions: waiting("first"), startsAt: Date.now() + 90_000 });
  expect(headline()).toBe("Next batch starts in 2 min");
  expect(queueRow().getAttribute("aria-label")).toBe("Merge queue: Next batch starts in 2 min");

  await fixture.user.clear(minutes()!);
  await fixture.user.type(minutes()!, "2000{Enter}");
  expect(minutes()!.getAttribute("aria-invalid")).toBe("true");
  await fixture.user.clear(minutes()!);
  await fixture.user.type(minutes()!, "10{Enter}");
  await waitFor(() => expect(fixture.setProjectSettings).toHaveBeenCalledOnce());
  expect(fixture.setProjectSettings.mock.calls[0]).toMatchObject([
    cake,
    { mergeBatchMinutes: 10, mergeCheckCommand: "pnpm test" },
  ]);

  const trigger = () =>
    settings().getByRole("textbox", { name: "Start early at this many ready sessions" });
  expect(trigger()).toHaveProperty("value", "5");
  expect(settings().getAllByRole("textbox")).toHaveLength(2);
  await fixture.user.clear(trigger());
  await fixture.user.keyboard("{Enter}");
  await waitFor(() => expect(fixture.setProjectSettings).toHaveBeenCalledTimes(2));
  expect(fixture.setProjectSettings.mock.calls[1]?.[1].mergeBatchTriggerSessions).toBe(0);
  await fixture.user.type(trigger(), "101{Enter}");
  expect(trigger().getAttribute("aria-invalid")).toBe("true");
  expect(settings().getByRole("alert").textContent).toBe("Up to 100 sessions, or empty for off");
  expect(fixture.setProjectSettings).toHaveBeenCalledTimes(2);
  await fixture.user.clear(trigger());
  await fixture.user.type(trigger(), "5{Enter}");
  await waitFor(() => expect(fixture.setProjectSettings).toHaveBeenCalledTimes(3));
  expect(fixture.setProjectSettings.mock.calls[2]).toMatchObject([
    cake,
    { mergeBatchMinutes: 10, mergeBatchTriggerSessions: 5 },
  ]);
  expect(settings().queryByRole("alert")).toBeNull();

  fixture.show({
    sessions: waiting("first", "second"),
    startsAt: Date.now() + 450_000,
    triggerSessions: 5,
    workingSessions: 3,
    readySessions: 2,
  });
  expect(headline()).toBe("Waiting for 3 working sessions");
  expect(facts()).toContain("2 ready Starts in 8 minutes at the latest");
  expect(rowText()).toBe("Merge queue2 readyWaiting for 3 working sessions");
  fixture.show({
    sessions: [...batch("first"), ...waiting("second")],
    activity: "checking",
    workingSessions: 1,
    readySessions: 1,
    startsAt: Date.now() + 90_000,
  });
  expect(
    part("Next batch").getByText("Waiting for 1 working session for up to 2 min"),
  ).toBeTruthy();

  await fixture.user.clear(minutes()!);
  await fixture.user.type(minutes()!, "8");
  await fixture.user.click(view().getByRole("heading", { level: 1 }));
  await waitFor(() =>
    expect(fixture.setProjectSettings.mock.calls.at(-1)?.[1].mergeBatchMinutes).toBe(8),
  );
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  const queueSwitch = () => settings().getByRole("switch", { name: "Merge queue" });
  for (const enabled of [false, true]) {
    await fixture.user.click(queueSwitch());
    await waitFor(() => expect(queueSwitch().getAttribute("aria-checked")).toBe(String(enabled)));
    expect(fixture.setProjectSettings.mock.calls.at(-1)?.[1]).toMatchObject({
      mergeQueueEnabled: enabled,
      mergeCheckCommand: "pnpm test",
      mergeBatchStart: "automatic",
    });
  }
  expect(fixture.setAutoMerge).toHaveBeenCalledTimes(2);
  fixture.saveProject({}, "planner");
  expect(minutes()).toBeNull();
  expect(settings().getByText("planner decides what merges and when.")).toBeTruthy();
  expect(queueSwitch()).toHaveProperty("disabled", true);
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));

  // Auto-merge shows with and without a queue.
  act(() => fixture.root.navigationStore.selectCakeChat(docsChat));
  expect(list().getByRole("switch", { name: "Auto-merge: off" })).toBeTruthy();
  expect(list().queryByRole("button", { name: /^Merge queue/ })).toBeNull();
});

it("follows a running check, shows the log of a step on demand and stops it", async () => {
  using fixture = setup();
  fixture.show({ sessions: [...batch("first"), ...waiting("second")], activity: "checking" });
  const now = Date.now();
  fixture.showBatches(
    record({
      sessions: [{ sessionId: "first", projectPath: cake, title: "first", commit: commits.first }],
      checks: [
        {
          id: "check",
          projectPath: cake,
          command: "pnpm lint && pnpm test",
          of: "batch",
          sessionIds: ["first"],
          startedAt: now - 90_000,
          estimate: { duration: 300_000, runs: 3 },
          steps: [
            { command: "pnpm lint", startedAt: now - 90_000 },
            { command: "pnpm test", startedAt: now - 60_000 },
          ],
        },
      ],
    }),
  );
  await fixture.open();
  expect(headline()).toBe("Checking 1 session");
  const running = part("Current batch");
  const steps = within(running.getByRole("list", { name: "Check steps" })).getAllByRole("listitem");
  expect(steps.map((step) => step.textContent)).toEqual([
    expect.stringMatching(/^pnpm lint.*Passed.*30s$/),
    expect.stringMatching(/^pnpm test.*Running.*1m/),
  ]);
  expect(running.getByText("About 4 min left").dataset.tooltip).toBe(
    "Estimated from 3 earlier checks",
  );
  expect(running.getByRole("progressbar", { name: "Estimated progress" })).toBeTruthy();
  expect(part("Next batch").getByRole("button", { name: "Check and merge all next" })).toBeTruthy();

  // With the keyboard, as every other button.
  running.getByRole("button", { name: /^pnpm test Running/ }).focus();
  await fixture.user.keyboard("{Enter}");
  expect(fixture.print({ text: "3 tests passed" })).toEqual({ checkId: "check", step: 1 });
  expect(running.getByRole("region", { name: "Output of pnpm test" }).textContent).toBe(
    "3 tests passed",
  );
  expect(running.getByText(/^Running for 1m/)).toBeTruthy();
  await fixture.user.click(running.getByRole("button", { name: /^pnpm lint Passed/ }));
  expect(running.queryByRole("region", { name: "Log of pnpm test" })).toBeNull();
  expect(fixture.print({ text: "" })).toEqual({ checkId: "check", step: 0 });
  expect(running.getByText("Passed after 30s")).toBeTruthy();
  expect(running.getByText("This step printed nothing.")).toBeTruthy();
  await fixture.user.click(running.getByRole("button", { name: "Stop batch…" }));
  const confirmation = within(screen.getByRole("dialog", { name: "Stop this batch?" }));
  expect(confirmation.getByText(/A merge already in progress finishes first/)).toBeTruthy();
  expect(fixture.stopMergeBatch).not.toHaveBeenCalled();
  await fixture.user.click(confirmation.getByRole("button", { name: "Stop batch" }));
  expect(fixture.stopMergeBatch.mock.calls).toEqual([[cake]]);
  fixture.show({ sessions: batch("first"), activity: "checking", stopping: true });
  expect(running.getByRole("button", { name: "Stop batch…" })).toHaveProperty("disabled", true);
});

it("keeps the current check first after repairs, with session-specific requests and earlier logs", async () => {
  using fixture = setup();
  fixture.show({
    sessions: batch("first", "second"),
    activity: "checking",
    agentSessionId: "fixer",
  });
  const now = Date.now();
  const check: MergeCheckRun = {
    id: "current",
    of: "batch",
    projectPath: cake,
    sessionIds: ["first", "second"],
    command: "pnpm test",
    startedAt: now - 20_000,
    steps: [{ command: "pnpm test", startedAt: now - 20_000 }],
  };
  fixture.showBatches(
    record({
      agent: { sessionId: "fixer", worktreePath: "/fixer", startedAt: now - 30_000 },
      repair: {
        managerSessionId: "fixer",
        commit: commits.third,
        reason: "Removed unused imports",
      },
      checks: [
        ...["first attempt", "retry"].map((id): MergeCheckRun => ({
          ...check,
          id,
          command: "pnpm lint",
          steps: [{ command: "pnpm lint", startedAt: now - 60_000 }],
          startedAt: now - 60_000,
          endedAt: now - 40_000,
          result: "exit",
          logPath: id,
        })),
        check,
      ],
    }),
  );
  await fixture.open();
  const current = part("Current batch");
  expect(current.getAllByRole("list", { name: "Check steps" })).toHaveLength(1);
  expect(current.getByText("pnpm test")).toBeTruthy();
  expect(current.queryByText(/Removed unused imports/)).toBeNull();
  expect(current.queryByRole("button", { name: /^pnpm lint Failed/ })).toBeNull();
  expect(part("Next batch").getByText("Nothing is waiting.")).toBeTruthy();

  await fixture.user.click(current.getByRole("button", { name: "Actions for second" }));
  await fixture.user.click(screen.getByRole("menuitem", { name: "Request changes…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Request changes from 1 session" }));
  expect(dialog.getByText("second")).toBeTruthy();
  expect(dialog.getByText(/leaves the queue.*check the remaining sessions/)).toBeTruthy();
  expect(fixture.returnMergeWork).not.toHaveBeenCalled();
  await fixture.user.type(dialog.getByRole("textbox"), "Fix the typo");
  await fixture.user.click(dialog.getByRole("button", { name: "Request changes" }));
  expect(fixture.returnMergeWork.mock.calls).toEqual([
    [cake, { sessions: [{ sessionId: "second", commit: commits.second }], note: "Fix the typo" }],
  ]);
  expect(fixture.stopMergeBatch).not.toHaveBeenCalled();

  await fixture.user.click(current.getByRole("button", { name: "Earlier checks and repairs" }));
  expect(current.getByText(/Removed unused imports/)).toBeTruthy();
  expect(
    current.getAllByRole("list", { name: "Check steps" }).map((steps) => steps.textContent),
  ).toEqual([
    expect.stringContaining("pnpm test"),
    expect.stringContaining("pnpm lint"),
    expect.stringContaining("pnpm lint"),
  ]);
  await fixture.user.click(current.getAllByRole("button", { name: /^pnpm lint Failed/ })[0]!);
  expect(fixture.print({ text: "retry failed" })).toEqual({ checkId: "retry", step: 0 });
  expect(current.getByLabelText("Output of pnpm lint").textContent).toBe("retry failed");
  await fixture.user.click(current.getByRole("button", { name: /^pnpm test Running.*Live log/ }));
  expect(fixture.print({ text: "checking" })).toEqual({ checkId: "current", step: 0 });
  expect(current.getByLabelText("Output of pnpm test").textContent).toBe("checking");
});

it("shows steps that run beside each other, each with its own time, output and result", async () => {
  using fixture = setup();
  fixture.show({ sessions: batch("first"), activity: "checking" });
  const now = Date.now();
  const run = (value: Partial<MergeCheckRun> & { id: string }): MergeCheckRun => ({
    projectPath: cake,
    command: "pnpm install",
    of: "batch",
    sessionIds: ["first"],
    round: "round",
    startedAt: now - 100_000,
    ...value,
  });
  const beside = (command: string, value: Partial<MergeCheckRun> = {}) =>
    run({
      id: command,
      command,
      startedAt: now - 90_000,
      steps: [
        { command, startedAt: value.startedAt ?? now - 90_000, logPath: `/logs/${command}.log` },
      ],
      ...value,
    });
  const install = run({
    id: "install",
    steps: [{ command: "pnpm install", startedAt: now - 100_000 }],
    next: ["pnpm lint", "pnpm types", "pnpm test"],
  });
  const sessions = [
    { sessionId: "first", projectPath: cake, title: "first", commit: commits.first },
  ];
  const show = (...checks: MergeCheckRun[]) => fixture.showBatches(record({ sessions, checks }));
  show(install);
  await fixture.open();
  const running = part("Current batch");
  const steps = () =>
    within(running.getByRole("list", { name: "Check steps" }))
      .getAllByRole("listitem")
      .map((step) => within(step).getAllByRole("button")[0]?.textContent);
  expect(steps()).toEqual([
    expect.stringMatching(/^pnpm install.*Running.*1m/),
    expect.stringMatching(/^pnpm lint.*Waiting$/),
    expect.stringMatching(/^pnpm types.*Waiting$/),
    expect.stringMatching(/^pnpm test.*Waiting$/),
  ]);
  const button = (name: RegExp) => running.getByRole("button", { name });
  await fixture.user.click(button(/^pnpm test Waiting/));
  expect(running.getByText("Has not started yet.")).toBeTruthy();

  const installed = { ...install, endedAt: now - 90_000, result: "passed" as const };
  const lint = beside("pnpm lint", {
    endedAt: now - 82_000,
    result: "exit",
    exitCode: 2,
  });
  const types = beside("pnpm types", { estimate: { duration: 100_000, runs: 2 } });
  const test = beside("pnpm test", {
    startedAt: now - 60_000,
    estimate: { duration: 300_000, runs: 3 },
  });
  show(installed, lint, types, test);
  expect(running.getAllByRole("region", { name: /^Check of/ })).toHaveLength(1);
  expect(steps()).toEqual([
    expect.stringMatching(/^pnpm install.*Passed.*10s$/),
    expect.stringMatching(/^pnpm lint.*Failed.*8s Log$/),
    expect.stringMatching(/^pnpm types.*Running.*1m 30s Live log$/),
    expect.stringMatching(/^pnpm test.*Running.*1m 0?0s Live log$/),
  ]);
  // The slowest one decides when all are done.
  expect(running.getByText("About 4 min left").dataset.tooltip).toBe(
    "Estimated from 3 earlier checks",
  );
  // The log that was open before its step started now shows what the step prints.
  expect(fixture.print({ text: "3 tests " })).toEqual({ checkId: "pnpm test", step: 0 });
  fixture.print({ from: 8, text: "passed" });
  expect(running.getByLabelText("Output of pnpm test").textContent).toBe("3 tests passed");
  await fixture.user.click(button(/^pnpm lint Failed/));
  expect(running.queryByLabelText("Output of pnpm test")).toBeNull();
  expect(fixture.print({ text: "row.ts: unused name" })).toEqual({ checkId: "pnpm lint", step: 0 });
  expect(running.getByText("Failed with exit code 2 after 8s")).toBeTruthy();
  expect(running.getByLabelText("Output of pnpm lint").textContent).toBe("row.ts: unused name");

  // What failed beside each other is one problem with two failures.
  const failedTest = {
    ...test,
    endedAt: now,
    result: "exit" as const,
    failedTests: { names: ["row.test.ts > counts rows"] },
  };
  const problem = {
    summary: "Check failed",
    detail: "Two steps failed.\n\nNothing was merged.",
    cause: "batch" as const,
    checkId: "pnpm test",
    otherCheckIds: ["pnpm lint"],
  };
  const checks = [
    installed,
    lint,
    { ...types, endedAt: now, result: "passed" as const },
    failedTest,
  ];
  fixture.show({ sessions: waiting("first"), problem, stopped: "problem" });
  fixture.showBatches(record({ sessions, checks, problem, endedAt: now }));
  const problems = part("Problem");
  const [failedLint, failedTests] = [
    ...problems.getByRole("list", { name: "Failed steps" }).children,
  ].map((step) => within(step as HTMLElement));
  if (!failedLint || !failedTests) throw new Error("Not every failed step is shown");
  expect(failedLint.getByRole("button", { name: "pnpm lint Failed 8s Log" })).toBeTruthy();
  expect(failedTests.getByRole("button", { name: "pnpm test Failed 1m 0s Log" })).toBeTruthy();
  // Each failed test is in its own step.
  expect(failedTests.getByText("row.test.ts > counts rows")).toBeTruthy();
  // The log that the user reads stays open where the problem is.
  expect(problems.getByLabelText("Output of pnpm lint").textContent).toBe("row.ts: unused name");
  await fixture.user.click(problems.getByRole("button", { name: /^pnpm test Failed/ }));
  expect(problems.getByText("Failed after 1m 0s")).toBeTruthy();
});

it("shows what each step says about itself with its link, also once the check failed", async () => {
  using fixture = setup();
  fixture.show({ sessions: batch("first"), activity: "checking" });
  const now = Date.now();
  const report = (status: string) => ({
    status,
    link: { name: "Open preview", url: "https://example.com/builds/7" },
  });
  const check: MergeCheckRun = {
    id: "check",
    projectPath: cake,
    command: "pnpm lint && pnpm build",
    of: "batch",
    sessionIds: ["first"],
    startedAt: now - 90_000,
    steps: [
      { command: "pnpm lint", startedAt: now - 90_000 },
      { command: "pnpm build", startedAt: now - 60_000, report: report("12 of 40 pages built") },
    ],
  };
  const show = (value: Partial<MergeBatchRecord>) =>
    fixture.showBatches(
      record({
        sessions: [
          { sessionId: "first", projectPath: cake, title: "first", commit: commits.first },
        ],
        ...value,
      }),
    );
  show({ checks: [check] });
  await fixture.open();
  const running = part("Current batch");
  const [lint, build] = within(running.getByRole("list", { name: "Check steps" })).getAllByRole(
    "listitem",
  );
  expect(within(lint!).getAllByRole("button")).toHaveLength(1);
  expect(within(build!).getByText("12 of 40 pages built")).toBeTruthy();
  await fixture.user.click(within(build!).getByRole("button", { name: "Open preview" }));
  expect(fixture.openExternalUrl.mock.calls).toEqual([["https://example.com/builds/7"]]);

  // A command that Cake cannot take apart has one for all of it.
  const failed: MergeCheckRun = {
    id: "failed",
    projectPath: cake,
    command: "pnpm build || exit 1",
    of: "batch",
    sessionIds: ["first"],
    startedAt: now - 60_000,
    endedAt: now,
    result: "exit",
    report: report("2 pages are broken"),
  };
  const problem = { summary: "Check failed", detail: "It failed.", checkId: "failed" };
  fixture.show({ sessions: waiting("first"), problem, stopped: "problem" });
  show({ checks: [failed], problem, endedAt: now });
  const problems = part("Problem");
  expect(problems.getByText("2 pages are broken")).toBeTruthy();
  expect(problems.getByRole("button", { name: "Open preview" })).toBeTruthy();

  // Its second run said nothing.
  const again: MergeCheckRun = { ...failed, id: "again", retry: true };
  Reflect.deleteProperty(again, "report");
  fixture.show({
    sessions: waiting("first"),
    problem: { ...problem, checkId: "again" },
    stopped: "problem",
  });
  show({ checks: [failed, again], problem, endedAt: now });
  expect(part("Problem").getByRole("list", { name: "Failed steps" })).toBeTruthy();
  expect(part("Problem").queryByRole("button", { name: "Open preview" })).toBeNull();
});

it("opens each step of a past batch, and says why a step has no log", async () => {
  using fixture = setup();
  const edges = installHistoryEdges();
  const from = "a".repeat(40);
  const run = {
    projectPath: cake,
    of: "batch" as const,
    sessionIds: ["first"],
    startedAt: 1_000,
    endedAt: 61_000,
  };
  fixture.show({ sessions: waiting("first") });
  fixture.showBatches(
    record({
      endedAt: 70_000,
      sessions: [
        {
          sessionId: "gone",
          projectPath: cake,
          title: "Rename the row",
          commit: commits.first,
          outcome: "merged",
        },
      ],
      checks: [
        {
          ...run,
          id: "failed",
          command: "pnpm lint && pnpm test && pnpm build",
          result: "exit",
          steps: [
            { command: "pnpm lint", startedAt: 1_000, logPath: "/logs/1.log" },
            { command: "pnpm test", startedAt: 31_000, logPath: "/logs/2.log" },
            { command: "pnpm build", logPath: "/logs/3.log" },
          ],
        },
        {
          ...run,
          id: "passed",
          command: "pnpm test",
          result: "passed",
          steps: [{ command: "pnpm test", startedAt: 1_000, logPath: "/logs/4.log" }],
          decisions: [{ step: "pnpm lint", from, reason: "Only a text file changed" }],
        },
        { ...run, id: "old", command: "make check", result: "passed" },
      ],
    }),
  );
  await fixture.open();
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  const history = part("History");
  await fixture.user.click(history.getByRole("button", { name: /^Merged/ }));
  const [failed, passed, old] = history
    .getAllByRole("region", { name: "Check of All sessions together" })
    .map((region) => within(region));
  if (!failed || !passed || !old) throw new Error("Not every check is shown");

  await fixture.user.click(failed.getByRole("button", { name: /^pnpm build Not run/ }));
  expect(failed.getByText("Did not run, because the check ended before this step.")).toBeTruthy();
  expect(fixture.root.mergeQueueStore.openLog).toBeUndefined();
  await fixture.user.click(passed.getByRole("button", { name: /^pnpm lint Kept/ }));
  expect(
    passed.getByText(
      "Did not run again. The result for aaaaaaaaa still counts: Only a text file changed",
    ),
  ).toBeTruthy();
  await fixture.user.click(old.getByRole("button", { name: /^make check Passed/ }));
  expect(old.getByText("Cake kept no log of this step.")).toBeTruthy();

  // A long log starts at its end. The rest loads as the user scrolls up.
  await fixture.user.click(passed.getByRole("button", { name: /^pnpm test Passed 1m 0s/ }));
  expect(fixture.print({ from: 6, text: "third\n" })).toEqual({ checkId: "passed", step: 0 });
  const output = () => passed.getByLabelText("Output of pnpm test").textContent;
  fixture.readMergeCheckOutput.mockRejectedValueOnce(new Error("Cake is busy"));
  await edges.reach("earlier");
  expect(output()).toContain("Cake is busy");
  fixture.readMergeCheckOutput.mockResolvedValueOnce({ from: 0, to: 6, text: "first\n" });
  await fixture.user.click(passed.getByRole("button", { name: "Retry loading earlier output" }));
  await waitFor(() => expect(output()).toBe("first\nthird\n"));
  expect(fixture.readMergeCheckOutput.mock.lastCall?.[0]).toEqual({
    checkId: "passed",
    step: 0,
    before: 6,
  });
  await fixture.user.click(passed.getByRole("button", { name: /^pnpm test Passed 1m 0s/ }));
  expect(passed.queryByRole("region", { name: "Log of pnpm test" })).toBeNull();
});

it("shows merged sessions that Cake still closes apart from the queue and its next batch", async () => {
  using fixture = setup();
  fixture.show({ sessions: [], closing: ["first", "second"] });
  fixture.showBatches(
    record({
      endedAt: Date.now(),
      sessions: (["first", "second"] as const).map((sessionId) => ({
        sessionId,
        projectPath: cake,
        title: sessionId,
        commit: commits[sessionId],
        outcome: "merged",
      })),
    }),
  );
  await fixture.open();
  expect(headline()).toBe("Closing 2 merged sessions");
  expect(rowText()).toContain("Closing 2");
  expect(part("Merged").getAllByRole("listitem")).toHaveLength(2);
  expect(part("Next batch").getByText("Delegated sessions join when they finish.")).toBeTruthy();
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  expect(part("History").getByRole("button", { name: /Merged 2 sessions/ })).toBeTruthy();
  await fixture.user.click(view().getByRole("button", { name: "Queue" }));

  fixture.show({ sessions: batch("third"), activity: "checking", closing: ["second"] });
  expect(headline()).toBe("Checking 1 session");
  expect(part("Merged").getAllByRole("listitem")).toHaveLength(1);
  fixture.show();
  expect(headline()).toBe("Nothing is waiting");
  expect(view().queryByRole("region", { name: "Merged" })).toBeNull();
});

it("says that the queue stopped, what failed, who repairs it, and starts again", async () => {
  using fixture = setup();
  const problem = {
    summary: "Check fails on main",
    detail: "The check fails on main itself.\n\nIt fails since the last merge.",
    failure: "The tests failed after 1 minute.",
    fix: "The failure on main has to be repaired first.",
    merged: ["Rename the row"],
    output: "12 lines of output",
    cause: "target" as const,
    checkId: "check",
  };
  fixture.show({ sessions: waiting("first"), problem, stopped: "problem" });
  fixture.showBatches(
    record({
      endedAt: Date.now(),
      sessions: [
        {
          sessionId: "gone",
          projectPath: cake,
          title: "Rename the row",
          commit: commits.first,
          outcome: "returned",
          reason: "sidebar.test.ts fails with this change",
        },
      ],
      problem,
      checks: [
        {
          id: "check",
          projectPath: cake,
          command: "pnpm test",
          of: "target",
          sessionIds: [],
          startedAt: Date.now() - 60_000,
          endedAt: Date.now(),
          result: "exit",
          logPath: "/logs/check.log",
          failedTests: { names: ["sidebar.test.ts > counts rows"] },
        },
      ],
    }),
  );
  await fixture.open();
  expect(headline()).toBe("Check fails on main");
  expect(facts()).toContain("Stopped “Rename the row” had already merged 1 session waiting");
  expect(queueRow().getAttribute("aria-label")).toBe("Merge queue: Stopped");
  expect(rowText()).toBe("Merge queueStoppedCheck fails on main");
  // The timer of work that joined later also starts the stopped work again.
  fixture.show({
    sessions: waiting("first", "second"),
    problem,
    stopped: "problem",
    startsAt: Date.now() + 90_000,
  });
  expect(headline()).toBe("Check fails on main");
  expect(facts()).toContain("Starts again in 2 min 2 sessions waiting");
  expect(rowText()).toBe("Merge queueStoppedStarts again in 2 min");
  const problems = part("Problem");
  expect(problems.getByText("sidebar.test.ts > counts rows")).toBeTruthy();
  for (const text of [
    "The check fails on main itself.",
    "The failure on main has to be repaired first. The queue starts again by itself, together with work that joined later.",
  ])
    expect(problems.getByText(text)).toBeTruthy();
  expect(problems.queryByText("It fails since the last merge.")).toBeNull();
  await fixture.user.click(problems.getByRole("button", { name: "Details" }));
  expect(problems.getByText("It fails since the last merge.")).toBeTruthy();
  // The steps of the check show both.
  expect(problems.queryByText("The tests failed after 1 minute.")).toBeNull();
  expect(problems.queryByText(/12 lines of output/)).toBeNull();
  await fixture.user.click(problems.getByRole("button", { name: /^pnpm test Failed/ }));
  expect(problems.getByText("/logs/check.log")).toBeTruthy();
  await fixture.user.click(problems.getByRole("button", { name: /^pnpm test Failed/ }));
  fixture.show(
    { sessions: waiting("first"), problem, stopped: "problem" },
    {
      workers: [
        {
          sessionId: "fixer",
          projectPath: cake,
          role: "repair-target",
          task: "Repairing main: 1 failing test",
          since: 1,
        },
      ],
    },
  );
  expect(
    problems.getByText(
      "A session is repairing this. No batch starts by itself in this project, so start the queue again after that.",
    ),
  ).toBeTruthy();
  const repair = within(problems.getByRole("list", { name: "Active repair" }));
  expect(repair.getByRole("button", { name: "fixer" })).toBeTruthy();
  expect(view().queryByRole("region", { name: "Working for the queue" })).toBeNull();
  await fixture.user.click(view().getByRole("button", { name: "Start again" }));
  expect(fixture.startMergeBatch.mock.calls).toEqual([[cake, undefined]]);

  expect(view().queryByRole("region", { name: "History" })).toBeNull();
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  const history = part("History");
  await fixture.user.click(history.getByRole("button", { name: /Check fails on main/ }));
  expect(history.getByRole("button", { name: "Rename the row" })).toBeTruthy();
  expect(history.getByText("sidebar.test.ts fails with this change")).toBeTruthy();
  await fixture.user.click(history.getByRole("button", { name: /^pnpm test Failed/ }));
  expect(fixture.print({ text: "1 failed" })).toEqual({ checkId: "check", step: 0 });
  expect(history.getByLabelText("Output of pnpm test").textContent).toBe("1 failed");

  expect(view().queryByRole("region", { name: "Problem" })).toBeNull();
  await fixture.user.click(view().getByRole("button", { name: "Queue" }));
  // A stop that the user wanted is explained, but it is not a problem.
  fixture.show({
    sessions: waiting("first"),
    problem: { summary: "Stopped", detail: "The user stopped this batch.", merged: [] },
    stopped: "user",
  });
  expect(headline()).toBe("Stopped by you");
  expect(rowText()).toBe("Merge queue1 waitingStopped by you");
  expect(facts()).toContain("Nothing was merged 1 session waiting");
  expect(view().queryByRole("button", { name: "Start again" })).toBeNull();
  const reason = part("Problem");
  expect(reason.queryByText("The user stopped this batch.")).toBeNull();
  await fixture.user.click(reason.getByRole("button", { name: "Details" }));
  expect(reason.getByText("The user stopped this batch.")).toBeTruthy();
  expect(
    reason.getByText("No batch starts by itself in this project, so start the queue again."),
  ).toBeTruthy();
});

it("tells a failed check once: who acts, the failed tests, the work, and the rest on demand", async () => {
  using fixture = setup();
  await fixture.open();
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  await fixture.user.click(screen.getByRole("button", { name: "Automatically" }));
  await fixture.user.click(view().getByRole("button", { name: "Settings" }));
  const now = Date.now();
  const tests = Array.from({ length: 8 }, (_, index) => `row.test.ts > case ${index + 1}`);
  const problem = {
    summary: "Check failed",
    detail: "Cake does not know which session causes this.",
    failure: `The tests failed.\n${tests[0]}\nError: expected 2 to be 3`,
    fix: "What fails has to be repaired.",
    merged: [],
    cause: "batch" as const,
    checkId: "check",
  };
  fixture.show({ sessions: waiting("first", "second", "third"), problem, stopped: "problem" });
  fixture.showBatches(
    record({
      endedAt: now,
      problem,
      sessions: [
        { ...member("first"), outcome: "left" },
        { ...member("second"), outcome: "left" },
      ],
      checks: [
        {
          id: "check",
          projectPath: cake,
          command: "pnpm test",
          of: "batch",
          commit: "a".repeat(40),
          sessionIds: ["first", "second"],
          startedAt: now - 60_000,
          endedAt: now,
          result: "exit",
          exitCode: 1,
          logPath: "/logs/check.log",
          failedTests: { names: tests },
          error: "Error: expected 2 to be 3",
        },
      ],
    }),
  );
  expect(headline()).toBe("Check failed");
  expect(facts()).toContain("Stopped Nothing was merged 3 sessions waiting");
  const failed = part("Problem");
  expect(
    failed.getByText(
      "You can leave this to Project Chat. It is told about this and can have it solved, then start the queue again.",
    ),
  ).toBeTruthy();
  expect(failed.getByText(problem.detail)).toBeTruthy();
  expect(view().getAllByText(/case 1$/)).toHaveLength(1);
  expect(failed.queryByText("row.test.ts > case 8")).toBeNull();
  await fixture.user.click(failed.getByRole("button", { name: "Show 3 more" }));
  expect(failed.getByText("row.test.ts > case 8")).toBeTruthy();
  // There is nothing more to read than the log.
  expect(failed.queryByRole("button", { name: "Details" })).toBeNull();
  expect(failed.queryByText(/expected 2 to be 3/)).toBeNull();
  await fixture.user.click(failed.getByRole("button", { name: /^pnpm test Failed/ }));
  const log = within(failed.getByRole("region", { name: "Log of pnpm test" }));
  expect(log.getByText("Error: expected 2 to be 3")).toBeTruthy();
  expect(log.getByText(/^Failed with exit code 1 after 1m/).textContent).toContain("on aaaaaaaaa");

  const work = part("Next batch")
    .getAllByRole("listitem")
    .map((item) => item.textContent?.includes("In the stopped batch"));
  expect(work).toEqual([true, true, false]);
});

it("explains what else is in the way under its own heading", async () => {
  using fixture = setup();
  const blocked = {
    summary: "Waiting for notes.txt",
    detail: "The work passed its check, but it changes a file that is not committed: notes.txt.",
    fix: "Commit this file or move it away.",
    merged: ["Rename the row"],
    resumes: true as const,
  };
  fixture.show({ sessions: batch("first"), activity: "merging", problem: blocked });
  await fixture.open();
  expect(headline()).toBe("Merging 1 session");
  const waits = part("Waiting for notes.txt");
  expect(waits.getByText("“Rename the row” had already merged")).toBeTruthy();
  expect(waits.getByText(blocked.detail)).toBeTruthy();
  expect(
    waits.getByText("Commit this file or move it away. Then the queue goes on by itself."),
  ).toBeTruthy();
  expect(view().queryByRole("button", { name: "Start again" })).toBeNull();

  const notMerged = {
    summary: "Not merged",
    detail: "Merging would write over beta.txt.\n\nCommit it. Then choose Merge now again.",
  };
  fixture.show(
    {
      sessions: [...batch("first"), ...waiting("second")],
      activity: "checking",
      notMerged,
      managers: [{ projectPath: cake, sessionId: "planner", problem: "it was resolved" }],
    },
    { abandoned: [{ sessionId: "third", problem: "Git could not replay it." }] },
  );
  // What the user has to do is not hidden.
  expect(part("Not merged").getByText(/Then choose Merge now again/)).toBeTruthy();
  expect(
    part("Merge manager is gone").getByText(/^Choose another one in Project settings\./),
  ).toBeTruthy();
  const left = part("Left the queue");
  expect(left.getByRole("button", { name: "third" })).toBeTruthy();
  expect(left.getByText("Git could not replay it.")).toBeTruthy();
});

it("says that a batch is paused, why, and which session repairs the target", async () => {
  using fixture = setup({ mergeBatchMinutes: 5 });
  const paused = {
    summary: "Check fails on main",
    detail: "The check fails on main too, without the work of this batch.\n\nsidebar > counts rows",
    fix: "Project Chat is told about this and gets it repaired on main.",
    merged: [],
    resumes: true as const,
    cause: "target" as const,
  };
  fixture.show({ sessions: waiting("first"), paused });
  await fixture.open();
  expect(headline()).toBe("Check fails on main");
  expect(facts()).toContain("Paused Nothing was merged 1 session waiting");
  expect(rowText()).toBe("Merge queuePausedCheck fails on main");
  const problems = part("Problem");
  await fixture.user.click(problems.getByRole("button", { name: "Details" }));
  expect(problems.getByText("sidebar > counts rows")).toBeTruthy();
  expect(
    problems.getByText(
      "Project Chat is told about this and gets it repaired on main. Then the queue goes on by itself.",
    ),
  ).toBeTruthy();
  const work = {
    workers: [
      {
        sessionId: "fixer",
        projectPath: cake,
        role: "repair-target" as const,
        task: "Repairing main: 1 failing test",
        since: 1,
      },
    ],
  };
  fixture.fastTrack("fixer");
  fixture.show({ sessions: waiting("first"), paused }, work);
  expect(
    problems.getByText("A session is repairing this. Then the queue goes on by itself."),
  ).toBeTruthy();
  const repairing = within(problems.getByRole("list", { name: "Active repair" }));
  expect(repairing.getByRole("button", { name: "fixer" })).toBeTruthy();
  expect(repairing.getByRole("img", { name: "Fast track: skips the merge queue" })).toBeTruthy();
  // The user can still try again without waiting.
  await fixture.user.click(view().getByRole("button", { name: "Start again" }));
  expect(fixture.startMergeBatch.mock.calls).toEqual([[cake, undefined]]);

  // Work that merges now runs beside the pause, which stays explained.
  fixture.show({
    sessions: [...batch("second"), ...waiting("first")],
    activity: "merging",
    paused,
  });
  expect(headline()).toBe("Merging 1 session");
  expect(part("Check fails on main").getByText(/the queue goes on by itself/)).toBeTruthy();
});

it("marks in the history what merged on the fast track, between the batches", async () => {
  using fixture = setup();
  const now = Date.now();
  const outside = (sessionId: string, how: UncheckedMerge["how"], mergedAt: number) => ({
    operationId: sessionId,
    sessionId,
    title: `${sessionId} work`,
    repository: "/cake/.git",
    projectPath: cake,
    targetBranch: "main",
    commit: "abcdef0123456789",
    mergedAt,
    how,
  });
  fixture.show({ sessions: [] });
  fixture.showHistory(
    [
      record({ id: "newest", endedAt: now }),
      record({ id: "oldest", startedAt: now - 9_000_000, endedAt: now - 8_000_000 }),
    ],
    [outside("urgent", "fast-track", now - 60_000), outside("byhand", "manual", now - 90_000)],
  );
  await fixture.open();
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  const items = part("History").getAllByRole("listitem");
  expect(items).toHaveLength(3);
  const fast = within(items[1]!);
  expect(fast.getByRole("button", { name: "urgent work" })).toBeTruthy();
  expect(fast.getByRole("img", { name: "Fast track: skips the merge queue" })).toBeTruthy();
  expect(items[1]!.textContent).toContain("Merged on the fast track");
  expect(items[1]!.textContent).toContain("abcdef012");
});

it("shows the raw output of a stop once the history has forgotten its check", async () => {
  using fixture = setup();
  fixture.show({
    sessions: waiting("first"),
    problem: {
      summary: "Check crashed",
      detail: "A program in the check crashed.",
      failure: "Before that, a test failed: counts rows",
      checkId: "forgotten",
      output: "12 lines of output",
    },
    stopped: "problem",
  });
  await fixture.open();
  const problem = part("Problem");
  // Nothing else says what failed.
  expect(problem.getByText("Before that, a test failed: counts rows")).toBeTruthy();
  expect(problem.queryByText("12 lines of output")).toBeNull();
  await fixture.user.click(problem.getByRole("button", { name: "Details" }));
  expect(problem.getByText("12 lines of output")).toBeTruthy();
});

it("shows the agent of a batch whose check failed, opens it, stops it and keeps what it decided", async () => {
  using fixture = setup();
  const now = Date.now();
  const failed = {
    id: "failed",
    projectPath: cake,
    command: "pnpm lint && pnpm test",
    of: "batch" as const,
    sessionIds: ["first"],
    commit: "a".repeat(40),
    startedAt: now - 90_000,
    endedAt: now - 60_000,
    result: "exit" as const,
    logPath: "/logs/failed.log",
    failedTests: { names: ["row.test.ts > names the row"] },
  };
  const batchRecord = record({
    sessions: [{ sessionId: "first", projectPath: cake, title: "first", commit: commits.first }],
    checks: [failed],
    earlierAgents: [
      {
        sessionId: "linter",
        worktreePath: "/worktrees/linter",
        startedAt: now - 120_000,
        failure: "pnpm lint fails",
        repair: { reason: "Remove an unused import", commit: "c".repeat(40) },
      },
    ],
    agent: {
      sessionId: "fixer",
      worktreePath: "/worktrees/fixer",
      startedAt: now,
      failure: "1 failing test",
    },
  });
  fixture.show(
    { sessions: batch("first"), activity: "repairing", agentSessionId: "fixer" },
    {
      workers: [
        {
          sessionId: "fixer",
          projectPath: cake,
          role: "repair-batch",
          task: "Repairing the merge check: 1 failing test",
          since: now,
        },
      ],
    },
  );
  fixture.showBatches(batchRecord);
  await fixture.open();
  expect(headline()).toBe("An agent is repairing the batch of 1 session");
  const running = part("Current batch");
  expect(running.getByText(/^You can leave this to the agent\./)).toBeTruthy();
  expect(running.getByText("row.test.ts > names the row")).toBeTruthy();
  await fixture.user.click(running.getByRole("button", { name: "Stop batch…" }));
  const confirmation = within(screen.getByRole("dialog", { name: "Stop this batch?" }));
  expect(confirmation.getByText(/A merge already in progress finishes first/)).toBeTruthy();
  expect(fixture.stopMergeBatch).not.toHaveBeenCalled();
  await fixture.user.click(confirmation.getByRole("button", { name: "Stop batch" }));
  expect(fixture.stopMergeBatch.mock.calls).toEqual([[cake]]);
  expect(running.queryByRole("button", { name: "linter" })).toBeNull();
  await fixture.user.click(running.getByRole("button", { name: /^pnpm lint && pnpm test Failed/ }));
  expect(fixture.print({ text: "repair needed" })).toEqual({ checkId: "failed", step: 0 });
  expect(running.getByLabelText("Output of pnpm lint && pnpm test").textContent).toBe(
    "repair needed",
  );
  await fixture.user.click(running.getByRole("button", { name: "Earlier checks and repairs" }));
  const agent = within(running.getByRole("list", { name: "Agents of this batch" }));
  expect(agent.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("Took over: pnpm lint fails Repaired in ccccccccc: Remove an unused"),
  ]);
  await fixture.user.click(agent.getByRole("button", { name: "linter" }));
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("linter"),
  );
  await fixture.user.click(queueRow());
  await fixture.user.click(
    within(part("Current batch").getByRole("list", { name: "Active repair" })).getByRole("button", {
      name: "Open repair session: fixer",
    }),
  );
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("fixer"),
  );

  fixture.show();
  fixture.showBatches({
    ...batchRecord,
    endedAt: now,
    sessions: [
      { ...batchRecord.sessions[0]!, outcome: "left", reason: "Rejected: It has to be split." },
    ],
    unreliable: ["sidebar.test.ts > counts rows"],
    repair: { managerSessionId: "fixer", reason: "Name the row", commit: "b".repeat(40) },
    checks: [
      failed,
      {
        ...failed,
        id: "passed",
        commit: "b".repeat(40),
        result: "passed",
        decisions: [{ step: "pnpm lint", from: failed.commit, reason: "Only a text changed" }],
      },
    ],
  });
  await fixture.user.click(queueRow());
  expect(view().queryByRole("region", { name: "History" })).toBeNull();
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  const history = part("History");
  await fixture.user.click(history.getAllByRole("button")[0]!);
  const agents = within(history.getByRole("list", { name: "Agents of this batch" }));
  expect(agents.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("Took over: pnpm lint fails Repaired in ccccccccc: Remove an unused"),
    expect.stringContaining("Took over: 1 failing test Repaired in bbbbbbbbb: Name the row"),
  ]);
  expect(history.getByText("Rejected: It has to be split.")).toBeTruthy();
  expect(history.getByText("sidebar.test.ts > counts rows")).toBeTruthy();
  expect(history.getByRole("list", { name: "Not repeated completely" }).textContent).toBe(
    "Kept pnpm lint, counted from aaaaaaaaa: Only a text changed",
  );
});

it("says what the agent of a batch waits for and since when, that it works again, and that it is idle", async () => {
  using fixture = setup();
  const now = Date.now();
  const show = (worker: Partial<MergeQueueWork["workers"][number]>, running = false) => {
    act(() =>
      applySessionCatalogGroupUpdate(
        fixture.models.sessionCatalog,
        { projectPath: cake, resolved: false },
        {
          _tag: "Event",
          revision: 1,
          event: {
            _tag: "Upserted",
            session: sessionSummary({
              sessionId: "fixer",
              projectPath: cake,
              purpose: "delegated",
              running,
            }),
          },
        },
      ),
    );
    fixture.show(
      { sessions: batch("first", "second"), activity: "repairing", agentSessionId: "fixer" },
      {
        workers: [
          {
            sessionId: "fixer",
            projectPath: cake,
            role: "repair-batch",
            task: "Repairing the merge check: 1 failing test",
            since: now - 20 * 60_000,
            ...worker,
          },
        ],
      },
    );
  };
  const run = {
    id: "run",
    command: "pnpm test:unit row.test.ts",
    targetBranch: "main",
    sessionIds: [],
    repeats: "failed-tests" as const,
    startedAt: now - 5 * 60_000,
  };
  show({ run });
  await fixture.open();
  const repair = () => within(part("Current batch").getByRole("list", { name: "Active repair" }));
  const status = () => repair().getByRole("status").textContent;
  expect(status()).toBe("Running the failed tests on main alone");
  expect(repair().getByText(/^5m \d+s elapsed$/)).toBeTruthy();
  expect(repair().getByText(run.command)).toBeTruthy();
  expect(repair().getByText(/Cake wakes it with the result/)).toBeTruthy();
  expect(view().queryByText("Not running")).toBeNull();
  const { repeats: _repeats, ...other } = run;
  show({ run: { ...other, sessionIds: ["first"] } });
  expect(status()).toBe("Running a command on main with 1 session");

  // The run ended, and its result woke the agent.
  show({}, true);
  expect(status()).toBe("The agent is working");
  expect(repair().getByText(/^20m \d+s elapsed$/)).toBeTruthy();
  expect(repair().queryByText(run.command)).toBeNull();
  expect(headline()).toBe("An agent is repairing the batch of 2 sessions");

  show({ idleSince: now - 3 * 60_000 });
  expect(status()).toBe("Nothing is running");
  expect(repair().getByText(/^3m \d+s elapsed$/)).toBeTruthy();
  expect(repair().getByText(/nothing is due to wake it/)).toBeTruthy();
  expect(headline()).toBe("The repair agent is idle");
  expect(rowText()).toContain("The repair agent is idle");
  expect(view().queryByText(/^You can leave this/)).toBeNull();
  await fixture.user.click(repair().getByRole("button", { name: "Open repair session: fixer" }));
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("fixer"),
  );
});

it("lists a session that works for the queue only under the queue's row", async () => {
  using fixture = setup();
  const delegated = () => within(list().getByRole("region", { name: "Delegated" }));
  const queue = () => within(list().getByRole("region", { name: "Merge queue" }));
  const count = () =>
    list().getByRole("region", { name: "Delegated" }).querySelector('[data-slot="group-count"]')
      ?.textContent;
  expect(count()).toBe("4");
  fixture.show(undefined, {
    unfinished: ["second"],
    workers: [
      {
        sessionId: "fixer",
        projectPath: cake,
        role: "rework",
        task: "Fixing 2 failing tests",
        since: 1,
      },
    ],
  });
  expect(queue().getByText("fixer")).toBeTruthy();
  expect(queue().getByText("Fixing 2 failing tests")).toBeTruthy();
  expect(delegated().queryByText("fixer")).toBeNull();
  expect(delegated().getByText("second")).toBeTruthy();
  expect(count()).toBe("3");
  await fixture.open();
  expect(headline()).toBe("Nothing is waiting");
  expect(part("Still working").getByRole("button", { name: "second" })).toBeTruthy();

  // Without the queue's row, it stays with the other delegated sessions.
  fixture.show();
  expect(delegated().getByText("fixer")).toBeTruthy();
});

it("keeps a session that only fixes a conflict under Delegated, with its task", async () => {
  using fixture = setup();
  const group = (name: string) => within(list().getByRole("region", { name }));
  const worker = { projectPath: cake, since: 1 };
  const conflict = "Fixing a conflict in auto-merge.md";
  fixture.show(undefined, {
    workers: [
      { ...worker, sessionId: "first", role: "rebase", task: conflict },
      { ...worker, sessionId: "second", role: "rework", task: "Fixing 2 failing tests" },
      { ...worker, sessionId: "fixer", role: "repair-batch", task: "Repairing the merge check" },
    ],
  });
  expect(group("Delegated").getByText("first")).toBeTruthy();
  expect(group("Delegated").getByText(conflict)).toBeTruthy();
  expect(group("Merge queue").queryByText("first")).toBeNull();
  for (const sessionId of ["second", "fixer"]) {
    expect(group("Merge queue").getByText(sessionId)).toBeTruthy();
    expect(group("Delegated").queryByText(sessionId)).toBeNull();
  }
  // "first" and "third".
  expect(
    list().getByRole("region", { name: "Delegated" }).querySelector('[data-slot="group-count"]')
      ?.textContent,
  ).toBe("2");

  // The queue's own view still has all the work that came back.
  await fixture.open();
  const working = part("Working for the queue");
  expect(working.getByRole("button", { name: "first" })).toBeTruthy();
  expect(working.getByText(conflict)).toBeTruthy();
});

const combined = {
  commit: "c".repeat(40),
  steps: ["pnpm lint", "pnpm test", "pnpm build"].map((command) => ({
    projectPath: cake,
    command,
  })),
};
const failedCheck = {
  id: "check",
  projectPath: cake,
  command: "pnpm lint && pnpm test && pnpm build",
  of: "batch" as const,
  commit: combined.commit,
  sessionIds: ["first", "second"],
  startedAt: 1,
  endedAt: 4,
  result: "exit" as const,
  steps: [
    { command: "pnpm lint", startedAt: 1 },
    { command: "pnpm test", startedAt: 2 },
    { command: "pnpm build" },
  ],
  failedTests: { names: ["sidebar.test.tsx > counts sessions"] },
};
const member = (sessionId: keyof typeof commits) => ({
  sessionId,
  projectPath: cake,
  title: sessionId,
  commit: commits[sessionId],
});

it("merges the running batch now after one confirmation of what is skipped", async () => {
  using fixture = setup();
  fixture.show({ sessions: batch("first", "second"), activity: "repairing" });
  const running = record({
    combined,
    sessions: [member("first"), member("second")],
    checks: [failedCheck],
  });
  fixture.showBatches(running);
  await fixture.open();
  const ask = () =>
    fixture.user.click(part("Current batch").getByRole("button", { name: "Merge now…" }));
  const confirmation = () => within(screen.getByRole("dialog", { name: "Merge 2 sessions now" }));
  await ask();
  const skipped = within(confirmation().getByRole("list", { name: "Skipped steps" }));
  expect(skipped.getByText("sidebar.test.tsx > counts sessions")).toBeTruthy();
  expect(skipped.getByText("Failed:").parentElement?.textContent).toBe("Failed: pnpm test");
  expect(skipped.getByText("Not finished:").parentElement?.textContent).toBe(
    "Not finished: pnpm build",
  );
  expect(confirmation().getByText(/not handed over is not included/)).toBeTruthy();
  await fixture.user.click(confirmation().getByRole("button", { name: "Cancel" }));
  expect(fixture.mergeNow).not.toHaveBeenCalled();

  // Main moved meanwhile: the user decides about that too, before anything merges.
  await ask();
  const target = "e".repeat(40);
  fixture.mergeNow.mockResolvedValueOnce({
    outcome: "target-moved",
    targetBranch: "main",
    from: "d".repeat(40),
    target,
  });
  await fixture.user.click(confirmation().getByRole("button", { name: "Merge now" }));
  expect(confirmation().getByText(/main has moved from/).textContent).toContain(
    "Nothing was merged",
  );
  await fixture.user.click(confirmation().getByRole("button", { name: "Merge with new main" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fixture.mergeNow.mock.calls).toEqual([
    [cake, { batchId: "batch" }],
    [cake, { batchId: "batch", target }],
  ]);

  // The batch ends while the user reads.
  await ask();
  fixture.show();
  expect(
    within(screen.getByRole("dialog", { name: "Nothing left to merge" })).queryByRole("button", {
      name: "Merge now",
    }),
  ).toBeNull();
});

it("says which work joined the batch after a repair, and merges it now with the rest", async () => {
  using fixture = setup();
  fixture.show({ sessions: batch("first", "second"), activity: "checking" });
  const joined = record({
    combined,
    sessions: [member("first"), { ...member("second"), joinedAt: Date.now() - 60_000 }],
    checks: [failedCheck],
  });
  fixture.showBatches(joined);
  await fixture.open();
  const current = part("Current batch");
  const label = "Joined after a repair";
  expect(current.getAllByText(label)).toHaveLength(1);
  expect(current.getByText(label).closest("li")?.textContent).toContain("second");
  await fixture.user.click(current.getByRole("button", { name: "Merge now…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Merge 2 sessions now" }));
  await fixture.user.click(dialog.getByRole("button", { name: "Merge now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fixture.mergeNow.mock.calls).toEqual([
    [cake, { batchId: "batch", joinedSessionIds: ["second"] }],
  ]);

  fixture.show();
  fixture.showBatches({
    ...joined,
    endedAt: Date.now(),
    sessions: joined.sessions.map((session) => ({ ...session, outcome: "merged" as const })),
  });
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  await fixture.user.click(part("History").getAllByRole("button")[0]!);
  const rows = within(part("History").getByRole("list", { name: "Sessions in this batch" }));
  expect(rows.getAllByText(label)).toHaveLength(1);
  expect(rows.getByText(label).closest("li")?.textContent).toContain("second");
});

it("merges only one session of the running batch now, and shows which earlier repairs the batch has", async () => {
  using fixture = setup();
  fixture.show({
    sessions: [
      { sessionId: "first", inBatch: true },
      { sessionId: "second", inBatch: true },
    ],
    activity: "checking",
  });
  const carried = {
    sessionId: "fixer",
    from: combined.commit,
    commit: "f".repeat(40),
    sessionIds: ["first"],
  };
  fixture.showBatches(
    record({
      combined,
      sessions: [member("first"), member("second")],
      openRepair: {
        managerSessionId: "fixer",
        reason: "Count resolved sessions once",
        commit: carried.commit,
        from: combined.commit,
        sessionIds: ["first", "second"],
      },
      carriedRepairs: [
        {
          ...carried,
          batchId: "one",
          reason: "Count resolved sessions once",
          applied: { onto: combined.commit, commit: "e".repeat(40) },
        },
        { ...carried, batchId: "two", reason: "Wait for the clock", problem: "It does not fit." },
      ],
    }),
  );
  await fixture.open();
  const current = part("Current batch");
  await fixture.user.click(current.getByRole("button", { name: "Earlier checks and repairs" }));
  const repairs = within(current.getByRole("list", { name: "Repairs of earlier batches" }));
  expect(repairs.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "From an earlier batch. Repaired in eeeeeeeee: Count resolved sessions once",
    "Repair of an earlier batch left out: Wait for the clock It does not fit.",
  ]);

  await fixture.user.click(current.getByRole("button", { name: "Actions for second" }));
  await fixture.user.click(screen.getByRole("menuitem", { name: "Merge only this now…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Merge 1 session now" }));
  expect(dialog.getByText(/is not included.*“first”.*stays with the rest/)).toBeTruthy();
  expect(dialog.getByText(/goes on with the rest and has to check again/)).toBeTruthy();
  await fixture.user.click(dialog.getByRole("button", { name: "Merge now" }));
  expect(fixture.mergeNow.mock.calls).toEqual([
    [cake, { sessions: [{ sessionId: "second", commit: commits.second }] }],
  ]);
});

it("shows the holds and the repair of a stopped queue before it merges that now", async () => {
  using fixture = setup();
  fixture.show({
    sessions: [
      waiting("first")[0]!,
      { ...waiting("second")[0]!, held: true, holdReason: "Wait for the release" },
    ],
    stopped: "user",
  });
  const stopped = record({
    endedAt: Date.now(),
    combined,
    sessions: [member("first"), member("second")],
    checks: [failedCheck],
    openRepair: {
      managerSessionId: "fixer",
      reason: "Count resolved sessions once",
      commit: "f".repeat(40),
      from: combined.commit,
      sessionIds: ["first", "second"],
    },
  });
  fixture.showBatches(stopped);
  await fixture.open();
  const next = part("Next batch");
  await fixture.user.click(next.getByRole("checkbox", { name: "Select first" }));
  await fixture.user.click(next.getByRole("button", { name: "Merge now…" }));
  const one = within(screen.getByRole("dialog", { name: "Merge 1 session now" }));
  expect(one.getByText(/is not included.*“second”.*Count resolved sessions once/)).toBeTruthy();
  expect(one.queryByRole("region", { name: "Work on hold" })).toBeNull();
  await fixture.user.click(one.getByRole("button", { name: "Cancel" }));
  await fixture.user.click(next.getByRole("checkbox", { name: "Select first" }));

  // Without a selection, everything that waits.
  await fixture.user.click(next.getByRole("button", { name: "Merge now…" }));
  const all = within(screen.getByRole("dialog", { name: "Merge 2 sessions now" }));
  expect(all.getByRole("region", { name: "Work on hold" }).textContent).toContain(
    "second: Wait for the release",
  );
  expect(all.getByText(/^Includes the repair.*Count resolved sessions once/)).toBeTruthy();
  expect(all.getByText("sidebar.test.tsx > counts sessions")).toBeTruthy();
  fixture.mergeNow.mockRejectedValueOnce(new Error("“first”: it is still working."));
  await fixture.user.click(all.getByRole("button", { name: "Merge now" }));
  await fixture.user.click(all.getByRole("button", { name: "Merge now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fixture.mergeNow.mock.calls[1]).toEqual([
    cake,
    {
      sessions: [
        { sessionId: "first", commit: commits.first },
        { sessionId: "second", commit: commits.second },
      ],
      heldSessionIds: ["second"],
    },
  ]);

  fixture.show();
  fixture.showBatches({
    ...stopped,
    id: "forced",
    sessions: stopped.sessions.map((session) => ({ ...session, outcome: "merged" as const })),
    mergedNow: {
      by: "user",
      skipped: [{ projectPath: cake, command: "pnpm build", status: "unfinished" }],
      holds: [{ sessionId: "second", reason: "Held in the merge queue: Wait for the release" }],
    },
  });
  await fixture.user.click(view().getByRole("button", { name: "History" }));
  const history = part("History");
  await fixture.user.click(
    history.getByRole("button", { name: /Merged 2 sessions without a complete check/i }),
  );
  const forced = within(history.getByRole("region", { name: "Merged now" }));
  expect(forced.getByText("You chose to merge without the complete check")).toBeTruthy();
  expect(forced.getByText(/Hold overridden for second:.*Wait for the release/)).toBeTruthy();
  expect(forced.getByText("pnpm build")).toBeTruthy();
});

const nextButtons = () =>
  part("Next batch")
    .getAllByRole("button", { name: /^(Add|Check and merge) / })
    .map((button) => button.textContent);
/** A check of `first` that began 125 seconds ago. */
const checkOfFirst = (value: Partial<MergeCheckRun> = {}) =>
  record({
    sessions: [{ sessionId: "first", projectPath: cake, title: "first", commit: commits.first }],
    combined: { commit: "c".repeat(40), steps: [] },
    checks: [
      {
        id: "check",
        projectPath: cake,
        command: "pnpm test",
        of: "batch",
        commit: "c".repeat(40),
        sessionIds: ["first"],
        startedAt: Date.now() - 125_000,
        ...value,
      },
    ],
  });

it("offers to add work to the running batch in place of the next one, or beside it if the user starts batches", async () => {
  using fixture = setup();
  fixture.show({ sessions: waiting("second", "third") });
  await fixture.open();
  expect(nextButtons()).toEqual(["Check and merge all"]);
  const select = () =>
    fixture.user.click(part("Next batch").getByRole("checkbox", { name: "Select second" }));

  fixture.showBatches(checkOfFirst());
  fixture.show({
    sessions: [...batch("first"), ...waiting("second", "third")],
    activity: "checking",
  });
  expect(nextButtons()).toEqual(["Check and merge all next", "Add all to current batch"]);
  await select();
  expect(nextButtons()).toEqual(["Check and merge 1 selected next", "Add 1 to current batch"]);
  await select();

  fixture.saveProject({ mergeBatchStart: "automatic" });
  expect(nextButtons()).toEqual(["Add all to current batch"]);
  await select();
  expect(nextButtons()).toEqual(["Add 1 to current batch", "Check and merge 1 selected next"]);
  await select();

  // A merge manager decides about the next batch, so what waits does not start by itself.
  fixture.saveProject({ mergeBatchStart: "automatic" }, "planner");
  expect(nextButtons()).toEqual(["Check and merge all next", "Add all to current batch"]);
});

it("says how much checking time is lost before it adds what waits, without held work", async () => {
  using fixture = setup();
  fixture.saveProject({ mergeBatchStart: "automatic" });
  fixture.showBatches(checkOfFirst());
  const sessions = [
    ...batch("first"),
    ...waiting("second"),
    { ...waiting("third")[0]!, held: true as const },
  ];
  fixture.show({ sessions, activity: "checking" });
  await fixture.open();
  const next = part("Next batch");
  const addAll = () => next.getByRole("button", { name: "Add all to current batch" });
  const dialog = () => within(screen.getByRole("dialog"));
  await fixture.user.click(addAll());
  expect(screen.getByRole("dialog", { name: "Add 1 session to the current batch" })).toBeTruthy();
  expect(dialog().getByText(/^2m \ds$/)).toBeTruthy();
  expect(
    dialog()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["second"]);
  await fixture.user.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fixture.addToMergeBatch).not.toHaveBeenCalled();

  // What failed stays open with the reason, and nothing is lost.
  await fixture.user.click(addAll());
  fixture.addToMergeBatch.mockRejectedValueOnce(new Error("Nothing was added: it is merging."));
  await fixture.user.click(dialog().getByRole("button", { name: "Add and check again" }));
  expect(fixture.root.toastStore.toasts).toMatchObject([
    { title: "Could not add this work", message: "Nothing was added: it is merging." },
  ]);
  await fixture.user.click(dialog().getByRole("button", { name: "Add and check again" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fixture.addToMergeBatch.mock.calls.at(-1)).toEqual([
    cake,
    { batchId: "batch", sessions: [{ sessionId: "second", commit: commits.second }] },
  ]);

  // Until the batch has it, and if the batch does not take it.
  fixture.show({
    sessions: [...batch("first"), { ...waiting("second")[0]!, adding: true }],
    activity: "checking",
  });
  expect(next.getByText("Joins the current batch")).toBeTruthy();
  expect(addAll()).toHaveProperty("disabled", true);
  fixture.show({
    sessions: [
      ...batch("first"),
      { ...waiting("second")[0]!, notAdded: "It conflicts with this batch in a.ts." },
    ],
    activity: "checking",
  });
  expect(
    next.getByText("Not in the current batch: It conflicts with this batch in a.ts."),
  ).toBeTruthy();
});

it.each<{
  what: string;
  activity: NonNullable<MergeQueue["activity"]>;
  running: () => MergeBatchRecord;
  says: string;
  button: string;
}>([
  {
    what: "an agent repairs the batch",
    activity: "repairing",
    running: () => checkOfFirst({ endedAt: Date.now(), result: "exit" }),
    says: "The agent keeps working on its repair.",
    button: "Add to batch",
  },
  {
    what: "no check runs yet",
    activity: "combining",
    running: () => record({}),
    says: "The check has not started yet, so no checking time is lost.",
    button: "Add to batch",
  },
  {
    what: "Cake does not know when the check began",
    activity: "checking",
    running: () => ({ ...checkOfFirst(), combined: undefined }) as MergeBatchRecord,
    says: "Cake does not know how much checking time is lost.",
    button: "Add and check again",
  },
])("says what adding costs while $what", async ({ activity, running, says, button }) => {
  using fixture = setup();
  fixture.showBatches(running());
  fixture.show({ sessions: [...batch("first"), ...waiting("second")], activity });
  await fixture.open();
  await fixture.user.click(
    part("Next batch").getByRole("button", { name: "Add all to current batch" }),
  );
  const dialog = within(screen.getByRole("dialog"));
  expect(screen.getByRole("dialog").textContent).toContain(says);
  expect(dialog.getByRole("button", { name: button })).toBeTruthy();
});

it("adds nothing once the batch merges, stops or is another one", async () => {
  using fixture = setup();
  fixture.showBatches(checkOfFirst());
  const sessions = [...batch("first"), ...waiting("second")];
  fixture.show({ sessions, activity: "checking" });
  await fixture.open();
  const addAll = () => part("Next batch").getByRole("button", { name: "Add all to current batch" });
  await fixture.user.click(addAll());
  const isClosed = () => {
    const dialog = within(screen.getByRole("dialog", { name: "Nothing was added" }));
    expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual(["Close"]);
  };
  fixture.show({ sessions, activity: "merging" });
  isClosed();
  expect(addAll()).toHaveProperty("disabled", true);
  fixture.show({ sessions, activity: "checking", stopping: true });
  isClosed();
  fixture.show({ sessions, activity: "checking" });
  fixture.showBatches({ ...checkOfFirst(), id: "another" });
  isClosed();
  expect(addAll()).toHaveProperty("disabled", false);
  expect(fixture.addToMergeBatch).not.toHaveBeenCalled();
});
