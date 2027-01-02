/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import type { MergeQueue } from "../../../src/contracts/worktrees/auto-merge";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../../../src/renderer/reducers/WorktreeOperationReducer";
import {
  projectRecord,
  sessionSummary,
  type SessionSummaryFixture,
} from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const projectPath = "/project";
const session = (
  sessionId: string,
  purpose: "user" | "delegated",
  extra: Partial<SessionSummaryFixture> = {},
) => sessionSummary({ sessionId, projectPath, purpose, ...extra });

/** An open to-do that needs the user, linked to these sessions. */
const attention = (sessionIds: readonly string[]) =>
  ({
    id: "00000000-0000-4000-8000-000000000011",
    title: "Retry failed requests",
    description: "",
    status: "",
    state: "open",
    revision: 0,
    associations: sessionIds.map((sessionId) => ({
      kind: "session" as const,
      sessionId,
      title: sessionId,
    })),
    needsAttention: true,
    attentionReason: "Choose the retry limit",
  }) satisfies ProjectTodo;

function setup(
  sessions: readonly SessionSummaryFixture[],
  { allProjects = false }: { allProjects?: boolean } = {},
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: projectPath })],
    sessions,
  });
  const view = render(
    <StoreProvider store={fixture.root}>
      <ConversationNavigator projectPath={allProjects ? undefined : projectPath} />
    </StoreProvider>,
  );
  const row = (sessionId: string) =>
    view.container.querySelector<HTMLElement>(
      `[data-slot="conversation-navigator-row"][data-session-id="${sessionId}"]`,
    )!;
  return {
    ...fixture,
    user: userEvent.setup(),
    header: () => screen.getByRole("button", { name: "Delegated" }),
    /** What the row says in place of, or as, its last activity time. */
    status: (sessionId: string) =>
      row(sessionId).querySelector('[data-slot="session-wait"], time')?.textContent,
    detail: (sessionId: string) =>
      row(sessionId).querySelector('[data-slot="session-detail"]')?.textContent,
    html: (sessionId: string) => row(sessionId).outerHTML,
    dot: (sessionId: string) => row(sessionId).querySelector(".session-status"),
    icon: (sessionId: string) =>
      row(sessionId).querySelector('[data-slot="merge-queue-indicator"]'),
    tooltip: (sessionId: string) =>
      row(sessionId).querySelector('[data-slot="session-wait"]')?.getAttribute("data-tooltip"),
    open: (sessionId: string) =>
      within(row(sessionId)).getByText(sessionId).closest<HTMLElement>("button")!,
    showTodos: (...items: ProjectTodo[]) =>
      act(() =>
        applySnapshot(fixture.models.projects, {
          projects: [
            { ...projectRecord({ path: projectPath }), todos: { ...emptyProjectTodos(), items } },
          ],
        }),
      ),
    showQueue: (queue?: Omit<MergeQueue, "projectPaths">, autoMerge = true) =>
      act(() =>
        applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
          operations: [],
          autoMergeProjects: [{ projectPath, enabled: autoMerge, epoch: "one", status: "" }],
          mergeQueues: queue ? [{ projectPaths: [projectPath], ...queue }] : [],
        }),
      ),
    publish: (summary: SessionSummaryFixture) =>
      act(() =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          { _tag: "Event", revision: 1, event: { _tag: "Upserted", session: summary } },
        ),
      ),
    /** A session that needs the user without a question; null once it recovered. */
    recovery: (sessionId: string, recoveryIssue: string | null) =>
      act(() =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          {
            _tag: "Event",
            revision: 1,
            event: { _tag: "ActivityChanged", sessionId, running: false, recoveryIssue },
          },
        ),
      ),
    ask: (sessionId: string) =>
      act(() =>
        fixture.root.sessionRegistry.load(sessionId, projectPath).receive({
          type: "interview-requested",
          operationId: "operation",
          interviewRequestId: "request",
          record: {
            id: "call",
            sessionId,
            request: {
              protocol: "cake.request/v1",
              id: "question",
              title: "Question",
              responseSchema: { type: "object" },
              view: { type: "form", fields: [{ id: "name", label: "Name", type: "text" }] },
              fallback: { markdown: "Answer this." },
            },
          },
        }),
      ),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("says what each delegated session waits for, and why the user is needed", () => {
  using view = setup([
    session("asked", "delegated"),
    session("interrupted", "delegated", { recoveryIssue: "Interrupted" }),
    session("queued", "delegated"),
    session("checked", "delegated"),
    session("working", "delegated", { running: true }),
    Object.assign(session("background", "delegated"), { waitingForBackground: true }),
    session("idle", "delegated"),
  ]);
  const time = view.status("idle");
  view.ask("asked");
  view.showQueue({
    sessions: [
      { sessionId: "queued", inBatch: false },
      { sessionId: "checked", inBatch: true },
    ],
    activity: "checking",
    startsAt: Date.now() + 3.5 * 60_000,
  });

  for (const [id, why] of [
    ["asked", "Waiting for your answer"],
    ["interrupted", "Needs your input"],
  ] as const) {
    expect(view.status(id)).toBe("Waiting on you");
    expect(view.open(id).getAttribute("aria-description")).toBe(why);
    expect(
      within(view.open(id)).getByText("Waiting on you").closest<HTMLElement>("[data-tooltip]")
        ?.dataset.tooltip,
    ).toBe(why);
    expect(view.dot(id)?.getAttribute("aria-label")).toBe(why);
    expect(view.dot(id)?.getAttribute("data-tooltip")).toBe(why);
    expect(view.dot(id)?.classList.contains("bg-attention")).toBe(true);
  }
  expect(view.status("queued")).toBe("In merge queue · 4 min");
  expect(view.tooltip("queued")).toBe("In merge queue · starts in 4 min");
  expect(view.status("checked")).toBe("In merge queue · checking");
  for (const id of ["queued", "checked"]) expect(view.dot(id)).toBeNull();
  expect(view.icon("queued")?.getAttribute("aria-label")).toBe("In merge queue");
  expect(view.icon("checked")?.getAttribute("aria-label")).toBe("In merge queue · checking");
  for (const id of ["asked", "interrupted", "working", "background", "idle"])
    expect(view.icon(id)).toBeNull();
  expect(view.status("working")).toBe("Working");
  expect(view.status("background")).toBe("Waiting");
  expect(view.status("idle")).toBe(time);
  expect(view.open("idle").hasAttribute("aria-description")).toBe(false);
});

it("shows the dots of attention and work before the merge queue's icon", () => {
  using view = setup([session("worker", "delegated", { running: true })]);
  expect(view.status("worker")).toBe("Working");
  view.showQueue({ sessions: [{ sessionId: "worker", inBatch: true }], activity: "merging" });
  expect(view.status("worker")).toBe("In merge queue · merging");
  expect(view.dot("worker")?.getAttribute("aria-label")).toBe("Running");
  expect(view.icon("worker")).toBeNull();
  view.publish(session("worker", "delegated"));
  expect(view.dot("worker")).toBeNull();
  expect(view.icon("worker")).not.toBeNull();
  view.recovery("worker", "Interrupted");
  expect(view.status("worker")).toBe("Waiting on you");
  expect(view.dot("worker")?.classList.contains("bg-attention")).toBe(true);
  expect(view.icon("worker")).toBeNull();

  view.recovery("worker", null);
  expect(view.status("worker")).toBe("In merge queue · merging");
  expect(view.icon("worker")).not.toBeNull();
  view.showQueue();
  expect(view.icon("worker")).toBeNull();
});

it("leaves a to-do's attention on the to-do, not on the sessions linked to it", async () => {
  const linked = ["asked", "queued", "held", "waiting", "working", "idle"];
  using view = setup(
    [
      session("mine", "user"),
      ...linked.map((id) => session(id, "delegated", { running: id === "working" })),
    ],
    { allProjects: true },
  );
  act(() =>
    applyWorktreeOperationCatalogUpdate(view.models.worktreeOperations, {
      operations: [],
      landingHolds: [{ sessionId: "held", reason: "Waiting for main" }],
      mergeWaits: [{ sessionId: "waiting", waitsFor: { sessionId: "working", title: "working" } }],
      mergeQueues: [
        { projectPaths: [projectPath], sessions: [{ sessionId: "queued", inBatch: false }] },
      ],
    }),
  );
  const headerDot = () => view.header().querySelector(".session-status");
  const needed = attention(["mine", ...linked]);
  const { needsAttention: _, attentionReason: __, ...cleared } = needed;
  view.showTodos(needed);
  expect(headerDot()).toBeNull();
  view.ask("asked");
  expect(headerDot()?.classList.contains("bg-attention")).toBe(true);
  await view.user.click(view.header());

  const rows = () => ["mine", ...linked].map(view.html);
  const yellow = () =>
    ["mine", ...linked].filter((id) => view.dot(id)?.classList.contains("bg-attention"));
  expect(yellow()).toEqual(["asked"]);
  expect(view.status("asked")).toBe("Waiting on you");
  expect(view.status("queued")).toBe("In merge queue");
  expect(view.icon("queued")).not.toBeNull();
  expect(view.status("held")).toBe("On hold");
  expect(view.status("waiting")).toBe("Waiting for working");
  expect(view.status("working")).toBe("Working");
  expect(view.dot("idle")).toBeNull();

  const before = rows();
  view.showTodos(cleared);
  expect(rows()).toEqual(before);
  view.showTodos(needed);
  expect(rows()).toEqual(before);
});

it("marks only sessions of the running batch as active in the merge queue", () => {
  using view = setup([session("one", "delegated"), session("two", "delegated")]);
  const icon = (id: string) => {
    const element = view.icon(id)!;
    expect(element.getAttribute("data-tooltip")).toBe(element.getAttribute("aria-label"));
    return [element.getAttribute("aria-label"), element.hasAttribute("data-running")];
  };
  const waiting = { sessionId: "one", inBatch: false };
  const other = { sessionId: "two", inBatch: false };
  view.showQueue({ sessions: [waiting, { ...other, held: true }] });
  expect(icon("one")).toEqual(["In merge queue", false]);
  expect(icon("two")).toEqual(["Held in queue", false]);

  const running = { ...waiting, inBatch: true };
  view.showQueue({ sessions: [running, { ...other, held: true }], activity: "checking" });
  expect(icon("one")).toEqual(["In merge queue · checking", true]);
  expect(icon("two")).toEqual(["Held in queue", false]);
  view.showQueue({ sessions: [running, other], activity: "merging" });
  expect(icon("one")).toEqual(["In merge queue · merging", true]);
  expect(icon("two")).toEqual(["In merge queue", false]);

  // A batch that cannot go on does not look like progress.
  const problem = { summary: "Files in the way", detail: "The checkout has changes." };
  view.showQueue({ sessions: [running, other], activity: "merging", problem });
  expect(view.icon("one")?.hasAttribute("data-running")).toBe(false);
  view.showQueue({ sessions: [waiting, other] });
  expect(icon("one")).toEqual(["In merge queue", false]);
});

it("follows the merge queue from its countdown to the merge", () => {
  vi.useFakeTimers();
  using view = setup([session("worker", "delegated")]);
  const time = view.status("worker");
  const waiting = [{ sessionId: "worker", inBatch: false }];
  const batch = [{ sessionId: "worker", inBatch: true }];
  view.showQueue({ sessions: waiting, startsAt: Date.now() + 90_000 });
  expect(view.status("worker")).toBe("In merge queue · 2 min");
  act(() => vi.advanceTimersByTime(30_000));
  expect(view.status("worker")).toBe("In merge queue · 60 s");
  act(() => vi.advanceTimersByTime(60_000));
  expect(view.status("worker")).toBe("In merge queue · starting");

  for (const [activity, label] of [
    ["combining", "combining"],
    ["checking", "checking"],
    ["asleep", "waiting for the Mac"],
    ["repairing", "repairing"],
    ["merging", "merging"],
  ] as const) {
    view.showQueue({ sessions: batch, activity });
    expect(view.status("worker")).toBe(`In merge queue · ${label}`);
    expect(view.tooltip("worker")).toBe(`In merge queue · ${label}`);
  }
  view.showQueue({ sessions: [], closing: ["worker"] });
  expect(view.status("worker")).toBe("Merged · closing");
  expect(view.icon("worker")?.getAttribute("aria-label")).toBe("Merged · closing");
  expect(view.icon("worker")?.hasAttribute("data-running")).toBe(false);
  // The timer in this queue is another project's: a merge manager decides for this one.
  view.showQueue({
    sessions: waiting,
    startsAt: Date.now() + 90_000,
    managers: [{ projectPath, sessionId: "manager" }],
  });
  expect(view.status("worker")).toBe("In merge queue");
  view.showQueue();
  expect(view.status("worker")).toBe(time);
});

it("says that the merge queue stopped, and why", () => {
  using view = setup([session("worker", "delegated")]);
  const startsAt = Date.now() + 90_000;
  const waiting = { sessions: [{ sessionId: "worker", inBatch: false }], startsAt };
  const blocked = {
    sessions: [{ sessionId: "worker", inBatch: true }],
    activity: "merging" as const,
  };
  const problem = {
    summary: "Check fails on main",
    detail: "The check fails on main alone.\n\n1 test failed",
  };
  const managers = [{ projectPath, sessionId: "manager", problem: "it was resolved" }];
  const expectHalted = (label: string, why: string) => {
    // Neither the countdown nor what the batch did last: both look like progress.
    expect(view.status("worker")).toBe(label);
    expect(view.tooltip("worker")).toContain(why);
    expect(view.tooltip("worker")).not.toContain("1 test failed");
    expect(view.open("worker").getAttribute("aria-description")).toContain(why);
    expect(view.icon("worker")?.getAttribute("aria-label")).toBe("In merge queue");
    expect(view.icon("worker")?.getAttribute("data-tooltip")).toContain(why);
  };

  view.showQueue({ ...waiting, problem });
  expectHalted("Queue stopped", "Merge queue stopped: The check fails on main alone.");
  view.showQueue({ ...blocked, problem });
  expectHalted("Queue stopped", "Merge queue stopped: The check fails on main alone.");
  view.showQueue({ sessions: waiting.sessions, paused: problem });
  expectHalted("Queue paused", "Merge queue paused: The check fails on main alone.");
  view.showQueue({ ...waiting, managers });
  expectHalted("Queue stopped", "it was resolved");
  view.showQueue({ ...waiting, problem }, false);
  expectHalted("Queue stopped", "Merge queue stopped: The check fails on main alone.");
  view.showQueue(waiting);
  expect(view.status("worker")).toBe("In merge queue · 2 min");
  expect(view.open("worker").hasAttribute("aria-description")).toBe(false);

  // Neither the user's own stop nor their own start is a problem, and no timer runs for them.
  view.showQueue({ ...waiting, problem, stopped: "user" });
  expect(view.status("worker")).toBe("In merge queue · 2 min");
  view.showQueue(waiting, false);
  expect(view.status("worker")).toBe("In merge queue");
  view.showQueue({ sessions: [{ sessionId: "worker", inBatch: false, held: true }], startsAt });
  expect(view.status("worker")).toBe("Held in queue");
  const holdReason = "Waiting for the full check of main";
  view.showQueue({ sessions: [{ sessionId: "worker", inBatch: false, held: true, holdReason }] });
  expect(view.status("worker")).toBe("On hold");
  expect(view.detail("worker")).toBe(holdReason);
  expect(view.tooltip("worker")).toBe(`On hold: ${holdReason}`);
});

it("keeps rows in My Sessions, except when one asked the user or is in the merge queue", () => {
  using view = setup([
    session("mine", "user", { familyId: "mine", familyChildSessionIds: ["child"] }),
    session("child", "delegated", { familyId: "mine", familyParentSessionId: "mine" }),
    session("asked", "user"),
    session("added", "user"),
  ]);
  const time = view.status("mine");
  view.showQueue({ sessions: [{ sessionId: "added", inBatch: true }], activity: "checking" });
  view.ask("asked");
  expect(view.status("mine")).toBe(time);
  expect(view.status("child")).toBe(time);
  expect(view.icon("child")).toBeNull();
  expect(view.dot("mine")).toBeNull();
  expect(view.status("asked")).toBe("Waiting on you");
  expect(view.status("added")).toBe("In merge queue · checking");
});

it("shows on a collapsed Delegated group that one of its sessions waits for the user", async () => {
  using view = setup(
    [
      session("mine", "user"),
      session("worker", "delegated"),
      session("busy", "delegated", { running: true }),
    ],
    { allProjects: true },
  );
  const dot = () => view.header().querySelector(".session-status");
  const description = () =>
    document.getElementById(view.header().getAttribute("aria-describedby")!)?.textContent;
  expect(view.header().getAttribute("aria-expanded")).toBe("false");
  expect(dot()).toBeNull();
  expect(description()).toBe("2 delegated, 1 running");
  view.showQueue({ sessions: [{ sessionId: "worker", inBatch: true }], activity: "checking" });
  expect(view.header().querySelector('[data-slot="merge-queue-indicator"]')).toBeNull();
  expect(description()).toBe("2 delegated, 1 running");
  view.showQueue();

  view.recovery("worker", "Interrupted");
  expect(dot()?.classList.contains("bg-attention")).toBe(true);
  expect(description()).toBe("2 delegated, 1 running, Needs your input");
  await view.user.click(view.header());
  expect(dot()).toBeNull();
  expect(view.status("worker")).toBe("Waiting on you");
  await view.user.click(view.header());

  view.recovery("worker", null);
  expect(dot()).toBeNull();
});

it("says why Project Chat holds finished work, but not while the session works or needs the user", () => {
  const hold = "Waiting for the full check of main";
  using view = setup([
    session("worker", "delegated"),
    session("busy", "delegated", { running: true }),
  ]);
  act(() =>
    applyWorktreeOperationCatalogUpdate(view.models.worktreeOperations, {
      operations: [],
      landingHolds: [
        { sessionId: "worker", reason: hold },
        { sessionId: "busy", reason: hold },
      ],
    }),
  );
  expect(view.status("worker")).toBe("On hold");
  expect(view.detail("worker")).toBe(hold);
  expect(view.tooltip("worker")).toBe(`On hold: ${hold}`);
  expect(view.dot("worker")).toBeNull();
  expect(view.status("busy")).not.toContain(hold);
  expect(view.detail("busy")).toBeUndefined();
  view.recovery("worker", "Interrupted");
  expect(view.status("worker")).toBe("Waiting on you");
  expect(view.detail("worker")).toBeUndefined();
});

it("names the session whose work another one waits for, unless it works or needs the user", () => {
  using view = setup([
    session("base", "delegated", { title: "Merge first" }),
    session("worker", "delegated"),
    session("mine", "user"),
    session("busy", "delegated", { running: true }),
  ]);
  const wait = (sessionId: string, base = "base") => ({
    sessionId,
    waitsFor: { sessionId: base, title: "Its name back then" },
  });
  act(() =>
    applyWorktreeOperationCatalogUpdate(view.models.worktreeOperations, {
      operations: [],
      landingHolds: [{ sessionId: "worker", reason: "Waiting for main" }],
      mergeWaits: [wait("worker"), wait("mine", "gone"), wait("busy")],
    }),
  );
  expect(view.status("worker")).toBe("Waiting for Merge first");
  expect(view.tooltip("worker")).toBe("Waiting for Merge first");
  expect(view.dot("worker")).toBeNull();
  expect(view.status("mine")).toBe("Waiting for Its name back then");
  expect(view.status("busy")).not.toContain("Merge first");
  view.recovery("worker", "Interrupted");
  expect(view.status("worker")).toBe("Waiting on you");
});
