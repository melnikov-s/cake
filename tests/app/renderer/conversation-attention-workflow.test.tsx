/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applyProjectCatalogUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import type { AttentionActivation } from "../../../src/contracts/projects/attention-activation";
import { ManagedRuntime } from "effect";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

function expandAttention() {
  const trigger = screen.getByRole("button", { name: /^Needs attention, \d+ to-dos/ });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
}

const item: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000011",
  title: "Choose shortcut",
  description: "Findings ready",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  needsAttention: true,
  attentionReason: "Which shortcut should open Quick switcher?",
};
const chat = `project-chat:${"a".repeat(64)}`;

it("reveals only new queue members, not hydration, edits, reorder or switching projects", () => {
  const second = { ...item, id: "00000000-0000-4000-8000-000000000012", title: "Second" };
  const third = { ...item, id: "00000000-0000-4000-8000-000000000013", title: "Third" };
  const project = (items: ProjectTodo[]) => ({
    ...projectRecord({ path: "/cake" }),
    todos: { ...emptyProjectTodos(), items },
  });
  const other = { ...project([item]), path: "/other" };
  const otherChat = `project-chat:${"b".repeat(64)}`;
  using fixture = createRendererStoreFixture({
    projects: [project([item, second, { ...third, needsAttention: false }]), other],
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: chat, title: "Project Chat", projectPath: "/cake" },
      { sessionId: otherChat, title: "Other", projectPath: "/other" },
    ],
  });
  const header = (id: string) => (
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={fixture.root.cakeChatCollectionStore.registry.load(id)} />
    </StoreProvider>
  );
  const view = render(header(chat));
  const publish = (items: ProjectTodo[]) =>
    act(() => applySnapshot(fixture.models.projects, { projects: [project(items), other] }));
  const trigger = () => screen.getByRole("button", { name: /^Needs attention, \d+ to-dos/ });
  expandAttention();
  fireEvent.click(trigger());
  publish([second, { ...item, attentionReason: "Edited" }, { ...third, needsAttention: false }]);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  // Same count: an existing ordinary task replaces one pending request.
  publish([second, third]);
  expect(screen.getByRole("button", { name: "Open attention: Third" })).toBeTruthy();
  fireEvent.click(trigger());
  publish([{ ...third, title: "Renamed" }, second]);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  const region = () => screen.queryByRole("region", { name: "Needs attention" });
  const direct = (title: string) => {
    const strip = screen.getByRole("button", { name: `Open attention: ${title}` });
    expect(strip.hasAttribute("aria-expanded")).toBe(false);
    expect(region()).toBeNull();
  };
  publish([third]);
  direct("Third");
  publish([third, second]);
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  // The open list closes at one item, and one new arrival never opens it.
  publish([second]);
  direct("Second");
  publish([]);
  publish([third]);
  direct("Third");
  publish([third, second]);
  expect(region()).toBeTruthy();
  view.rerender(header(otherChat));
  direct(item.title);
  view.rerender(header(chat));
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

it("shows the next-action slot only for a live pick, without changing the attention queue", () => {
  const recommended: ProjectTodo = {
    id: "00000000-0000-4000-8000-000000000012",
    title: "Verify the release",
    description: "Check the packaged application.",
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  };
  const recommendation = { id: recommended.id, reason: "It unblocks shipping." };
  const project = projectRecord({ path: "/cake" });
  const other = {
    ...projectRecord({ path: "/other" }),
    todos: { ...emptyProjectTodos(), items: [recommended] },
  };
  using fixture = createRendererStoreFixture({ projects: [project, other] });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  const { container } = render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={session} />
    </StoreProvider>,
  );
  // No pick leaves no row, placeholder or empty strip behind.
  const expectNoRow = () => {
    expect(screen.queryByText("Recommended next")).toBeNull();
    expect(container.childNodes).toHaveLength(0);
  };
  let revision = 1;
  const publish = (items: ProjectTodo[], picked?: typeof recommendation) =>
    act(() =>
      applyProjectCatalogUpdate(fixture.models.projects, {
        _tag: "Event",
        revision: revision++,
        event: {
          _tag: "Replaced",
          projects: [
            {
              ...project,
              todos: { ...emptyProjectTodos(), items },
              ...(picked ? { todoRecommendation: picked } : null),
            },
            other,
          ],
        },
      }),
    );
  const pick = () => screen.queryByRole("button", { name: "Recommended next: Verify the release" });
  expectNoRow();
  publish([recommended]);
  expectNoRow();

  publish([recommended], recommendation);
  expect(pick()).toBeTruthy();
  expect(screen.getByText(recommendation.reason)).toBeTruthy();
  expect(session.todos.attentionItems).toHaveLength(0);

  publish([recommended, item], recommendation);
  expect(pick()).toBeNull();
  expect(screen.getByRole("button", { name: "Open attention: Choose shortcut" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  publish([recommended, { ...item, needsAttention: false }], recommendation);
  expect(pick()).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open attention:/ })).toBeNull();

  // Defensive projection: accept only live items from the owning project.
  for (const items of [
    [{ ...recommended, state: "done" as const }],
    [{ ...recommended, snoozedUntil: "2030-01-01T00:00:00.000Z" }],
    [],
  ]) {
    publish(items, recommendation);
    expect(pick()).toBeNull();
    expectNoRow();
  }

  publish([recommended], recommendation);
  const dismiss = screen.getByRole("button", { name: "Dismiss recommendation" });
  fireEvent.click(dismiss);
  expectNoRow();
  expect(session.todos.paneOpenCount).toBe(1);
  publish([recommended], { ...recommendation });
  expectNoRow();
  // The next pick is eligible even when it targets the same underlying to-do.
  publish([recommended], { ...recommendation, reason: "A new release is ready to verify." });
  expect(pick()).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss recommendation" }));
  publish([recommended]);
  expectNoRow();
  publish([recommended], { ...recommendation, reason: "A new release is ready to verify." });
  expect(pick()).toBeTruthy();
});

it.each(["send", "reader", "navigation", "none"])(
  "an attention receipt after %s cannot resurrect an older reveal",
  async (superseding) => {
    let admit: ((receipt: AttentionActivation) => void) | undefined;
    using fixture = createRendererStoreFixture({
      projects: [
        {
          ...projectRecord({ path: "/cake" }),
          todos: { ...emptyProjectTodos(), items: [item] },
        },
      ],
      client: {
        projectTodos: {
          activateAttention: async () =>
            new Promise<AttentionActivation>((resolve) => {
              admit = resolve;
            }),
        },
      },
    });
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
    const interaction = session.conversationSessionStore.chatStore.transcriptInteraction;
    const projectedItem = session.todos.attentionItems.find((todo) => todo.id === item.id);
    if (!projectedItem) throw new Error("Missing projected attention item");
    const activation = session.activateAttention(projectedItem);
    const revision = interaction.resultReveal?.revision;
    expect(revision).toBeDefined();
    if (superseding === "send") interaction.noteSentMessage();
    if (superseding === "reader") interaction.cancelResultReveal(revision);
    if (superseding === "navigation") interaction.navigateToMessage("other");
    if (!admit) throw new Error("Attention action did not reach the Client");
    admit({
      todos: emptyProjectTodos(),
      resultPartIds: ["passive-exact-report"],
      responseTurnId: "attention-turn",
      resultSource: "incoming",
    });
    await activation;
    expect(interaction.resultReveal).toEqual(
      superseding === "none"
        ? {
            revision,
            position: "bottom",
            source: "incoming",
            partIds: ["passive-exact-report"],
            responseTurnId: "attention-turn",
          }
        : undefined,
    );
    if (superseding === "send") expect(interaction.sentMessageRevision).toBe(1);
  },
);

it("no-original attention binds only its causal explanation and retains its render identity when settled", async () => {
  using fixture = createRendererStoreFixture({
    projects: [
      { ...projectRecord({ path: "/cake" }), todos: { ...emptyProjectTodos(), items: [item] } },
    ],
    client: {
      projectTodos: {
        activateAttention: async () => ({
          todos: emptyProjectTodos(),
          resultPartIds: [],
          responseTurnId: "attention-turn",
          resultSource: "incoming",
        }),
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  const interaction = session.conversationSessionStore.chatStore.transcriptInteraction;
  const projectedItem = session.todos.attentionItems.find((todo) => todo.id === item.id);
  if (!projectedItem) throw new Error("Missing projected attention item");
  await session.activateAttention(projectedItem);
  const part = (id: string, turn: string): UiPart => ({
    kind: "text",
    id,
    renderKey: id,
    role: "assistant",
    text: "Explanation start",
    status: "streaming",
    responseToTurnIds: [turn],
  });
  for (const next of [part("unrelated", "other-turn"), part("correct", "attention-turn")])
    applyConversationUpdate(session.model, {
      _tag: "Event",
      revision: 1,
      event: {
        _tag: "PartUpdated",
        sessionId: chat,
        part: next,
      },
    });
  expect(interaction.resultMessage?.id).toBe("correct");
  if (!interaction.resultReveal || !interaction.resultMessage)
    throw new Error("Missing causal result");
  interaction.bindResultMessage(interaction.resultReveal.revision, interaction.resultMessage);
  applyConversationUpdate(session.model, {
    _tag: "Event",
    revision: 2,
    event: {
      _tag: "PartRemoved",
      sessionId: chat,
      partId: "correct",
    },
  });
  applyConversationUpdate(session.model, {
    _tag: "Event",
    revision: 3,
    event: {
      _tag: "PartUpdated",
      sessionId: chat,
      part: {
        ...part("settled-entry", "different-turn"),
        renderKey: "correct",
        status: "complete",
      },
    },
  });
  expect(interaction.resultMessage?.id).toBe("settled-entry");
  interaction.noteSentMessage();
  expect(interaction.resultMessage).toBeUndefined();
});

it("shows every own attention item even when focused or filtered; X never activates a report", async () => {
  const calls: unknown[] = [];
  let items = [
    { ...item },
    {
      ...item,
      id: "00000000-0000-4000-8000-000000000012",
      title: "Confirm export",
      attentionReason: "Choose the default export format",
    },
  ];
  const project = () => ({
    ...projectRecord({ path: "/cake" }),
    todos: { ...emptyProjectTodos(), items },
  });
  using fixture = createRendererStoreFixture({
    projects: [project()],
    client: {
      projectTodos: {
        activateAttention: async (input) => {
          calls.push(["activate", input]);
          items = items.map((todo) =>
            todo.id === input.id ? { ...todo, needsAttention: false, revision: 1 } : todo,
          );
          applySnapshot(fixture.models.projects, { projects: [project()] });
          return {
            todos: project().todos,
            resultPartIds: [],
            responseTurnId: "attention-turn",
            resultSource: "incoming" as const,
          };
        },
        mutateUser: async (input) => {
          calls.push(["mutate", input]);
          const mutation = input.mutation;
          if (mutation._tag === "SetAttention")
            items = items.map((todo) =>
              todo.id === mutation.id ? { ...todo, needsAttention: false, revision: 1 } : todo,
            );
          applySnapshot(fixture.models.projects, { projects: [project()] });
          return project().todos;
        },
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: chat, title: "Project Chat", projectPath: "/cake" },
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
    ],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  session.todos.query = "no matches";
  session.todos.focusedItemIds = [item.id];
  render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={session} />
    </StoreProvider>,
  );
  expandAttention();
  const queue = screen.getByRole("region", { name: "Needs attention" });
  expect(
    within(within(queue).getByRole("list", { name: "Needs attention items" })).getAllByRole(
      "button",
    ),
  ).toHaveLength(4);
  expect(screen.queryByText("Review")).toBeNull();
  expect(screen.queryByText("This chat’s to-dos")).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Clear attention: Confirm export" })),
  );
  expect(calls).toEqual([
    [
      "mutate",
      {
        scope: "/cake",
        mutation: {
          _tag: "SetAttention",
          id: items[1]!.id,
          expectedRevision: 0,
          needsAttention: false,
        },
      },
    ],
  ]);
  expect(items[1]?.state).toBe("open");
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Open attention: Choose shortcut" })),
  );
  expect(calls[1]).toEqual(["activate", { scope: "/cake", id: item.id, expectedRevision: 0 }]);
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  expect(items[0]?.state).toBe("open");
});

it.each([2, 3, 10])("keeps all %i attention items in the inner list and in order", (count) => {
  const items = Array.from({ length: count }, (_, index) => ({
    ...item,
    id: `00000000-0000-4000-8000-${String(index + 11).padStart(12, "0")}`,
    title: `Finding ${index + 1}`,
    attentionReason: `Review finding ${index + 1}`,
  }));
  using fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/cake" }),
        todos: { ...emptyProjectTodos(), items },
      },
    ],
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={session} />
    </StoreProvider>,
  );
  expandAttention();
  const queue = screen.getByRole("region", { name: "Needs attention" });
  expect(screen.getByRole("button", { name: /^Needs attention,/ }).textContent).toBe(
    `Finding 1${count}`,
  );
  const list = within(queue).getByRole("list", { name: "Needs attention items" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(count);
  expect(
    within(list)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(
    items.flatMap((todo) => [`Open attention: ${todo.title}`, `Clear attention: ${todo.title}`]),
  );
});

it("labels attention pills by title and shows only informative reasons beneath", () => {
  const items = [
    { ...item, title: "Clean up title-bar icons", attentionReason: "Open linked result" },
    {
      ...item,
      id: "00000000-0000-4000-8000-000000000012",
      title: "Queued attention items",
      attentionReason: "Open result: Queued attention items",
    },
    { ...item, id: "00000000-0000-4000-8000-000000000013" },
  ];
  using fixture = createRendererStoreFixture({
    projects: [{ ...projectRecord({ path: "/cake" }), todos: { ...emptyProjectTodos(), items } }],
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
  });
  render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={fixture.root.cakeChatCollectionStore.registry.load(chat)} />
    </StoreProvider>,
  );
  expandAttention();
  expect(
    items.map(
      (todo) => screen.getByRole("button", { name: `Open attention: ${todo.title}` }).textContent,
    ),
  ).toEqual([
    "Clean up title-bar icons",
    "Queued attention items",
    `${item.title}${item.attentionReason}`,
  ]);
});

it("queues authoritative attention occurrences FIFO, not task creation or edit activity", async () => {
  const runtime = ManagedRuntime.make(projectTodoLayer());
  const scope = "/project";
  try {
    // Deliberately create tasks in the opposite order from their requests.
    const tasks: Record<string, ProjectTodo> = {};
    for (const title of ["D", "C", "B", "A"])
      tasks[title] = await runtime.runPromise(
        projectTodos.create(scope, { title, description: "In progress" }),
      );
    const request = async (title: string, attentionReason = `Review ${title}`) => {
      const current = await runtime.runPromise(projectTodos.read(scope, tasks[title]!.id));
      return runtime.runPromise(
        projectTodos.update(scope, {
          id: current.id,
          expectedRevision: current.revision,
          needsAttention: true,
          attentionReason,
        }),
      );
    };
    for (const title of ["A", "B", "C"]) await request(title);
    await runtime.runPromise(
      projectTodos.mutateUser(scope, { _tag: "Select", selectedId: tasks.C!.id }),
    );
    let value = await runtime.runPromise(projectTodos.list(scope));
    const project = () => ({ ...projectRecord({ path: scope }), todos: value });
    const publish = async () => {
      value = await runtime.runPromise(projectTodos.list(scope));
      act(() => applySnapshot(fixture.models.projects, { projects: [project()] }));
    };
    using fixture = createRendererStoreFixture({
      projects: [project()],
      client: {
        projectTodos: {
          mutateUser: async ({ mutation }) => {
            await runtime.runPromise(projectTodos.mutateUser(scope, mutation));
            await publish();
            return value;
          },
        },
      },
    });
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chat, title: "Project Chat", projectPath: scope }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
    const view = render(
      <StoreProvider store={fixture.root}>
        <CakeChatComposerHeader session={session} />
      </StoreProvider>,
    );
    expandAttention();
    const expectOrder = (titles: string[]) => {
      const list = screen.getByRole("list", { name: "Needs attention items" });
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((row) =>
            within(row)
              .getByRole("button", { name: /^Open attention:/ })
              .getAttribute("aria-label"),
          ),
      ).toEqual(titles.map((title) => `Open attention: ${title}`));
      expect(session.todos.attentionItems.map((todo) => todo.title)).toEqual(titles);
      expect(session.todos.classifiedItems.attention.map((todo) => todo.title)).toEqual(titles);
      expect(value.selectedId).toBe(tasks.C!.id);
    };
    expectOrder(["A", "B", "C"]);
    await request("D");
    await publish();
    expectOrder(["A", "B", "C", "D"]);
    const currentB = await runtime.runPromise(projectTodos.read(scope, tasks.B!.id));
    await runtime.runPromise(
      projectTodos.update(scope, {
        id: currentB.id,
        expectedRevision: currentB.revision,
        description: "Unrelated task update",
        attentionReason: "Reworded pending request",
      }),
    );
    await publish();
    expectOrder(["A", "B", "C", "D"]);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Clear attention: A" })),
    );
    expectOrder(["B", "C", "D"]);
    await request("A", "Review genuinely new findings");
    await publish();
    expectOrder(["B", "C", "D", "A"]);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Clear attention: D" })),
    );
    await publish();
    expectOrder(["B", "C", "A"]);
    act(() => {
      session.todos.query = "Review";
      session.todos.focusedItemIds = [tasks.C!.id];
    });
    expect(session.todos.attentionItems.map((todo) => todo.title)).toEqual(["B", "C", "A"]);
    expect(session.todos.classifiedItems.attention.map((todo) => todo.title)).toEqual(["A"]);
    view.unmount();
  } finally {
    await runtime.dispose();
  }
});

it.each([undefined, "2026-01-01T00:00:00.000Z"])(
  "keeps legacy and tied occurrences stable with task timestamp %s",
  (timestamp) => {
    const items = [undefined, 2, 2, undefined].map((attentionSequence, index) => ({
      ...item,
      id: `00000000-0000-4000-8000-${String(index + 11).padStart(12, "0")}`,
      title: `Request ${index + 1}`,
      ...(timestamp ? { createdAt: timestamp, modifiedAt: timestamp } : {}),
      ...(attentionSequence === undefined ? {} : { attentionSequence }),
    }));
    using fixture = createRendererStoreFixture({
      projects: [{ ...projectRecord({ path: "/cake" }), todos: { ...emptyProjectTodos(), items } }],
    });
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
    render(
      <StoreProvider store={fixture.root}>
        <CakeChatComposerHeader session={session} />
      </StoreProvider>,
    );
    expandAttention();
    expect(
      screen
        .getAllByRole("button", { name: /^Open attention:/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([1, 4, 2, 3].map((index) => `Open attention: Request ${index}`));
    expect(session.todos.classifiedItems.attention.map((todo) => todo.title)).toEqual([
      "Request 1",
      "Request 4",
      "Request 2",
      "Request 3",
    ]);
  },
);

it("never borrows the global chat's list and keeps a failed activation visible", async () => {
  using fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/cake" }),
        todos: { ...emptyProjectTodos(), items: [{ ...item, needsAttention: true, revision: 0 }] },
      },
    ],
    client: {
      projectTodos: {
        activateAttention: async () => {
          throw new Error("Report delivery unavailable");
        },
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: chat, title: "Project Chat", projectPath: "/cake" },
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
    ],
  });
  const global = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const view = render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={global} />
    </StoreProvider>,
  );
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  view.rerender(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={session} />
    </StoreProvider>,
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Open attention: Choose shortcut" })),
  );
  // A one-off action failure is a toast, not a notice inside the composer list.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fixture.root.toastStore.toasts).toMatchObject([
    {
      tone: "error",
      title: "Could not open attention item",
      message: "Report delivery unavailable",
    },
  ]);
  expect(
    screen
      .getByRole("button", { name: "Open attention: Choose shortcut" })
      .hasAttribute("aria-disabled"),
  ).toBe(false);
});

it.each([
  ["click", chat],
  ["{Enter}", chat],
  [" ", chat],
  ["click", CAKE_CHAT_SESSION_ID],
])("opens a single item directly from the strip with %j in %s", async (input, sessionId) => {
  const user = userEvent.setup();
  const receipt = Promise.withResolvers<AttentionActivation>();
  const activateAttention = vi.fn(() => receipt.promise);
  const todos = { ...emptyProjectTodos(), items: [item] };
  const global = sessionId === CAKE_CHAT_SESSION_ID;
  using fixture = createRendererStoreFixture({
    projects: global ? [] : [{ ...projectRecord({ path: "/cake" }), todos }],
    client: { projectTodos: { activateAttention } },
  });
  if (global) applySnapshot(fixture.models.cakeChatTodos, { todos });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: chat, title: "Project Chat", projectPath: "/cake" },
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
    ],
  });
  render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader
        session={fixture.root.cakeChatCollectionStore.registry.load(sessionId)}
      />
    </StoreProvider>,
  );
  const strip = screen.getByRole("button", { name: `Open attention: ${item.title}` });
  expect(strip.getAttribute("aria-description")).toBe(item.attentionReason);
  const activate = async () => {
    if (input === "click") return user.click(strip);
    strip.focus();
    await user.keyboard(input);
  };
  await activate();
  expect(strip.getAttribute("aria-busy")).toBe("true");
  expect(strip.getAttribute("aria-disabled")).toBe("true");
  await activate();
  expect(activateAttention).toHaveBeenCalledTimes(1);
  expect(activateAttention).toHaveBeenCalledWith(
    expect.objectContaining({ id: item.id, expectedRevision: 0 }),
    expect.anything(),
  );
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  await act(async () =>
    receipt.resolve({
      todos,
      resultPartIds: [],
      responseTurnId: "attention-turn",
      resultSource: "incoming",
    }),
  );
  expect(strip.hasAttribute("aria-busy")).toBe(false);
});

it("clears a single item from the strip without opening it", async () => {
  const activateAttention = vi.fn();
  const mutateUser = vi.fn(async () => emptyProjectTodos());
  using fixture = createRendererStoreFixture({
    projects: [
      { ...projectRecord({ path: "/cake" }), todos: { ...emptyProjectTodos(), items: [item] } },
    ],
    client: { projectTodos: { activateAttention, mutateUser } },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
  });
  render(
    <StoreProvider store={fixture.root}>
      <CakeChatComposerHeader session={fixture.root.cakeChatCollectionStore.registry.load(chat)} />
    </StoreProvider>,
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: `Clear attention: ${item.title}` })),
  );
  expect(mutateUser).toHaveBeenCalledWith(
    expect.objectContaining({
      mutation: expect.objectContaining({ _tag: "SetAttention", needsAttention: false }),
    }),
    expect.anything(),
  );
  expect(activateAttention).not.toHaveBeenCalled();
});

it.each(["opens", "fails to open"])(
  "collapses the list when an item %s, but not when one is cleared",
  async (outcome) => {
    const user = userEvent.setup();
    const receipt = Promise.withResolvers<AttentionActivation>();
    let items = ["First", "Second", "Third", "Fourth"].map((title, index) => ({
      ...item,
      id: `00000000-0000-4000-8000-${String(index + 11).padStart(12, "0")}`,
      title,
    }));
    const project = () => ({
      ...projectRecord({ path: "/cake" }),
      todos: { ...emptyProjectTodos(), items },
    });
    const remove = (id: string) => {
      items = items.filter((todo) => todo.id !== id);
      applySnapshot(fixture.models.projects, { projects: [project()] });
      return project().todos;
    };
    using fixture = createRendererStoreFixture({
      projects: [project()],
      client: {
        projectTodos: {
          activateAttention: () => receipt.promise,
          mutateUser: async ({ mutation }) => {
            if (mutation._tag !== "SetAttention") throw new Error("Unexpected mutation");
            return remove(mutation.id);
          },
        },
      },
    });
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/cake" }],
    });
    render(
      <StoreProvider store={fixture.root}>
        <CakeChatComposerHeader
          session={fixture.root.cakeChatCollectionStore.registry.load(chat)}
        />
      </StoreProvider>,
    );
    const region = () => screen.queryByRole("region", { name: "Needs attention" });
    expandAttention();
    await user.click(screen.getByRole("button", { name: "Clear attention: Fourth" }));
    expect(screen.queryByRole("button", { name: "Open attention: Fourth" })).toBeNull();
    expect(region()).toBeTruthy();

    screen.getByRole("button", { name: "Open attention: First" }).focus();
    await user.keyboard("{Enter}");
    // The receipt is still pending: the list closes on the press, not on the result.
    const trigger = screen.getByRole("button", { name: "Needs attention, 3 to-dos" });
    expect(region()).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      if (outcome === "opens")
        receipt.resolve({
          todos: remove(items[0]!.id),
          resultPartIds: [],
          responseTurnId: "attention-turn",
          resultSource: "incoming",
        });
      else receipt.reject(new Error("Report delivery unavailable"));
    });
    expect(region()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-label")).toBe(
      `Needs attention, ${outcome === "opens" ? 2 : 3} to-dos`,
    );
    expect(fixture.root.toastStore.toasts.map((toast) => toast.title)).toEqual(
      outcome === "opens" ? [] : ["Could not open attention item"],
    );
  },
);
