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
const reason = "Choose the retry limit";
const session = (
  sessionId: string,
  purpose: "user" | "delegated",
  extra: Partial<SessionSummaryFixture> = {},
) => sessionSummary({ sessionId, projectPath, purpose, ...extra });

/** An open to-do that needs the user, linked to these sessions. */
const attention = (sessionIds: readonly string[], extra: Partial<ProjectTodo> = {}) =>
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
    attentionReason: reason,
    ...extra,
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
    dot: (sessionId: string) => row(sessionId).querySelector(".session-status"),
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
    session("decision", "delegated"),
    session("queued", "delegated"),
    session("checked", "delegated"),
    session("working", "delegated", { running: true }),
    Object.assign(session("background", "delegated"), { waitingForBackground: true }),
    session("idle", "delegated"),
  ]);
  const time = view.status("idle");
  view.ask("asked");
  view.showTodos(attention(["decision"]));
  view.showQueue({
    sessions: [
      { sessionId: "queued", inBatch: false },
      { sessionId: "checked", inBatch: true },
    ],
    activity: "checking",
    startsAt: Date.now() + 3.5 * 60_000,
  });

  for (const [id, why, label] of [
    ["asked", "Waiting for your answer", "Waiting for your answer"],
    ["interrupted", "Needs your input", "Needs your input"],
    ["decision", reason, "Needs your input"],
  ] as const) {
    expect(view.status(id)).toBe("Waiting on you");
    expect(view.open(id).getAttribute("aria-description")).toBe(why);
    expect(within(view.open(id)).getByText("Waiting on you").closest("[title]")).toHaveProperty(
      "title",
      why,
    );
    expect(view.dot(id)?.getAttribute("aria-label")).toBe(label);
    expect(view.dot(id)?.getAttribute("title")).toBe(why);
    expect(view.dot(id)?.classList.contains("bg-attention")).toBe(true);
  }
  expect(view.status("queued")).toBe("In merge queue · 4 min");
  expect(view.dot("queued")).toBeNull();
  expect(view.status("checked")).toBe("Checking");
  expect(view.status("working")).toBe("Working");
  expect(view.status("background")).toBe("Waiting");
  expect(view.status("idle")).toBe(time);
  expect(view.open("idle").hasAttribute("aria-description")).toBe(false);
});

it("puts the user before the merge queue, and the queue before running work", () => {
  using view = setup([session("worker", "delegated", { running: true })]);
  expect(view.status("worker")).toBe("Working");
  view.showQueue({ sessions: [{ sessionId: "worker", inBatch: true }], activity: "merging" });
  expect(view.status("worker")).toBe("Merging");
  view.showTodos(attention(["worker"]));
  expect(view.status("worker")).toBe("Waiting on you");
  expect(view.dot("worker")?.classList.contains("bg-attention")).toBe(true);

  view.showTodos();
  expect(view.status("worker")).toBe("Merging");
  view.showQueue();
  expect(view.status("worker")).toBe("Working");
});

it("follows a to-do that is snoozed, cleared, or finished", () => {
  using view = setup([session("worker", "delegated")]);
  const time = view.status("worker");
  const needed = attention(["worker"]);
  const { needsAttention: _, ...cleared } = needed;
  for (const settled of [
    { ...needed, snoozedUntil: "2030-01-01T00:00:00.000Z" },
    cleared,
    { ...cleared, state: "done" as const },
  ]) {
    view.showTodos(needed);
    expect(view.status("worker")).toBe("Waiting on you");
    view.showTodos(settled);
    expect(view.status("worker")).toBe(time);
    expect(view.dot("worker")).toBeNull();
    expect(view.open("worker").hasAttribute("aria-description")).toBe(false);
  }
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
  expect(view.status("worker")).toBe("In merge queue · 1 min");
  act(() => vi.advanceTimersByTime(60_000));
  expect(view.status("worker")).toBe("In merge queue · 0 min");

  for (const [activity, label] of [
    ["combining", "Combining"],
    ["checking", "Checking"],
    ["searching", "Checking"],
    ["merging", "Merging"],
  ] as const) {
    view.showQueue({ sessions: batch, activity });
    expect(view.status("worker")).toBe(label);
  }
  // A blocked batch does not merge, whatever it did last.
  const problem = { summary: "Check fails on main", detail: "Repair main." };
  view.showQueue({ sessions: batch, activity: "merging", problem });
  expect(view.status("worker")).toBe("In merge queue");
  // The timer in this queue is another project's: this one is paused, or a merge manager decides.
  view.showQueue({ sessions: waiting, startsAt: Date.now() + 90_000 }, false);
  expect(view.status("worker")).toBe("In merge queue");
  view.showQueue({
    sessions: waiting,
    startsAt: Date.now() + 90_000,
    managers: [{ projectPath, sessionId: "manager" }],
  });
  expect(view.status("worker")).toBe("In merge queue");
  view.showQueue();
  expect(view.status("worker")).toBe(time);
});

it("keeps rows in My Sessions, except when one asked the user", () => {
  using view = setup([
    session("mine", "user", { familyId: "mine", familyChildSessionIds: ["child"] }),
    session("child", "delegated", { familyId: "mine", familyParentSessionId: "mine" }),
    session("asked", "user"),
  ]);
  const time = view.status("mine");
  view.showTodos(attention(["mine", "child"]));
  view.showQueue({ sessions: [{ sessionId: "child", inBatch: true }], activity: "checking" });
  view.ask("asked");
  expect(view.status("mine")).toBe(time);
  expect(view.status("child")).toBe(time);
  expect(view.dot("mine")).toBeNull();
  expect(view.status("asked")).toBe("Waiting on you");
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

  view.showTodos(attention(["worker"]));
  expect(dot()?.classList.contains("bg-attention")).toBe(true);
  expect(description()).toBe("2 delegated, 1 running, Needs your input");
  await view.user.click(view.header());
  expect(dot()).toBeNull();
  expect(view.status("worker")).toBe("Waiting on you");
  await view.user.click(view.header());

  view.showTodos(attention(["worker"], { snoozedUntil: "2030-01-01T00:00:00.000Z" }));
  expect(dot()).toBeNull();
  view.publish(session("worker", "delegated", { recoveryIssue: "Interrupted" }));
  expect(dot()?.classList.contains("bg-attention")).toBe(true);
});
