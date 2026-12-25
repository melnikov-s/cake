/** @vitest-environment jsdom */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  type ProjectTodo,
} from "../../../src/contracts/projects/project-todos";
import type { Client } from "../../../src/renderer/client/Client";
import { ResultTodoDone } from "../../../src/renderer/components/result-todo-done";
import { TaskSectionRail } from "../../../src/renderer/components/task-section-rail";
import { TranscriptVisibilityContext } from "../../../src/renderer/components/transcript-visibility-context";
import { WorkspaceNavigatorContent } from "../../../src/renderer/components/workspace-navigator-content";
import { applyCakeChatTodosProjection } from "../../../src/renderer/reducers/CakeChatTodosReducer";
import { applyProjectCatalogUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { todoArchive } from "./fixtures/todo-archive";

const task = (n: number): ProjectTodo => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  title: `Closed ${n}`,
  state: "done",
  description: `Notes ${n}`,
  revision: 3,
  status: "",
  associations: [],
});
const archivedList = { ...emptyProjectTodos(), archiveRevision: task(99).id };
const project = { ...projectRecord({ path: "/alpha", name: "Alpha" }), todos: archivedList };
const projectChat = `project-chat:${"a".repeat(64)}`;

it("pages through global and project archives with no open items and routes each action to its owner", async () => {
  const alpha = Array.from({ length: 21 }, (_, i) => task(i));
  const global = task(40);
  const history = todoArchive((scope) => (scope === "/alpha" ? alpha : [global]));
  const mutateUser = vi.fn<Client["projectTodos"]["mutateUser"]>(async () => emptyProjectTodos());
  using f = createRendererStoreFixture({
    projects: [project],
    client: { projectTodos: { ...history, mutateUser } },
  });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  applySnapshot(f.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      { sessionId: projectChat, title: "Project Chat", projectPath: "/alpha" },
    ],
  });
  f.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  todos.open();
  const view = render(
    <StoreProvider store={f.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  try {
    expect(todos.paneOpenCount).toBe(0);
    expect(history.archive).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Show completed" }));
    expect(screen.getByText("1–20 of 22")).toBeDefined();
    expect(history.archive.mock.calls.map(([input]) => input)).toEqual([
      { scope: "/alpha", offset: 0, limit: 20 },
      { scope: CAKE_CHAT_TODO_SCOPE, offset: 0, limit: 0 },
    ]);
    await user.click(screen.getByRole("button", { name: "Next completed to-dos" }));
    expect(screen.getByText("21–22 of 22")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Reopen: Closed 40" }));
    expect(mutateUser.mock.calls[0]?.[0]).toEqual({
      scope: CAKE_CHAT_TODO_SCOPE,
      mutation: { _tag: "SetState", state: "open", id: global.id, expectedRevision: 3 },
    });
    await user.click(screen.getByRole("button", { name: "Closed 20" }));
    const owner = f.root.cakeChatCollectionStore.registry.load(projectChat).todos;
    // Focus stays in the chat that opened it, on the row that is already loaded.
    await waitFor(() => expect(todos.focusedItems).toEqual([alpha[20]]));
    expect(todos.sharedFocusScope).toBe("/alpha");
    expect(history.lookup).not.toHaveBeenCalled();
    expect(owner.focusedItems).toEqual([]);
    expect(screen.getByRole("button", { name: "Reopen: Closed 20" })).toBeDefined();
  } finally {
    view.unmount();
  }
});

it("demands exact IDs and result origins only for mounted, uncovered transcript controls", async () => {
  const first = task(1);
  const result = {
    ...task(2),
    associations: [{ kind: "session" as const, sessionId: "producing-session", title: "Evidence" }],
  };
  const history = todoArchive(() => [first, result]);
  const related = vi.fn<Client["projectTodos"]["related"]>(async () => [result]);
  using f = createRendererStoreFixture({ client: { projectTodos: { ...history, related } } });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  const reader = (visible: boolean) => (
    <StoreProvider store={f.root}>
      <TranscriptVisibilityContext value={visible}>
        <TaskSectionRail todoId={first.id} start expanded todos={todos} />
        <TaskSectionRail todoId={first.id} start={false} expanded todos={todos} />
        <ResultTodoDone todos={todos} origin={{ sessionIds: ["producing-session"] }} readOnly />
      </TranscriptVisibilityContext>
    </StoreProvider>
  );
  const view = render(reader(false));
  try {
    expect(history.lookup).not.toHaveBeenCalled();
    expect(related).not.toHaveBeenCalled();
    view.rerender(reader(true));
    expect(await screen.findByRole("button", { name: "Show in To-do: Closed 1" })).toBeDefined();
    expect(
      await screen.findByRole("button", { name: "View linked to-do: Closed 2" }),
    ).toBeDefined();
    expect(history.lookup.mock.calls.map(([input]) => input)).toEqual([
      { scope: CAKE_CHAT_TODO_SCOPE, ids: [first.id] },
    ]);
    expect(related.mock.calls.map(([input]) => input)).toEqual([
      { scope: CAKE_CHAT_TODO_SCOPE, keys: ["session:producing-session"] },
    ]);
    expect(todos.paneEntries).toEqual([]);
    view.rerender(reader(false));
    expect(todos.transcriptTodos.size).toBe(0);
    expect(history.archive).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

it("reconciles a pending-only list on pane access without looping on an unknown roster", async () => {
  const pending = { ...archivedList, pendingReopens: [task(1).id] };
  const reconcile = vi.fn<Client["projectTodos"]["reconcile"]>(async () => {});
  using f = createRendererStoreFixture({
    projects: [{ ...project, todos: pending }],
    client: { projectTodos: { reconcile } },
  });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  await todos.reconcile();
  expect(reconcile.mock.calls.map(([input]) => input.scope)).toEqual(["/alpha"]);
  applySnapshot(f.models.projects, { projects: [{ ...project, todos: { ...pending } }] });
  await Promise.resolve();
  expect(reconcile).toHaveBeenCalledTimes(1);
  expect(todos.paneOpenCount).toBe(0);
});

it("reserves a result page per visible target and shares overlapping readers until release", async () => {
  const crowded = Array.from({ length: 100 }, (_, n) => task(n));
  const second = task(101);
  const related = vi.fn<Client["projectTodos"]["related"]>(async ({ keys }) =>
    keys.includes("session:a") ? crowded : [second],
  );
  using f = createRendererStoreFixture({ client: { projectTodos: { related } } });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  const first = todos.results.retain(["session:a", "session:b"]);
  await waitFor(() => expect(todos.transcriptTodos.has(second.id)).toBe(true));
  expect(todos.transcriptTodos.size).toBe(101);
  const overlap = todos.results.retain(["session:b"]);
  first();
  await waitFor(() => expect(todos.transcriptTodos.size).toBe(1));
  expect(related.mock.calls.map(([input]) => input.keys)).toEqual([["session:a"], ["session:b"]]);
  applySnapshot(f.models.cakeChatTodos, {
    todos: { ...archivedList, archiveRevision: task(70).id },
  });
  await waitFor(() => expect(related).toHaveBeenCalledTimes(3));
  expect(related.mock.calls[2]?.[0].keys).toEqual(["session:b"]);
  overlap();
  expect(todos.transcriptTodos.size).toBe(0);
});

it("shares in-flight result reads and cancels queued demand when cards unmount", async () => {
  const pending = Promise.withResolvers<ProjectTodo[]>();
  const related = vi.fn<Client["projectTodos"]["related"]>(() => pending.promise);
  using f = createRendererStoreFixture({ client: { projectTodos: { related } } });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  const release = todos.results.retain(["a", "b", "c", "d", "e", "f"]);
  const other = todos.results.retain(["a", "e"]);
  expect(related).toHaveBeenCalledTimes(4);
  release();
  expect(related.mock.calls.map(([input]) => input.keys)).toEqual([
    ["a"],
    ["b"],
    ["c"],
    ["d"],
    ["e"],
  ]);
  expect(related.mock.calls.map(([, options]) => options?.signal?.aborted)).toEqual([
    false,
    true,
    true,
    true,
    false,
  ]);
  other();
  pending.resolve([task(1)]);
  await pending.promise;
  expect(todos.transcriptTodos.size).toBe(0);
});

it("does not replay stale searches after closing, and refreshes only a visible page on archive revisions", async () => {
  const history = todoArchive(() => [task(1)]);
  using f = createRendererStoreFixture({ client: { projectTodos: history } });
  applySnapshot(f.models.cakeChatTodos, { todos: archivedList });
  const todos = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).todos;
  const late = Promise.withResolvers<Awaited<ReturnType<Client["projectTodos"]["archive"]>>>();
  history.archive.mockReturnValueOnce(late.promise);
  todos.toggleArchive();
  todos.setQuery("Closed 1");
  await waitFor(() => expect(todos.archive.total).toBe(1));
  expect(history.archive.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  act(() =>
    applySnapshot(f.models.cakeChatTodos, {
      todos: { ...archivedList, archiveRevision: task(50).id },
    }),
  );
  await waitFor(() => expect(history.archive).toHaveBeenCalledTimes(3));
  todos.toggleArchive();
  late.resolve({ items: [task(9)], offset: 0, total: 1, nextOffset: null });
  await late.promise;
  expect(todos.archive.rows).toEqual([]);
  act(() =>
    applySnapshot(f.models.cakeChatTodos, {
      todos: { ...archivedList, archiveRevision: task(51).id },
    }),
  );
  expect(history.archive).toHaveBeenCalledTimes(3);
});

it("reopening the only archived item is not a live creation in either projection", () => {
  using f = createRendererStoreFixture({ projects: [project] });
  const reopened = {
    ...archivedList,
    archiveRevision: task(50).id,
    items: [{ ...task(1), state: "open" as const }],
  };
  applyProjectCatalogUpdate(f.models.projects, {
    _tag: "Event",
    revision: 1,
    event: { _tag: "Upserted", project: { ...project, todos: reopened } },
  });
  expect(f.models.projects.find("/alpha")?.todoCreationRevision).toBe(0);
  for (const [revision, cakeChatTodos] of [archivedList, reopened].entries())
    applyCakeChatTodosProjection(f.models.cakeChatTodos, {
      revision,
      state: { ...defaultApplicationState(), cakeChatTodos },
    });
  expect(f.models.cakeChatTodos.todoCreationRevision).toBe(0);
});
