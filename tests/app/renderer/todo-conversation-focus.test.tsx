/** @vitest-environment jsdom */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  emptyProjectTodos,
  type ProjectTodo,
  type ProjectTodos,
  type ProjectTodoUserMutation,
} from "../../../src/contracts/projects/project-todos";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { ProjectTodosPanel } from "../../../src/renderer/components/project-todos-panel";
import { ProjectTodoSelectionBar } from "../../../src/renderer/components/project-todo-selection-bar";
import { applyPartUpdate } from "../../../src/renderer/reducers/SessionPartReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { activeProjection, todoArchive } from "./fixtures/todo-archive";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { settleListLayout } from "./settle-list-layout";

const a = "00000000-0000-4000-8000-000000000011";
const b = "00000000-0000-4000-8000-000000000012";
const headingAction = (global: boolean) => `${global ? "Show in To-do" : "Focus to-do"}: Task A`;
const todo = (id: string, title: string): ProjectTodo => ({
  id,
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});
const user = (id: string, taskTodoId?: string | null): Extract<UiPart, { kind: "text" }> => ({
  id,
  entryId: id,
  kind: "text",
  role: "user",
  text: id,
  status: "complete",
  ...(taskTodoId === undefined ? { taskAttributionPending: true } : { taskTodoId }),
});
const image = (id: string): UiPart => ({
  id,
  kind: "attachment",
  name: `${id}.png`,
  attachmentKind: "image",
  mediaType: "image/png",
  data: "cGl4ZWxz",
});
const answer = (id: string): Extract<UiPart, { kind: "text" }> => ({
  id,
  kind: "text",
  role: "assistant",
  text: id,
  status: "complete",
});

for (const global of [false, true]) {
  it(`resolves a mounted archived heading without a Scroll Navigator stop (${global ? "Cake Chat" : "Project Chat"})`, async () => {
    const sessionId = global ? CAKE_CHAT_SESSION_ID : "project-chat:" + "a".repeat(64);
    const closed = { ...todo(a, "Task A"), state: "done" as const };
    const todos = activeProjection({ ...emptyProjectTodos(), items: [closed] });
    const history = todoArchive(() => [closed]);
    const lookup = Promise.withResolvers<ProjectTodo[]>();
    history.lookup.mockReturnValueOnce(lookup.promise);
    using fixture = createRendererStoreFixture({
      projects: [{ ...projectRecord({ path: "/cake" }), todos }],
      client: { projectTodos: history },
    });
    if (global)
      applySnapshot(fixture.models.cakeChatTodos, {
        todos: { ...emptyProjectTodos(), items: [todo(a, "Task A")] },
      });
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId, title: "Chat", ...(global ? {} : { projectPath: "/cake" }) }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
    applyPartUpdate(
      session.model.parts,
      { ...user("1", global ? null : a), topicTitle: "Label wording" },
      sessionId,
    );
    if (global)
      applyPartUpdate(session.model.parts, { ...user("2", a), topicTitle: null }, sessionId);
    const view = render(
      <StoreProvider store={fixture.root}>
        <ChatTranscript
          store={session.conversationSessionStore.chatStore}
          behavior={{ todos: session.todos }}
        />
      </StoreProvider>,
    );
    try {
      await settleListLayout();
      if (global) {
        // The attributed follow-up is folded away; only the topic heading can
        // request the archived task, not an adjacent message's rail.
        await userEvent.setup().click(screen.getByRole("button", { name: "Task A" }));
        expect(screen.queryByText("2")).toBeNull();
        act(() => applySnapshot(fixture.models.cakeChatTodos, { todos }));
        await settleListLayout();
      }
      expect(view.container.querySelector("[data-scroll-navigator-mark]")).toBeNull();
      expect(screen.getByRole("heading", { name: "Label wording" })).toBeDefined();
      expect(screen.queryByRole("button", { name: "Make to-do" })).toBeNull();
      expect(history.lookup.mock.calls.map(([input]) => input)).toEqual([
        { scope: session.todos.source?.scope, ids: [a] },
      ]);
      lookup.resolve([closed]);
      expect(await screen.findByRole("button", { name: headingAction(global) })).toBeDefined();
      expect(screen.getAllByRole("heading", { name: "Label wording" })).toHaveLength(1);
      expect(screen.getByRole("button", { name: "Reopen: Task A" })).toBeDefined();
      expect(history.archive).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it(`switches and clears task focus without changing messages or context (${global ? "Cake Chat" : "Project Chat"})`, async () => {
    const sessionId = global ? CAKE_CHAT_SESSION_ID : "project-chat:" + "a".repeat(64);
    let todos: ProjectTodos = {
      ...emptyProjectTodos(),
      items: [todo(a, "Task A"), todo(b, "Task B")],
    };
    const mutations: ProjectTodoUserMutation[] = [];
    const history = todoArchive(() => todos.items);
    const project = () => ({ ...projectRecord({ path: "/cake" }), todos: activeProjection(todos) });
    const parts = [
      user("casual", null),
      answer("casual-answer"),
      user("a1", a),
      image("a1-shot"),
      answer("a1-answer"),
      user("b1", b),
      image("b1-shot"),
      image("b1-detail"),
      answer("b1-answer"),
      user("a2", a),
      answer("a2-answer"),
    ];
    using fixture = createRendererStoreFixture({
      projects: [global ? projectRecord({ path: "/cake" }) : project()],
      client: {
        projectTodos: {
          ...history,
          focus: async ({ id }) => ({
            ranges: parts.flatMap((part, index) =>
              part.kind === "text" && part.taskTodoId === id
                ? [{ position: { sessionId, entryId: index + 1, timestamp: index }, parts: [part] }]
                : [],
            ),
            before: null,
            linkedRefs: [],
          }),
          mutateUser: async ({ mutation }) => {
            mutations.push(mutation);
            throw new Error("View focus must not mutate to-dos");
          },
        },
      },
    });
    function publish() {
      if (global) applySnapshot(fixture.models.cakeChatTodos, { todos: activeProjection(todos) });
      else applySnapshot(fixture.models.projects, { projects: [project()] });
    }
    publish();
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId, title: "Chat", ...(global ? {} : { projectPath: "/cake" }) }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
    const store = session.todos;
    parts.forEach((part) => applyPartUpdate(session.model.parts, part, sessionId));
    store.open();
    const view = render(
      <StoreProvider store={fixture.root}>
        <ProjectTodoSelectionBar todos={store} />
        <section aria-label="Test transcript">
          <ChatTranscript
            store={session.conversationSessionStore.chatStore}
            behavior={{ todos: store }}
          />
        </section>
        <aside aria-label="To-do">
          <ProjectTodosPanel store={store} />
        </aside>
      </StoreProvider>,
    );
    try {
      const u = userEvent.setup();
      const transcript = within(screen.getByRole("region", { name: "Test transcript" }));
      const panel = within(screen.getByRole("complementary", { name: "To-do" }));
      const headingA = () => transcript.getAllByRole("button", { name: "Task A" });
      const headingB = () => transcript.getAllByRole("button", { name: "Task B" })[0]!;
      // Leaving shared Focus remounts the local virtual list. Rows exist before
      // its first layout completes, but the virtualizer still blocks clicks.
      const clickHeadingA = async () => {
        const heading = await waitFor(() => {
          const button = headingA()[0]!;
          expect(getComputedStyle(button).pointerEvents).not.toBe("none");
          return button;
        });
        await u.click(heading);
      };
      const expanded = () =>
        [...headingA(), headingB()].map((h) => h.getAttribute("aria-expanded"));
      await settleListLayout();
      expect(expanded()).toEqual(["true", "true", "true"]);
      expect(transcript.getByRole("img", { name: "a1-shot.png" })).toBeDefined();
      await u.click(transcript.getByRole("button", { name: "Collapse image: a1-shot.png" }));
      expect(transcript.queryByRole("img", { name: "a1-shot.png" })).toBeNull();
      const navigation = transcript.getAllByRole("button", { name: headingAction(global) })[0]!;
      if (global) {
        act(() => store.setQuery("not a matching task"));
        await u.click(navigation);
        expect(store.query).toBe("");
        expect(store.focusedItems).toEqual([]);
      } else {
        await u.click(navigation);
        expect(store.focusedItems.map((item) => item.id)).toEqual([a]);
        await u.click(panel.getByRole("button", { name: "Task A", pressed: true }));
        expect(store.focusedItems).toEqual([]);
        expect(transcript.getByText("casual-answer")).toBeDefined();
      }
      await clickHeadingA();
      expect(expanded()).toEqual(["false", "true", "true"]);
      await u.click(panel.getByRole("button", { name: "Task B" }));
      expect(await transcript.findByText("b1")).toBeDefined();
      expect(transcript.queryByText("a1")).toBeNull();
      expect(transcript.queryByText("casual-answer")).toBeNull();
      expect(transcript.queryByText("b1-answer")).toBeNull();
      expect(transcript.queryByRole("img", { name: "b1-shot.png" })).toBeNull();
      await u.click(panel.getByRole("button", { name: "Task A" }));
      // The selection bar alone titles focus: no duplicate heading or status row.
      await transcript.findByText("a1");
      expect(transcript.queryByRole("button", { name: headingAction(global) })).toBeNull();
      expect(transcript.queryByText("Task A")).toBeNull();
      expect(view.container.querySelector('[data-slot="task-section-label"]')).toBeNull();
      expect(transcript.queryByRole("button", { name: "Task A" })).toBeNull();
      expect(transcript.queryByRole("button", { name: "Task B" })).toBeNull();
      expect(transcript.queryByText("b1")).toBeNull();
      expect(transcript.queryByText("a1-answer")).toBeNull();
      expect(store.focusedItems.map((item) => item.id)).toEqual([a]);
      const header = view.container.querySelector('[data-slot="selection-bar"]')!;
      expect(header.textContent).toContain("To-do:Task A");
      expect(within(header as HTMLElement).getByRole("img", { name: "Open" })).toBeDefined();
      expect(header.querySelector("svg")).not.toBeNull();
      expect(
        Array.from(view.container.querySelectorAll("[data-transcript-anchor-id]")).map((row) =>
          row.getAttribute("data-transcript-anchor-id"),
        ),
      ).toEqual(["a1", "a2"]);
      // Repeated sections become one expanded conversation, even if an earlier
      // occurrence was folded before focus. No minimize or collapse controls remain.
      expect(view.container.querySelector('[data-slot="task-section-disclosure"]')).toBeNull();
      expect(transcript.queryByRole("button", { name: "Task A" })).toBeNull();
      expect(transcript.getByText("a1")).toBeDefined();
      expect(transcript.getByText("a2")).toBeDefined();
      // Neither direct navigation nor late untagged input can bypass focus.
      act(() =>
        session.conversationSessionStore.chatStore.transcriptInteraction.navigateToMessage(
          "b1-answer",
        ),
      );
      expect(transcript.queryByText("b1-answer")).toBeNull();
      act(() => {
        applyPartUpdate(session.model.parts, user("pending"), sessionId);
        applyPartUpdate(session.model.parts, answer("pending-answer"), sessionId);
      });
      expect(transcript.queryByText("pending")).toBeNull();
      expect(transcript.queryByText("pending-answer")).toBeNull();
      act(() => applyPartUpdate(session.model.parts, user("pending", b), sessionId));
      expect(transcript.queryByText("pending")).toBeNull();
      // The visible X is keyboard-accessible and restores the normal transcript.
      const clear = screen.getByRole("button", { name: "All messages" });
      clear.focus();
      await u.keyboard("{Enter}");
      expect(screen.queryByText("To-do:")).toBeNull();
      expect(transcript.getByText("pending-answer")).toBeDefined();
      expect(transcript.getByText("casual-answer")).toBeDefined();
      expect(transcript.getByText("b1-answer")).toBeDefined();
      expect(store.focusedItems).toEqual([]);
      expect(store.transcriptFocusRequest).toBeUndefined();
      expect(expanded()).toEqual(["true", "true", "true"]);
      // Normal mode still supports independent collapsing after leaving focus.
      await clickHeadingA();
      expect(transcript.queryByText("a1-answer")).toBeNull();
      expect(transcript.getByText("a2-answer")).toBeDefined();
      await clickHeadingA();
      // The manual image choice survives filtering and clearing.
      await u.click(transcript.getByRole("button", { name: "Expand image: a1-shot.png" }));
      expect(transcript.getByRole("img", { name: "a1-shot.png" })).toBeDefined();

      // Focus survives lifecycle/attention changes; only removal invalidates it.
      await u.click(panel.getByRole("button", { name: "Task A" }));
      for (const changes of [
        { state: "done" as const },
        { state: "open" as const, snoozedUntil: "2099-01-01T00:00:00Z", needsAttention: true },
      ]) {
        act(() => {
          todos = {
            ...todos,
            items: todos.items.map((item) => (item.id === a ? { ...item, ...changes } : item)),
          };
          publish();
        });
        expect(
          store.focusedItems.map((item) => item.id),
          `Focus while ${changes.state}`,
        ).toEqual([a]);
        await waitFor(() => expect(store.focusedItems[0]?.state).toBe(changes.state));
        if (changes.state === "done") {
          expect(history.lookup.mock.calls.at(-1)?.[0].ids).toEqual([a]);
          expect(history.archive).not.toHaveBeenCalled();
          expect(panel.getByRole("button", { name: "Reopen: Task A" })).toBeDefined();
        }
        // The removed heading's status lives on the selection bar.
        const bar = view.container.querySelector<HTMLElement>('[data-slot="selection-bar"]')!;
        expect(
          within(bar).getByRole("img", { name: changes.state === "done" ? "Done" : "Open" }),
        ).toBeDefined();
        expect(transcript.queryByRole("button", { name: headingAction(global) })).toBeNull();
        expect(transcript.queryByRole("button", { name: "Task A" })).toBeNull();
        expect(transcript.queryByRole("button", { name: "Task B" })).toBeNull();
      }
      act(() => {
        todos = { ...todos, items: todos.items.filter((item) => item.id !== a) };
        publish();
      });
      expect(store.focusedItems).toEqual([]);
      expect(transcript.getByText("a1-answer")).toBeDefined();
      expect(transcript.getByText("b1-answer")).toBeDefined();
      expect(session.model.uiParts.map((part) => part.id)).toEqual([
        ...parts.map((part) => part.id),
        "pending",
        "pending-answer",
      ]);
      expect(mutations).toEqual([]);
    } finally {
      view.unmount();
    }
  });
}

it("keeps descriptions collapsed and suppresses description popups when entering Focus", async () => {
  const description =
    "Find the startup bottleneck across project hydration and renderer snapshot initialization, then validate the fix with an isolated regression test and latency trace.";
  using fixture = createRendererStoreFixture();
  applySnapshot(fixture.models.cakeChatTodos, {
    todos: {
      ...emptyProjectTodos(),
      items: [todo(b, "Task B"), { ...todo(a, "Task A"), description }],
    },
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  [user("a1", a), answer("a1-answer")].forEach((part) =>
    applyPartUpdate(session.model.parts, part, session.sessionId),
  );
  session.todos.open();
  const view = render(
    <StoreProvider store={fixture.root}>
      <ProjectTodoSelectionBar todos={session.todos} />
      <section aria-label="Transcript">
        <ChatTranscript
          store={session.conversationSessionStore.chatStore}
          behavior={{ todos: session.todos }}
        />
      </section>
      <aside aria-label="To-do">
        <ProjectTodosPanel store={session.todos} />
      </aside>
    </StoreProvider>,
  );
  const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 450)));
  // user-event clicks at (0, 0): the pointer then rests there while rows move.
  const pointAt = (target: Element, clientX: number) =>
    act(() => {
      target.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, clientX }));
      target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX }));
    });
  try {
    const u = userEvent.setup();
    const panel = within(screen.getByRole("complementary", { name: "To-do" }));
    const row = () => panel.getByRole("button", { name: "Task A" });
    const details = () => panel.getByRole("button", { name: "Details: Task A" });
    const header = () => view.container.querySelector('[data-slot="selection-bar"]');
    await settleListLayout();
    expect(panel.getByText(description)).toBeDefined();
    for (const entry of ["mouse", "Enter"]) {
      if (entry === "mouse") await u.click(row());
      else {
        row().focus();
        await u.keyboard("{Enter}");
      }
      expect(row().getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(row());
      expect(header()?.textContent).toContain("To-do:Task A");
      expect(screen.getAllByText("Task A")).toHaveLength(2);
      expect(details().getAttribute("aria-expanded")).toBe("false");
      await u.hover(row());
      pointAt(row(), 24);
      await wait();
      expect(screen.queryByRole("tooltip", { name: description })).toBeNull();
      await u.click(screen.getByRole("button", { name: "All messages" }));
      expect(header()).toBeNull();
    }
  } finally {
    view.unmount();
  }
});

for (const entry of ["pointer", "Space"] as const) {
  it(`opens via ${entry}, reveals the latest task message once and safely ignores missing messages`, async () => {
    using fixture = createRendererStoreFixture();
    applySnapshot(fixture.models.cakeChatTodos, {
      todos: { ...emptyProjectTodos(), items: [todo(a, "Task A"), todo(b, "Task B")] },
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
    const chat = session.conversationSessionStore.chatStore;
    [
      user("a-first", a),
      answer("a-first-answer"),
      user("a-last", a),
      answer("a-last-answer"),
      user("casual-tail", null),
    ].forEach((part) => applyPartUpdate(session.model.parts, part, session.sessionId));
    session.todos.open();
    const view = render(
      <StoreProvider store={fixture.root}>
        <section aria-label="Transcript">
          <ChatTranscript store={chat} behavior={{ todos: session.todos }} />
        </section>
        <aside aria-label="To-do">
          <ProjectTodosPanel store={session.todos} />
        </aside>
      </StoreProvider>,
    );
    try {
      const u = userEvent.setup();
      const transcript = within(screen.getByRole("region", { name: "Transcript" }));
      const panel = within(screen.getByRole("complementary", { name: "To-do" }));
      const selected = () =>
        view.container
          .querySelector('[aria-current="true"]')
          ?.getAttribute("data-transcript-anchor-id");
      await settleListLayout();
      const open = () => panel.getByRole("button", { name: "Task A" });
      if (entry === "pointer") await u.click(open());
      else {
        open().focus();
        await u.keyboard(" ");
      }
      expect(selected()).toBe("a-last");
      expect(panel.getByRole("button", { name: "Task A" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      await u.click(open());
      expect(session.todos.focusedItemIds).toEqual([]);
      expect(transcript.getByText("casual-tail")).toBeDefined();
      await u.click(open());
      expect(session.todos.focusedItemIds).toEqual([a]);
      await u.click(panel.getByRole("button", { name: "All messages: Task A" }));
      expect(session.todos.focusedItems).toEqual([]);
      expect(session.todos.transcriptFocusRequest).toBeUndefined();
      expect(panel.getByRole("button", { name: "Task A" }).getAttribute("aria-pressed")).toBe(
        "false",
      );
      expect(transcript.getByText("casual-tail")).toBeDefined();
      await u.click(open());
      expect(session.todos.focusedItemIds).toEqual([a]);
      // Attribution/streaming updates must not turn view focus into a live follower.
      act(() => {
        applyPartUpdate(session.model.parts, user("a-new", a), session.sessionId);
        applyPartUpdate(session.model.parts, answer("a-new-answer"), session.sessionId);
      });
      expect(selected()).toBe("a-last");
      await u.click(panel.getByRole("button", { name: "Task B" }));
      expect(selected()).toBeUndefined();
      expect(transcript.getByRole("status").textContent).toBe("No messages tagged to this to-do.");
      expect(transcript.queryByText("casual-tail")).toBeNull();
      expect(panel.getByRole("button", { name: "Task B" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      // A no-match request is consumed, not replayed when a matching message arrives.
      act(() => applyPartUpdate(session.model.parts, user("b-later", b), session.sessionId));
      expect(selected()).toBeUndefined();
    } finally {
      view.unmount();
    }
  });
}

it("filters exact message associations inside grouped history without session or text inference", async () => {
  using fixture = createRendererStoreFixture();
  applySnapshot(fixture.models.cakeChatTodos, {
    todos: {
      ...emptyProjectTodos(),
      items: [
        {
          ...todo(a, "Task A"),
          associations: [
            { kind: "session", sessionId: "source", title: "Source" },
            {
              kind: "source",
              ref: `cake://session/${CAKE_CHAT_SESSION_ID}?message=exact`,
              title: "Exact",
            },
          ],
        },
      ],
    },
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const parts: UiPart[] = [
    { ...answer("exact"), entryId: "exact", originalHistory: true },
    { ...answer("untagged-history"), originalHistory: true },
    { ...user("Task A", null), agentSource: { title: "Source", href: "cake://session/source" } },
    user("tagged", a),
    answer("untagged-answer"),
  ];
  parts.forEach((part) => applyPartUpdate(session.model.parts, part, session.sessionId));
  const view = render(
    <ChatTranscript
      store={session.conversationSessionStore.chatStore}
      behavior={{ todos: session.todos }}
    />,
  );
  try {
    act(() => session.todos.openConversation(session.todos.value!.items[0]!));
    expect(screen.getByText("tagged")).toBeDefined();
    expect(screen.queryByText("untagged-answer")).toBeNull();
    expect(screen.queryByText("Source")).toBeNull();
    expect(screen.queryByText("Original history")).toBeNull();
    expect(screen.getByText("exact")).toBeDefined();
    expect(screen.queryByText("untagged-history")).toBeNull();
    act(() => session.todos.clearFocus());
    expect(screen.getByText("untagged-answer")).toBeDefined();
    expect(screen.getByText("untagged-history")).toBeDefined();
    expect(session.model.uiParts.map((part) => part.id)).toEqual(parts.map((part) => part.id));
  } finally {
    view.unmount();
  }
});

it("interrupts source rows without changing the discussion or borrowing pane selection", async () => {
  const sourceA = "20000000-0000-4000-8000-000000000011";
  const sourceB = "20000000-0000-4000-8000-000000000012";
  using fixture = createRendererStoreFixture();
  applySnapshot(fixture.models.cakeChatTodos, {
    todos: {
      ...emptyProjectTodos(),
      items: [
        {
          ...todo(a, "Task A"),
          associations: [{ kind: "session", sessionId: sourceA, title: "Source A" }],
        },
        {
          ...todo(b, "Task B"),
          associations: [{ kind: "session", sessionId: sourceB, title: "Source B" }],
        },
      ],
    },
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const report: UiPart = {
    id: "b-report",
    entryId: "b-report",
    kind: "text",
    role: "user",
    text: "B findings",
    status: "complete",
    crossSession: {
      version: 1,
      messageId: "10000000-0000-4000-8000-000000000001",
      threadId: "10000000-0000-4000-8000-000000000001",
      sequence: 1,
      expectsResponse: false,
      sender: { sessionId: sourceB, title: "Source B", kind: "project-session" },
    },
  };
  const parts: UiPart[] = [
    user("a-discussion", a),
    answer("a-answer"),
    report,
    {
      id: "b-card",
      kind: "tool",
      name: "cake",
      input: "",
      state: "success",
      messageReference: `cake://session/${sourceB}?message=original`,
    },
    {
      id: "unknown-report",
      kind: "text",
      role: "assistant",
      text: "Unassigned findings",
      status: "complete",
      agentSource: { title: "Unknown source", href: "cake://session/untracked" },
    },
    answer("a-continuation"),
    {
      id: "matching-report",
      kind: "text",
      role: "assistant",
      text: "A findings",
      status: "complete",
      agentSource: { title: "Source A", href: `cake://session/${sourceA}` },
    },
    answer("a-after-matching"),
  ];
  parts.forEach((part) => applyPartUpdate(session.model.parts, part, CAKE_CHAT_SESSION_ID));
  const view = render(
    <StoreProvider store={fixture.root}>
      <ChatTranscript
        store={session.conversationSessionStore.chatStore}
        behavior={{ todos: session.todos }}
      />
    </StoreProvider>,
  );
  try {
    const u = userEvent.setup();
    const row = (id: string) =>
      view.container.querySelector(`[data-transcript-anchor-id="${id}"]`)!;
    const attributedTodo = (id: string) => row(id).getAttribute("data-task-todo-id");
    const heading = (id: string) =>
      view.container.querySelector(`[data-transcript-section-anchor-id="${id}"]`)!;
    // Rows are absolutely placed; read them in their laid-out order.
    const headings = () =>
      screen
        .getAllByRole("button", { name: /^Task [AB]$/ })
        .sort(
          (a, b) =>
            Number(
              a.closest<HTMLElement>("[data-transcript-item-index]")?.dataset.transcriptItemIndex,
            ) -
            Number(
              b.closest<HTMLElement>("[data-transcript-item-index]")?.dataset.transcriptItemIndex,
            ),
        );
    await settleListLayout();
    expect(session.todos.focusedItems).toEqual([]);
    expect(headings().map((h) => h.getAttribute("aria-label"))).toEqual([
      "Task A",
      "Task B",
      "Task A",
    ]);
    expect(attributedTodo("b-report")).toBe(b);
    expect(heading("b-report").textContent).toContain("Task B");
    expect(heading("b-report").textContent).not.toContain("Task A");
    expect(attributedTodo("b-card")).toBe(b);
    expect(attributedTodo("unknown-report")).toBeNull();
    expect(attributedTodo("a-continuation")).toBe(a);
    expect(heading("a-continuation").textContent).toContain("Task A");
    expect(attributedTodo("matching-report")).toBe(a);
    expect(attributedTodo("a-after-matching")).toBe(a);

    // A collapsed unrelated to-do row never joins the surrounding A section.
    await u.click(screen.getByRole("button", { name: "Task B" }));
    expect(attributedTodo("b-report")).toBeNull();
    expect(view.container.querySelector('[data-transcript-anchor-id="b-card"]')).toBeNull();
    expect(screen.getByText("a-continuation")).toBeDefined();
    expect(attributedTodo("a-continuation")).toBe(a);
    await u.click(headings().find((heading) => heading.getAttribute("aria-label") === "Task A")!);
    expect(screen.queryByText("a-answer")).toBeNull();
    expect(screen.getByText("a-after-matching")).toBeDefined();
    expect(screen.getByText("Unknown source")).toBeDefined();
    await u.click(screen.getByRole("button", { name: "Task B" }));
    expect(attributedTodo("b-card")).toBe(b);
    expect(session.todos.focusedItems).toEqual([]);
    expect(session.model.uiParts.map((part) => part.id)).toEqual(parts.map((part) => part.id));
  } finally {
    view.unmount();
  }
});

it("keeps ordinary Project Sessions outside to-do folding", () => {
  using fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/cake" }),
        todos: {
          ...emptyProjectTodos(),
          selectedId: a,
          items: [todo(a, "Task A"), todo(b, "Task B")],
        },
      },
    ],
    sessions: [sessionSummary({ sessionId: "ordinary", projectPath: "/cake" })],
  });
  const permanentId = "project-chat:" + "a".repeat(64);
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: permanentId, title: "Project Chat", projectPath: "/cake" }],
  });
  const todos = fixture.root.cakeChatCollectionStore.registry.load(permanentId).todos;
  todos.open();
  const ordinary = fixture.root.sessionRegistry.load("ordinary", "/cake");
  [user("b", b), answer("ordinary answer")].forEach((part) =>
    applyPartUpdate(ordinary.model.parts, part, "ordinary"),
  );
  const view = render(
    <ChatTranscript store={ordinary.conversationSessionStore.chatStore} behavior={{ todos }} />,
  );
  try {
    expect(screen.getByText("ordinary answer")).toBeDefined();
    expect(view.container.querySelector('[data-slot="task-section-label"]')).toBeNull();
  } finally {
    view.unmount();
  }
});
