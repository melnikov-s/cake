/** @vitest-environment jsdom */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, toSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type TodoListLayout,
} from "../../../src/contracts/application/application-data";
import { sessionLink } from "../../../src/contracts/conversations/message-reference";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  type ProjectTodo,
} from "../../../src/contracts/projects/project-todos";
import type { Client } from "../../../src/renderer/client/Client";
import { WorkspaceNavigatorContent } from "../../../src/renderer/components/workspace-navigator-content";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { todoArchive } from "./fixtures/todo-archive";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";

const projectChat = `project-chat:${"a".repeat(64)}`;
const task = (index: number, title: string, extra: Partial<ProjectTodo> = {}): ProjectTodo => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  title,
  description: `${title} description`,
  status: "",
  state: "open",
  revision: 3,
  associations: [],
  ...extra,
});

function setup({
  sessionId = CAKE_CHAT_SESSION_ID,
  layout,
  linked = false,
}: { sessionId?: string; layout?: TodoListLayout; linked?: boolean } = {}) {
  let applyLayout: (layout: TodoListLayout) => void;
  const setTodoListLayout = vi.fn<Client["workspaces"]["setTodoListLayout"]>(async (value) => {
    applyLayout(value);
    return { ...defaultApplicationState(), todoListLayout: value };
  });
  const mutateUser = vi.fn<Client["projectTodos"]["mutateUser"]>(async () => emptyProjectTodos());
  const activateAttention = vi.fn<Client["projectTodos"]["activateAttention"]>(async () => ({
    todos: emptyProjectTodos(),
    responseTurnId: "turn",
    resultPartIds: [],
    resultSource: "incoming",
  }));
  const reconcile = vi.fn<Client["projectTodos"]["reconcile"]>(async () => undefined);
  const a = task(1, "Investigate startup", { needsAttention: true });
  const b = task(2, "Improve navigation");
  const global = task(3, "Plan my week");
  const archived = new Map([["/beta", [task(4, "Shipped", { state: "done" })]]]);
  const history = todoArchive((scope) => archived.get(scope) ?? []);
  const fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({
          path: "/alpha",
          name: "Alpha",
          settings: {
            ...defaultProjectSettings(),
            icon: { mimeType: "image/png", data: "YWJj" },
          },
        }),
        todos: { ...emptyProjectTodos(), items: [a] },
      },
      projectRecord({ path: "/empty", name: "Empty" }),
      {
        ...projectRecord({ path: "/beta", name: "Beta" }),
        todos: {
          ...emptyProjectTodos(),
          archiveRevision: "beta-v1",
          items: [b, task(5, "Later", { snoozedUntil: "2099-01-01T00:00:00.000Z" })],
        },
      },
    ],
    sessions: [sessionSummary({ sessionId: "alpha-session", projectPath: "/alpha" })],
    client: {
      workspaces: { setTodoListLayout },
      projectTodos: {
        ...history,
        mutateUser,
        activateAttention,
        reconcile,
        globalProjectPaths: async () => ({
          '["alpha-session"]': "/alpha",
          '["beta-session"]': "/beta",
        }),
      },
    },
  });
  let revision = 0;
  applyLayout = (todoListLayout) =>
    fixture.root.settingsStore.applyApplicationState(++revision, {
      ...defaultApplicationState(),
      todoListLayout,
    });
  if (layout) applyLayout(layout);
  applySnapshot(fixture.models.cakeChatTodos, {
    todos: {
      ...emptyProjectTodos(),
      items: [
        global,
        ...(linked
          ? [
              task(6, "Single project from a source", {
                associations: [
                  { kind: "source", ref: sessionLink("alpha-session", "entry"), title: "Finding" },
                ],
              }),
              task(7, "Shared work", {
                associations: [
                  { kind: "session", sessionId: "beta-session", title: "Beta work" },
                  { kind: "session", sessionId: "alpha-session", title: "Alpha work" },
                  {
                    kind: "source",
                    ref: sessionLink("alpha-session", "other-entry"),
                    title: "Alpha finding",
                  },
                ],
              }),
              task(8, "No project from arbitrary source", {
                associations: [
                  { kind: "source", ref: "https://example.com/alpha", title: "Alpha" },
                ],
              }),
            ]
          : []),
      ],
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      { sessionId: projectChat, title: "Project Chat", projectPath: "/alpha" },
    ],
  });
  fixture.root.navigationStore.selectCakeChat(sessionId);
  const session = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
  const store = session.todos;
  store.open();
  const view = render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  return {
    ...fixture,
    store,
    session,
    history,
    archived,
    mutateUser,
    activateAttention,
    reconcile,
    setTodoListLayout,
    user: userEvent.setup(),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("projects multiple registered lists and unassigned items without copying, omitting empty projects", async () => {
  using f = setup({ layout: "project" });
  expect(
    Array.from(document.querySelectorAll("[data-todo-group]"), (group) => group.textContent),
  ).toEqual(["Unassigned", "Alpha", "Beta"]);
  expect(screen.queryByText("Empty")).toBeNull();
  for (const title of ["Investigate startup", "Improve navigation", "Plan my week", "Later"])
    expect(screen.getByRole("button", { name: title })).toBeDefined();
  expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
  expect(f.history.archive).not.toHaveBeenCalled();
  await f.user.click(screen.getByRole("button", { name: "Show completed" }));
  expect(screen.getByRole("button", { name: "Shipped" })).toBeDefined();
  const alpha = f.models.projects.find("/alpha")!;
  const beta = f.models.projects.find("/beta")!;
  expect(f.store.paneSources[0]!.owner.todos).toBe(alpha.todos);
  expect(f.store.paneSources[0]!.owner.todos.items[0]).toBe(alpha.todos.items[0]);
  expect(f.store.value).toBe(f.models.cakeChatTodos.todos);
  expect(f.store.value!.items).toHaveLength(1);
  expect(f.store.paneOpenCount).toBe(3);
  expect(f.root.workspaceNavigatorStore.todos).toBe(f.store);
  expect(f.root.cakeChatCollectionStore.registry.load(projectChat).todos.value!.items[0]).toBe(
    alpha.todos.items[0],
  );
  expect(f.reconcile.mock.calls.map(([input]) => input.scope)).toEqual([
    "/alpha",
    "/beta",
    CAKE_CHAT_TODO_SCOPE,
  ]);
  act(() => f.store.setQuery("navigation"));
  expect(screen.queryByText("Alpha")).toBeNull();
  expect(screen.queryByText("Unassigned")).toBeNull();
  expect(screen.getByRole("button", { name: "Improve navigation" })).toBeDefined();
  act(() => f.store.setQuery(""));
  expect(screen.getByRole("button", { name: "Hide completed" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  act(() =>
    applySnapshot(beta, {
      ...projectRecord({ path: "/beta", name: "Beta" }),
      todos: emptyProjectTodos(),
    }),
  );
  expect(screen.queryByText("Beta")).toBeNull();
  expect(f.mutateUser).not.toHaveBeenCalled();
});

it("discloses each project independently and retains disclosure across pane switches and snapshots", async () => {
  using f = setup({ layout: "project" });
  const header = (name: string) => screen.getByRole("button", { name });
  const taskRow = (name: string) => screen.queryByRole("button", { name });
  const alpha = header("Alpha");
  const beta = header("Beta");
  expect(headingIcon(alpha)).toBe("data:image/png;base64,YWJj");
  expect(headingIcon(beta)).toMatch(/^data:image\/svg\+xml/);
  expect(alpha.getAttribute("aria-expanded")).toBe("true");
  expect(beta.getAttribute("aria-expanded")).toBe("true");

  await f.user.click(header("Show completed"));
  act(() => alpha.focus());
  await f.user.keyboard("{Enter}");
  expect(document.activeElement).toBe(alpha);
  expect(alpha.getAttribute("aria-expanded")).toBe("false");
  expect(taskRow("Investigate startup")).toBeNull();
  expect(taskRow("Improve navigation")).not.toBeNull();
  expect(taskRow("Plan my week")).not.toBeNull();

  await f.user.click(beta);
  expect(beta.getAttribute("aria-expanded")).toBe("false");
  expect(taskRow("Shipped")).toBeNull();
  expect(taskRow("Later")).toBeNull();
  expect(alpha.getAttribute("aria-expanded")).toBe("false");

  const workspace = f.root.workspaceNavigatorStore;
  act(() => workspace.show("sessions"));
  const sessionDisclosure = header("Collapse Alpha");
  expect(sessionDisclosure.getAttribute("aria-expanded")).toBe("true");
  expect(headingIcon(header("Alpha"))).toBe("data:image/png;base64,YWJj");
  await f.user.click(sessionDisclosure);
  act(() => workspace.show("todos"));
  expect(header("Alpha").getAttribute("aria-expanded")).toBe("false");
  expect(header("Beta").getAttribute("aria-expanded")).toBe("false");
  act(() => header("Alpha").focus());
  await f.user.keyboard(" ");
  expect(header("Alpha").getAttribute("aria-expanded")).toBe("true");
  expect(taskRow("Investigate startup")).not.toBeNull();
  expect(header("Beta").getAttribute("aria-expanded")).toBe("false");
  act(() => workspace.show("sessions"));
  expect(header("Expand Alpha")).toBeDefined();
  act(() => workspace.show("todos"));

  const saved = toSnapshot(f.store);
  await f.user.click(header("Beta"));
  expect(taskRow("Shipped")).toBeNull();
  await f.user.click(header("Show completed"));
  expect(taskRow("Shipped")).not.toBeNull();
  act(() => applySnapshot(f.store, saved));
  expect(header("Beta").getAttribute("aria-expanded")).toBe("false");
  expect(taskRow("Shipped")).toBeNull();
});

it("defaults to flat and toggles without losing lifecycle sections or project associations", async () => {
  using f = setup({ linked: true });
  const layout = screen.getByRole<HTMLSelectElement>("combobox", { name: "To-do list layout" });
  const groups = () =>
    Array.from(document.querySelectorAll("[data-todo-group]"), (group) => group.textContent);
  const row = (name: string) => screen.getByRole("button", { name });
  const projectIcons = (name: string) =>
    Array.from(row(name).querySelectorAll<HTMLElement>("[data-todo-project-icon]"));
  expect(layout.value).toBe("flat");
  expect(groups()).toEqual([]);
  await waitFor(() => expect(projectIcons("Shared work")).toHaveLength(2));
  const active = Array.from(document.querySelectorAll('[data-todo-section="Active"]')).sort(
    (a, b) => Number(a.getAttribute("aria-posinset")) - Number(b.getAttribute("aria-posinset")),
  );
  expect(
    active.map((row) =>
      row.querySelector('[data-slot="todo-conversation"]')?.getAttribute("aria-label"),
    ),
  ).toEqual([
    "No project from arbitrary source",
    "Plan my week",
    "Shared work",
    "Single project from a source",
    "Improve navigation",
  ]);
  expect(headingIcon(row("Investigate startup"))).toBe("data:image/png;base64,YWJj");
  expect(headingIcon(row("Improve navigation"))).toMatch(/^data:image\/svg\+xml/);
  await f.user.hover(projectIcons("Shared work")[1]!);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Beta");
  await f.user.unhover(projectIcons("Shared work")[1]!);
  act(() => row("Shared work").focus());
  expect((await screen.findByRole("tooltip")).textContent).toBe("Alpha, Beta");
  expect(projectIcons("No project from arbitrary source")).toHaveLength(0);

  await f.user.click(screen.getByRole("button", { name: "Show completed" }));
  await f.user.selectOptions(layout, "project");
  expect(f.setTodoListLayout.mock.calls[0]?.[0]).toBe("project");
  expect(groups()).toEqual(["Unassigned", "Alpha", "Beta", "Multiple projects"]);
  expect(projectIcons("Single project from a source")[0]?.dataset.todoProjectIcon).toBe("/alpha");
  expect(projectIcons("Shared work").map((icon) => icon.dataset.todoProjectIcon)).toEqual([
    "/alpha",
    "/beta",
  ]);
  expect(row("Later").closest('[data-todo-section="Snoozed"]')).not.toBeNull();
  expect(
    row("Investigate startup").closest('[data-todo-section="Needs attention"]'),
  ).not.toBeNull();
  expect(row("Shipped").closest('[data-todo-section="Done"]')).not.toBeNull();
  await f.user.hover(projectIcons("Single project from a source")[0]!);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Alpha");

  await f.user.click(screen.getByRole("button", { name: "Alpha" }));
  expect(screen.queryByRole("button", { name: "Single project from a source" })).toBeNull();
  expect(row("Shared work")).toBeDefined();

  await f.user.selectOptions(layout, "flat");
  expect(f.setTodoListLayout.mock.calls[1]?.[0]).toBe("flat");
  expect(groups()).toEqual([]);
  expect(row("Single project from a source")).toBeDefined();
});

function headingIcon(button: HTMLElement) {
  return button.querySelector('[data-slot="avatar"] img')?.getAttribute("src");
}

it("searches collapsed projects without overwriting disclosure and reveals only the selected task's project", async () => {
  using f = setup({ layout: "project" });
  const header = (name: string) => screen.getByRole("button", { name });
  await f.user.click(header("Alpha"));
  await f.user.click(header("Beta"));
  const search = screen.getByRole("searchbox", { name: "Search to-dos" });
  await f.user.type(search, "navigation");
  expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
  expect(header("Beta").getAttribute("aria-expanded")).toBe("true");
  expect(header("Improve navigation")).toBeDefined();
  await f.user.click(header("Beta"));
  expect(screen.queryByRole("button", { name: "Improve navigation" })).toBeNull();
  await f.user.clear(search);
  expect(header("Alpha").getAttribute("aria-expanded")).toBe("false");
  expect(header("Beta").getAttribute("aria-expanded")).toBe("false");

  const target = f.models.projects.find("/beta")!.todos.items[0]!;
  act(() => f.store.reveal(target));
  expect(header("Beta").getAttribute("aria-expanded")).toBe("true");
  expect(header(target.title)).toBeDefined();
  expect(f.history.archive).not.toHaveBeenCalled();
  expect(header("Alpha").getAttribute("aria-expanded")).toBe("false");
  expect(f.store.inspectedItemId).toBe(target.id);
  expect(f.store.focusedItems).toEqual([]);
});

it("keeps Project Chat scoped to its original list without aggregate headings", () => {
  using f = setup({ sessionId: projectChat, layout: "project" });
  expect(f.store.value).toBe(f.models.projects.find("/alpha")!.todos);
  expect(f.store.paneOpenCount).toBe(1);
  expect(screen.getByRole("button", { name: "Investigate startup" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Improve navigation" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Plan my week" })).toBeNull();
  expect(document.querySelector("[data-todo-group]")).toBeNull();
  expect(f.reconcile.mock.calls.map(([input]) => input.scope)).toEqual(["/alpha"]);
});

it("routes projected actions to the same original item and scope, including global actions", async () => {
  using f = setup();
  const alpha = f.models.projects.find("/alpha")!.todos.items[0]!;
  const beta = f.models.projects.find("/beta")!.todos.items[0]!;
  const global = f.models.cakeChatTodos.todos.items[0]!;
  await f.user.click(screen.getByRole("button", { name: "Investigate startup" }));
  // Focus stays in the chat that opened it, on the project's own item.
  expect(f.store.focusedItems[0]).toBe(alpha);
  const owner = f.root.cakeChatCollectionStore.registry.load(projectChat);
  expect(owner.todos.focusedItems).toEqual([]);
  expect(f.root.appShellStore.activeConversation?.sessionId).toBe(CAKE_CHAT_SESSION_ID);
  expect(document.querySelectorAll(`[data-todo-id="${alpha.id}"]`)).toHaveLength(1);
  await f.user.click(screen.getByRole("button", { name: "Mark done: Improve navigation" }));
  expect(f.mutateUser.mock.calls.at(-1)![0]).toEqual({
    scope: "/beta",
    mutation: { _tag: "SetState", id: beta.id, expectedRevision: 3, state: "done" },
  });
  await f.user.click(screen.getByRole("button", { name: "Mark done: Plan my week" }));
  expect(f.mutateUser.mock.calls.at(-1)![0].scope).toBe(CAKE_CHAT_TODO_SCOPE);
  await act(async () => {
    await f.store.snooze(beta, "2099-01-01T00:00:00.000Z");
  });
  expect(f.mutateUser.mock.calls.at(-1)![0]).toMatchObject({
    scope: "/beta",
    mutation: { _tag: "Snooze", id: beta.id },
  });
  const later = f.models.projects.find("/beta")!.todos.items[1]!;
  await act(async () => {
    await f.store.unsnooze(later);
  });
  expect(f.mutateUser.mock.calls.at(-1)![0]).toMatchObject({
    scope: "/beta",
    mutation: { _tag: "Unsnooze", id: later.id },
  });
  await act(async () => {
    await f.store.dismissAttention(alpha);
  });
  expect(f.mutateUser.mock.calls.at(-1)![0]).toMatchObject({
    scope: "/alpha",
    mutation: { _tag: "SetAttention", id: alpha.id, needsAttention: false },
  });
  await act(async () => {
    await f.store.activateAttention(alpha);
  });
  expect(f.activateAttention.mock.calls[0]![0]).toEqual({
    scope: "/alpha",
    id: alpha.id,
    expectedRevision: 3,
  });
  await f.user.click(
    screen.getByRole("button", { name: "Attach to-do as context: Investigate startup" }),
  );
  await act(async () => {
    await f.root.navigationStore.openGlobalChat();
  });
  expect(f.session.conversationSessionStore.chatStore.attachments).toEqual([]);
  expect(owner.conversationSessionStore.chatStore.attachments).toEqual([
    expect.objectContaining({ replyTodo: { sessionId: projectChat, id: alpha.id } }),
  ]);
  expect(f.store.attentionItems).toEqual([]);
  expect(f.store.value!.items[0]).toBe(global);
  // Authoritative edits to the original list appear in both views, without copying or local writes.
  f.archived.set("/beta", [{ ...beta, title: "Navigation delivered", state: "done", revision: 4 }]);
  act(() =>
    applySnapshot(f.models.projects.find("/beta")!, {
      ...projectRecord({ path: "/beta", name: "Beta" }),
      todos: {
        ...emptyProjectTodos(),
        items: [],
        archiveRevision: "beta-v2",
      },
    }),
  );
  expect(screen.queryByRole("button", { name: "Improve navigation" })).toBeNull();
  await f.user.click(screen.getByRole("button", { name: "Show completed" }));
  const done = within(screen.getByRole("list", { name: "To-dos" }));
  await f.user.click(done.getByRole("button", { name: "Reopen: Navigation delivered" }));
  expect(f.mutateUser.mock.calls.at(-1)![0]).toEqual({
    scope: "/beta",
    mutation: { _tag: "SetState", id: beta.id, expectedRevision: 4, state: "open" },
  });
});

it("opens to-do links where a click on the to-do would, open or done, and says when one is gone", async () => {
  using f = setup();
  const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const { navigationStore, appShellStore, cakeChatCollectionStore } = f.root;
  const opened = () => appShellStore.activeConversation?.sessionId;

  // Cake Chat shows every list, so its reader stays there.
  for (const [index, title] of [
    [2, "Improve navigation"],
    [3, "Plan my week"],
    [4, "Shipped"],
  ] as const) {
    await act(() => navigationStore.openTodoLink(id(index)));
    expect(opened()).toBe(CAKE_CHAT_SESSION_ID);
    await waitFor(() => expect(f.store.focusedItems.map((item) => item.title)).toEqual([title]));
  }

  await act(async () => {
    await expect(navigationStore.openTodoLink(id(99))).rejects.toThrow(
      "This to-do no longer exists.",
    );
  });
  expect(f.store.focusedItems.map((item) => item.title)).toEqual(["Shipped"]);

  // Another conversation goes to the chat that owns the to-do.
  const projectTodos = cakeChatCollectionStore.registry.load(projectChat).todos;
  act(() => navigationStore.selectProjectSession("alpha-session"));
  await act(() => navigationStore.openTodoLink(id(1)));
  expect(opened()).toBe(projectChat);
  expect(projectTodos.focusedItems.map((item) => item.title)).toEqual(["Investigate startup"]);
  await act(() => navigationStore.openTodoLink(id(3)));
  expect(opened()).toBe(CAKE_CHAT_SESSION_ID);
  expect(f.store.focusedItems.map((item) => item.title)).toEqual(["Plan my week"]);

  // A list that cannot be read may hold it.
  f.history.lookup.mockRejectedValueOnce(new Error("The archive is locked"));
  await act(async () => {
    await expect(navigationStore.openTodoLink(id(99))).rejects.toThrow("The archive is locked");
  });
});
