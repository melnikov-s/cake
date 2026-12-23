/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Layer, ManagedRuntime } from "effect";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { createAssistantMessageEventStream } from "@earendil-works/pi-durable-ai";
import { openDurableChatEngine } from "../../../src/services/pi-durable/durable-chat-engine";
import { TaskAttributionDoc } from "../../../src/services/pi-durable/durable-task-attribution";
import { taskAttributionOperations } from "../../../src/services/pi-durable/durable-task-attribution-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { durableInputText } from "../../../src/services/pi-durable/durable-input-presentation";
import { readDurableOriginalPage } from "../../../src/services/pi-durable/durable-chat-history";
import { durableAnswer, durableModels } from "../../fixtures/durable-chat";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  type ProjectTodo,
  type ProjectTodoCreate,
} from "../../../src/contracts/projects/project-todos";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationStateValue,
} from "../../../src/contracts/application/application-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { upsertProject } from "../../../src/domain/application/application";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { AppShellLayout } from "../../../src/renderer/components/app-shell-layout";
import { Chat } from "../../../src/renderer/components/chat";
import { SessionMessage } from "../../../src/renderer/components/session-message";
import { ResultTodoDone } from "../../../src/renderer/components/result-todo-done";
import { ChatTextMessage } from "../../../src/renderer/components/chat-message";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import { resultTodoOrigin } from "../../../src/utils/result-todo-origin";
import { projectTranscriptBehaviorFor } from "../../../src/renderer/lib/project-transcript-behavior";
import { nestedTranscriptBehaviorFor } from "../../../src/renderer/lib/nested-transcript-behavior";
import { cakeChatTranscriptBehaviorFor } from "../../../src/renderer/lib/cake-chat-transcript-behavior";
import { ReviewThread } from "../../../src/renderer/models/ReviewThread";
import { sessionSummary } from "./fixtures/catalog-fixtures";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { applyCakeChatTodosProjection } from "../../../src/renderer/reducers/CakeChatTodosReducer";
import { applyProjectCatalogUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { researchOrigin } from "../../fixtures/subagent-report";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const worker = "10000000-0000-4000-8000-0000000000a1";
const unlinkedWorker = "10000000-0000-4000-8000-0000000000a2";
const sessionA = "20000000-0000-4000-8000-0000000000b1";
const sessionB = "20000000-0000-4000-8000-0000000000b2";
const unlinkedSession = "20000000-0000-4000-8000-0000000000b3";
const projectPath = "/zombies";
const projectChatId = projectChatSessionId(projectPath);

type ChatKind = "Cake Chat" | "Project Chat";
const chats: readonly ChatKind[] = ["Cake Chat", "Project Chat"];

const crossSession = (sessionId: string, title: string, replyTo?: string) => ({
  version: 1 as const,
  messageId: crypto.randomUUID(),
  threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
  sequence: 2,
  expectsResponse: false,
  ...(replyTo ? { replyToMessageId: replyTo } : null),
  sender: { sessionId, title, kind: "project-session" as const },
});
const parts: UiPart[] = [
  {
    id: "worker-report",
    kind: "text",
    role: "user",
    entryId: "worker-report",
    text: "Option B is fastest.",
    status: "complete",
    subagentReport: { ...researchOrigin, handleId: worker },
  },
  {
    id: "unlinked-report",
    kind: "text",
    role: "user",
    entryId: "unlinked-report",
    text: "Nothing tracks this report.",
    status: "complete",
    subagentReport: { ...researchOrigin, handleId: unlinkedWorker },
  },
  {
    id: "session-progress",
    kind: "text",
    role: "user",
    entryId: "session-progress",
    text: "Halfway there: the port wait is in, CI is still running.",
    status: "complete",
    renderAs: "markdown",
    crossSession: crossSession(sessionA, "Build fix", "f6debbbd-ced1-4a12-b0f7-fb60c292c623"),
  },
  {
    id: "session-reply",
    kind: "text",
    role: "user",
    entryId: "session-reply",
    text: "The build is fixed.",
    status: "complete",
    renderAs: "markdown",
    crossSession: crossSession(sessionA, "Build fix", "f6debbbd-ced1-4a12-b0f7-fb60c292c623"),
  },
  {
    id: "session-request",
    kind: "text",
    role: "user",
    entryId: "session-request",
    text: "Which branch should I use?",
    status: "complete",
    renderAs: "markdown",
    crossSession: { ...crossSession(sessionA, "Build fix"), expectsResponse: true },
  },
  {
    id: "notice",
    kind: "context",
    title: "Session updates",
    text: [
      "<system-reminder>",
      "Cake session updates",
      `- [Full agent response — Benchmark](cake://session/${sessionB}?message=final) (b2) finished`,
      `- [Other](cake://session/${unlinkedSession}) finished`,
      "</system-reminder>",
    ].join("\n"),
  },
  {
    id: "standalone-original",
    kind: "tool",
    name: "cake",
    command: "messages.present",
    input: "",
    state: "success",
    messageReference: `cake://session/${sessionA}?message=linked-original`,
  },
  {
    id: "different-source",
    kind: "text",
    role: "user",
    entryId: "different-source",
    text: "A different report from Benchmark.",
    status: "complete",
    crossSession: crossSession(sessionB, "Benchmark", "f6debbbd-ced1-4a12-b0f7-fb60c292c623"),
  },
];

function createTodoRuntime() {
  return ManagedRuntime.make(
    ApplicationState.layer.pipe(
      Layer.provide(
        Layer.succeed(
          ApplicationStorage,
          ApplicationStorage.of({
            load: () => Effect.succeed({ state: defaultApplicationState(), source: "current" }),
            save: () => Effect.void,
          }),
        ),
      ),
    ),
  );
}

/**
 * One chat over the real main-owned to-do authority. Every domain change (user mutation, agent
 * tool or automatic completion) reaches the window only as an application projection, as in
 * the app, so the pane and the message control can only agree through the shared list.
 */
async function renderChat(kind: ChatKind) {
  const runtime = createTodoRuntime();
  const chatId = kind === "Cake Chat" ? CAKE_CHAT_SESSION_ID : projectChatId;
  const scope = kind === "Cake Chat" ? CAKE_CHAT_TODO_SCOPE : projectPath;
  await runtime.runPromise(upsertProject(projectPath, "zombies"));
  const create = (request: ProjectTodoCreate) =>
    runtime.runPromise(projectTodos.create(scope, { status: "Awaiting your review", ...request }));
  const workerTodo = await create({
    title: "Research options",
    description: "Research options.",
    associations: [
      { kind: "subagent", parentSessionId: chatId, handleId: worker, title: "Worker" },
    ],
  });
  const sessionTodo = await create({
    title: "Fix the build",
    description: "Fix the build.",
    associations: [{ kind: "session", sessionId: sessionA, title: "Build fix" }],
  });
  const sourceTodo = await create({
    title: "Benchmark startup",
    description: "Benchmark startup.",
    associations: [
      { kind: "source", ref: `cake://session/${sessionB}?message=final`, title: "Findings" },
    ],
  });

  let revision = 0;
  const state = () => runtime.runPromise(Effect.map(ApplicationState, (value) => value.snapshot()));
  const project = (value: ApplicationStateValue) => {
    revision += 1;
    // This in-memory domain fixture retains inline records. Publish an invalidation
    // token too, so archive access still goes through the explicit read boundary.
    const token = (todos: typeof value.cakeChatTodos) =>
      todos?.items.some((item) => item.state === "done")
        ? { ...todos, archiveRevision: String(revision) }
        : todos;
    applyCakeChatTodosProjection(fixture.models.cakeChatTodos, {
      revision,
      state: { ...value, cakeChatTodos: token(value.cakeChatTodos) },
    });
    applyProjectCatalogUpdate(fixture.models.projects, {
      _tag: "Snapshot",
      revision,
      projects: value.projects.map((project) =>
        project.todos ? { ...project, todos: token(project.todos) } : project,
      ),
    });
  };
  /** Commit through the domain, then publish the application projection to the window. */
  const commit = async <A,>(effect: Effect.Effect<A, unknown, ApplicationState>) => {
    const value = await runtime.runPromise(effect);
    const next = await state();
    act(() => project(next));
    return value;
  };
  const mutateUser = vi.fn<Client["projectTodos"]["mutateUser"]>(({ scope, mutation }) =>
    commit(projectTodos.mutateUser(scope, mutation)),
  );
  const fixture = createRendererStoreFixture({
    client: {
      cakeChats: { open: async () => undefined },
      artifacts: { effective: async () => [] },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      projectTodos: {
        mutateUser,
        archive: ({ scope, query, offset, limit }) =>
          runtime.runPromise(projectTodos.archivePage(scope, query, offset, limit)),
        lookup: ({ scope, ids }) => runtime.runPromise(projectTodos.lookup(scope, ids)),
        related: ({ scope, keys }) => runtime.runPromise(projectTodos.related(scope, keys)),
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      kind === "Cake Chat"
        ? { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" }
        : { sessionId: projectChatId, title: "zombies", projectPath },
    ],
  });
  const initial = await state();
  const chat = fixture.root.cakeChatCollectionStore.registry.load(chatId);
  act(() => {
    project(initial);
    fixture.root.cakeChatCollectionStore.pendingSessions.markMaterialized(chatId);
    fixture.root.cakeChatCollectionStore.sessionLayoutStore.showSession(chatId);
    fixture.root.navigationStore.selectCakeChat(chatId);
    applyConversationSnapshot(chat.model, {
      sessionId: chatId,
      sessionFile: "/chat.sqlite",
      parts,
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    });
    chat.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  });
  const view = render(
    <StoreProvider store={fixture.root}>
      <>
        <AppShellLayout overlays={null} commandPaneWidth={420} onCommandPaneWidthChange={() => {}}>
          <CakeChatSurface />
        </AppShellLayout>
      </>
    </StoreProvider>,
  );
  await waitFor(() =>
    expect(view.container.querySelector('[data-part-id="notice"]')).not.toBeNull(),
  );
  const user = userEvent.setup();
  const groupFor = (partId: string) =>
    [...view.container.querySelectorAll(`[data-part-id="${partId}"]`)]
      .map((part) => part.querySelector<HTMLElement>('[data-slot="result-todo-done"]'))
      .find(Boolean) ?? null;
  const completionGroups = new Map<string, HTMLElement>();
  const pane = async () => {
    const open = screen.queryByRole("complementary", { name: "Workspace" });
    if (open) return open;
    const trigger = screen.getByRole("button", { name: "To-dos" });
    const count = chat.todos.openItems.length;
    expect(trigger.getAttribute("aria-description")).toBe(`${count} open to-dos`);
    expect(within(trigger).getByText(String(count)).classList.contains("bg-card")).toBe(true);
    await user.click(trigger);
    return screen.getByRole("complementary", { name: "Workspace" });
  };
  return {
    root: fixture.root,
    models: fixture.models,
    view,
    kind,
    scope,
    chat,
    user,
    commit,
    mutateUser,
    items: { workerTodo, sessionTodo, sourceTodo },
    groupFor,
    // Explicit human completion remains tested independently of passive report cards.
    completionGroupFor(partId: string) {
      if (completionGroups.has(partId)) return completionGroups.get(partId)!;
      const part = parts.find((candidate) => candidate.id === partId)!;
      const origin = resultTodoOrigin(part, chat.sessionId);
      const controls = render(<ResultTodoDone origin={origin} todos={chat.todos} />);
      const group = controls.container.querySelector<HTMLElement>(
        '[data-slot="result-todo-done"]',
      )!;
      completionGroups.set(partId, group);
      return group;
    },
    read: (id: string) => runtime.runPromise(projectTodos.read(scope, id)),
    list: () => runtime.runPromise(projectTodos.list(scope)),
    /** The pane's own open/done rows, expanding Done history when needed. */
    async paneState(title: string) {
      const panel = await pane();
      if (within(panel).queryByRole("button", { name: `Mark done: ${title}` })) return "open";
      const done = within(panel).queryByRole("button", { name: "Show completed" });
      if (done) await user.click(done);
      await waitFor(() => expect(chat.todos.archive.loading).toBe(false));
      if (within(panel).queryByRole("button", { name: `Reopen: ${title}` })) return "done";
      return "absent";
    },
    async clickPane(action: "Mark done" | "Reopen", title: string) {
      const panel = await pane();
      const done = within(panel).queryByRole("button", { name: "Show completed" });
      if (done && action === "Reopen") await user.click(done);
      await user.click(await within(panel).findByRole("button", { name: `${action}: ${title}` }));
    },
    async [Symbol.asyncDispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
      await runtime.dispose();
    },
  };
}

it("keeps report footers passive for completed, interim, request, notice and exact-source cards", async () => {
  await using f = await renderChat("Project Chat");
  for (const [partId, title] of [
    ["worker-report", "Research options"],
    ["session-progress", "Fix the build"],
    ["session-reply", "Fix the build"],
    ["session-request", "Fix the build"],
    ["notice", "Benchmark startup"],
    ["standalone-original", "Fix the build"],
  ]) {
    const part = f.view.container.querySelector<HTMLElement>(`[data-part-id="${partId}"]`)!;
    const collapsed = within(part).queryAllByRole("button", { expanded: false })[0];
    if (collapsed) await f.user.click(collapsed);
    const group = f.groupFor(partId!)!;
    expect(group.closest("footer")).not.toBeNull();
    expect(within(group).queryByRole("button", { name: /^(Mark done|Done|Reopen):/ })).toBeNull();
    await f.user.click(within(group).getByRole("button", { name: `View linked to-do: ${title}` }));
    expect(await f.paneState(title!)).toBe("open");
  }
  expect(f.groupFor("unlinked-report")).toBeNull();
  expect(f.groupFor("different-source")).toBeNull();
  expect(f.mutateUser).not.toHaveBeenCalled();
  await f.clickPane("Mark done", "Fix the build");
  expect((await f.read(f.items.sessionTodo.id)).state).toBe("done");
  expect(within(f.groupFor("session-progress")!).getByText("Done · View to-do")).toBeDefined();
});

it.each(["blocked", "failed", "result", "completed"] as const)(
  "does not offer completion on a %s report, regardless of completion-sounding prose",
  async (outcome) => {
    await using f = await renderChat("Project Chat");
    const view = render(
      <ChatTextMessage
        part={{
          id: "status-report",
          kind: "text",
          role: "user",
          status: "complete",
          text: formatCrossSessionReportText(
            sessionA,
            outcome,
            "Done. Ready to merge. All checks passed.",
          ),
          crossSession: crossSession(sessionA, "Build fix"),
        }}
        todo={{ origin: { sessionIds: [sessionA] }, todos: f.chat.todos }}
      />,
    );
    expect(
      within(view.container).queryByRole("button", { name: /^(Mark done|Done|Reopen):/ }),
    ).toBeNull();
    await f.user.click(
      within(view.container).getByRole("button", { name: "View linked to-do: Fix the build" }),
    );
    expect(f.mutateUser).not.toHaveBeenCalled();
    expect((await f.read(f.items.sessionTodo.id)).state).toBe("open");
    view.unmount();
  },
);

it("keeps multiple linked legacy titles flexible beside non-shrinking right-hand actions", async () => {
  await using f = await renderChat("Project Chat");
  const title = "Review the evidence " + "UnbrokenTitle".repeat(30);
  await f.commit(
    Effect.gen(function* () {
      const created = yield* projectTodos.create(f.scope, {
        title: "Review the evidence",
        description: "A long legacy title must wrap without pushing its action out of the footer.",
        associations: [
          {
            kind: "source",
            ref: `cake://session/${f.chat.sessionId}?message=session-reply`,
            title: "Exact report",
          },
        ],
      });
      // Seed a saved legacy title: new title mutations correctly reject more than 80 characters.
      yield* (yield* ApplicationState).transact((state) =>
        Effect.succeed({
          ...state,
          projects: state.projects.map((project) =>
            project.path === f.scope && project.todos
              ? {
                  ...project,
                  todos: {
                    ...project.todos,
                    items: project.todos.items.map((item) =>
                      item.id === created.id ? { ...item, title } : item,
                    ),
                  },
                }
              : project,
          ),
        }),
      );
    }),
  );
  const group = f.completionGroupFor("session-reply")!;
  const entries = group.querySelectorAll<HTMLElement>('[data-slot="result-todo-entry"]');
  expect(entries).toHaveLength(2);
  const expectRow = (entry: HTMLElement) => {
    expect(entry.classList.contains("flex")).toBe(true);
    expect(entry.classList.contains("flex-col")).toBe(false);
    expect(entry.classList.contains("flex-wrap")).toBe(false);
    expect(entry.classList.contains("min-w-0")).toBe(true);
    const label = entry.firstElementChild!;
    expect(label.classList.contains("flex-1")).toBe(true);
    expect(label.classList.contains("min-w-0")).toBe(true);
    expect(label.classList.contains("break-words")).toBe(true);
    const action = within(entry).getByRole("button");
    expect(action.classList.contains("shrink-0")).toBe(true);
    expect(action.classList.contains("self-start")).toBe(false);
  };
  entries.forEach(expectRow);
  await f.user.click(within(group).getByRole("button", { name: `Mark done: ${title}` }));
  expect(within(group).getByRole("button", { name: `Done: ${title}` })).toBeDefined();
  group.querySelectorAll<HTMLElement>('[data-slot="result-todo-entry"]').forEach(expectRow);
});

it.each(
  (["Project Chat"] as const).flatMap(
    (kind) =>
      [
        [kind, "worker-report", "workerTodo"],
        [kind, "session-reply", "sessionTodo"],
      ] as const,
  ),
)("toggles only the named linked or standalone to-do in %s / %s", async (kind, partId, itemKey) => {
  await using f = await renderChat(kind);
  const linked = f.items[itemKey];
  const standalone = await f.commit(
    projectTodos.create(f.scope, {
      title: "Review the evidence",
      description: "A separate review of this exact message.",
      associations: [
        {
          kind: "source",
          ref: `cake://session/${f.chat.sessionId}?message=${partId}`,
          title: "Exact report",
        },
      ],
    }),
  );
  const group = f.completionGroupFor(partId)!;
  const entries = group.querySelectorAll('[data-slot="result-todo-entry"]');
  expect(entries).toHaveLength(2);
  for (const item of [linked, standalone]) {
    const action = within(group).getByRole("button", { name: `Mark done: ${item.title}` });
    expect(action.previousElementSibling?.textContent).toBe(`To-do · ${item.title}`);
  }
  const expectedRevision = linked.revision;
  await f.user.click(within(group).getByRole("button", { name: `Mark done: ${linked.title}` }));
  expect(f.mutateUser).toHaveBeenCalledTimes(1);
  expect(f.mutateUser.mock.calls[0]![0]).toEqual({
    scope: f.scope,
    mutation: {
      _tag: "SetState",
      id: linked.id,
      expectedRevision,
      state: "done",
    },
  });
  expect((await f.read(linked.id)).completion?.by).toBe("user");
  expect((await f.read(standalone.id)).state).toBe("open");
  expect(within(group).getByRole("button", { name: `Done: ${linked.title}` }).textContent).toBe(
    "Done",
  );
  await f.user.click(within(group).getByRole("button", { name: "Mark done: Review the evidence" }));
  expect((await f.read(standalone.id)).completion?.by).toBe("user");
  await f.user.click(within(group).getByRole("button", { name: `Done: ${linked.title}` }));
  expect((await f.read(linked.id)).state).toBe("open");
  expect((await f.read(standalone.id)).state).toBe("done");
  const current = await f.read(standalone.id);
  await f.commit(
    projectTodos.update(f.scope, {
      id: current.id,
      expectedRevision: current.revision,
      title: "Evidence reviewed",
    }),
  );
  expect(within(group).getByText("To-do · Evidence reviewed")).toBeDefined();
  expect(within(group).getByRole("button", { name: "Done: Evidence reviewed" })).toBeDefined();
  await f.clickPane("Reopen", "Evidence reviewed");
  expect(within(group).getByRole("button", { name: "Mark done: Evidence reviewed" })).toBeDefined();
});

it("shows Done after session-driven completion and clicking it reopens through the existing user path", async () => {
  await using f = await renderChat("Project Chat");
  const linked = f.items.sessionTodo;
  await f.commit(projectTodos.completeResolved(f.scope, [linked]));
  const completed = await f.read(linked.id);
  expect(completed.completion?.by).toBe("sessions");
  const group = f.completionGroupFor("session-reply")!;
  const done = within(group).getByRole("button", { name: `Done: ${linked.title}` });
  expect(done.textContent).toBe("Done");
  expect(done.title).toBe(`Done: ${linked.title}`);
  expect(within(group).queryByRole("button", { name: /Re-?open/i })).toBeNull();
  await f.user.click(done);
  expect(f.mutateUser).toHaveBeenCalledExactlyOnceWith(
    {
      scope: f.scope,
      mutation: {
        _tag: "SetState",
        id: linked.id,
        expectedRevision: completed.revision,
        state: "open",
      },
    },
    expect.anything(),
  );
  expect((await f.read(linked.id)).state).toBe("open");
  expect((await f.read(linked.id)).completion).toBeUndefined();
  expect(within(group).getByRole("button", { name: `Mark done: ${linked.title}` })).toBeDefined();
  expect(await f.paneState(linked.title)).toBe("open");
});

it.each(["Project Chat"] as const)(
  "shows a resolution blocker at linked Done controls without claiming completion in %s",
  async (kind) => {
    await using f = await renderChat(kind);
    f.mutateUser.mockRejectedValueOnce(
      new Error(
        "Cake cannot resolve a Project Session while its turn is active or input is pending",
      ),
    );
    const group = f.completionGroupFor("session-reply")!;
    await f.user.click(within(group).getByRole("button", { name: "Mark done: Fix the build" }));
    await waitFor(() =>
      expect(within(group).getByRole("alert").textContent).toContain("turn is active"),
    );
    expect(within(group).getByRole("button", { name: "Mark done: Fix the build" })).toBeDefined();
    expect((await f.read(f.items.sessionTodo.id)).state).toBe("open");
    expect(await f.paneState("Fix the build")).toBe("open");
  },
);

it.each(["Project Chat"] as const)(
  "disables all linked footer actions during a pending mutation in %s",
  async (kind) => {
    await using f = await renderChat(kind);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.mutateUser.mockImplementationOnce(async ({ scope, mutation }) => {
      await gate;
      return f.commit(projectTodos.mutateUser(scope, mutation));
    });
    try {
      const group = f.completionGroupFor("session-reply")!;
      f.completionGroupFor("worker-report");
      await f.user.click(within(group).getByRole("button", { name: "Mark done: Fix the build" }));
      expect(f.chat.todos.busy).toBe(true);
      const actions = screen
        .getAllByRole<HTMLButtonElement>("button", { name: /^(Mark done|Done):/ })
        .filter((button) => button.closest('[data-slot="result-todo-done"]'));
      expect(actions.length).toBeGreaterThan(1);
      expect([...actions].every((action) => action.disabled)).toBe(true);
      await f.user.click(
        within(f.completionGroupFor("worker-report")!).getByRole("button", {
          name: "Mark done: Research options",
        }),
      );
      expect(f.mutateUser).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        release();
        await gate;
      });
    }
    await waitFor(() => expect(f.chat.todos.busy).toBe(false));
    expect(
      within(f.completionGroupFor("session-reply")!)
        .getByRole("button", { name: "Done: Fix the build" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect((await f.read(f.items.workerTodo.id)).state).toBe("open");
  },
);

it("keeps fullscreen report footers passive and preserves explicit completion in the pane", async () => {
  await using f = await renderChat("Project Chat");
  f.view.unmount();
  const text = "Detailed result findings. ".repeat(250);
  const view = render(
    <StoreProvider store={f.root}>
      <StoreProvider store={f.root.fullscreenSurfaceStore}>
        <SessionMessage
          title="Build report"
          preview={text}
          todo={{ origin: { sessionIds: [sessionA] }, todos: f.chat.todos }}
        >
          {text}
        </SessionMessage>
      </StoreProvider>
    </StoreProvider>,
  );
  await f.user.click(screen.getByRole("button", { name: "View message fullscreen: Build report" }));
  const dialog = screen.getByRole("dialog", { name: "Build report" });
  expect(within(dialog).queryByRole("button", { name: /^(Mark done|Done|Reopen):/ })).toBeNull();
  expect(
    within(dialog)
      .getByRole("button", { name: "View linked to-do: Fix the build" })
      .closest("footer"),
  ).not.toBeNull();
  expect(f.mutateUser).not.toHaveBeenCalled();
  view.unmount();
});

it.each(chats)(
  "groups attributed follow-ups with one live rail label per switch and a read-only title action in %s",
  async (kind) => {
    await using f = await renderChat(kind);
    const headingAction = kind === "Project Chat" ? "Focus to-do" : "Show in To-do";
    const A = f.items.workerTodo.id;
    const B = f.items.sessionTodo.id;
    // Real admission, main-response stream, durable metadata and history projection.
    const models = durableModels();
    const classify = vi.spyOn(models.models, "completeSimple");
    let currentDecision: string | null = A;
    let responseGate: Promise<void> | undefined;
    let requestStarted = () => {};
    vi.mocked(models.models.streamSimple).mockImplementation((_model, request) => {
      models.requests.push(structuredClone(request));
      const stream = createAssistantMessageEventStream();
      const user = request.messages.findLast((message) => message.role === "user");
      const wire =
        user?.role === "user"
          ? typeof user.content === "string"
            ? user.content
            : user.content
                .flatMap((block) => (block.type === "text" ? [block.text] : []))
                .join("\n")
          : "";
      const id = [...wire.matchAll(/cake-turn id="([^"]+)"/g)].at(-1)?.[1];
      if (!id) throw new Error("Missing current turn identity");
      const message = durableAnswer(
        `<cake-todo>${JSON.stringify({ turnId: id, todoId: currentDecision })}</cake-todo>` +
          "Research options and Fix the build are names, not task associations.",
      );
      void (async () => {
        requestStarted();
        await responseGate;
        stream.push({ type: "done", reason: "stop", message });
      })();
      return stream;
    });
    const todos = await f.list();
    const engine = await openDurableChatEngine({
      storage: new MemoryStorage(),
      registry: createRegistry(),
      models: models.models,
      agent: { model: { provider: "fixture", modelId: "fixture" } },
      topics: { existing: false, handoff: async () => undefined },
      todos: () => todos.items,
      onChanged: () => {},
      onReport: (error) => {
        throw error;
      },
    });
    let attributed: UiPart[] = [];
    const projectHistory = () =>
      act(() =>
        applyConversationSnapshot(f.chat.model, {
          sessionId: f.chat.sessionId,
          sessionFile: "/chat.sqlite",
          parts: attributed,
          models: [],
          thinkingLevel: "off",
          availableThinkingLevels: ["off"],
          streaming: false,
          diagnostics: [],
          commands: [],
          compatibility: { resources: [], diagnostics: [] },
          extensionUi: { statuses: [] },
          tree: [],
        }),
      );
    try {
      const decisions = [A, A, B, A, null];
      const questions = [
        "Discuss this",
        "What about follow-ups?",
        "Switch topics",
        "Back to this",
        "Unrelated: what is the weather in Oslo?",
      ];
      for (const [index, decision] of decisions.entries()) {
        if (index !== 1)
          await f.commit(
            projectTodos.mutateUser(f.scope, { _tag: "Select", selectedId: decision }),
          );
        const text = questions[index]!;
        const prepared = await f.commit(projectTodos.prepareForChat(f.chat.sessionId, text));
        let releaseDecision: (() => void) | undefined;
        const pendingDecision =
          index === 1
            ? new Promise<void>((resolve) => {
                releaseDecision = resolve;
              })
            : undefined;
        currentDecision = decision;
        responseGate = pendingDecision;
        const started = new Promise<void>((resolve) => {
          requestStarted = resolve;
        });
        const submission = await engine.root.submit(
          {
            type: "input",
            content: durableInputText(
              prepared.text,
              [],
              false,
              false,
              undefined,
              undefined,
              {
                _tag: "UserWithReminders",
                text: prepared.text,
                userText: text,
                notices: [],
              },
              undefined,
              false,
              engine.root.id,
            ),
          },
          BACKGROUND_CONTEXT,
        );
        await started;
        if (!pendingDecision) await submission.wait(BACKGROUND_CONTEXT);
        if (pendingDecision) {
          try {
            const pending = await engine.harness.snapshot(
              TaskAttributionDoc,
              engine.root.id,
              BACKGROUND_CONTEXT,
            );
            attributed = (
              await readDurableOriginalPage(
                engine.root,
                undefined,
                undefined,
                undefined,
                undefined,
                pending?.inputs,
              )
            ).parts;
            expect(
              attributed.some((part) => part.kind === "text" && part.taskAttributionPending),
            ).toBe(true);
            projectHistory();
            await waitFor(() =>
              expect(
                f.view.container.querySelectorAll('[data-slot="task-section-label"]'),
              ).toHaveLength(1),
            );
            // A new unresolved input must not extend the previous task's section attribution.
            const followup = Array.from(
              f.view.container.querySelectorAll('[data-slot="transcript-item"]'),
            ).find((row) => row.textContent?.includes(text));
            expect(followup).toBeDefined();
            expect(followup!.getAttribute("data-task-todo-id")).toBeNull();
          } finally {
            releaseDecision?.();
          }
        }
        await submission.wait(BACKGROUND_CONTEXT);
        const doc = await engine.harness.snapshot(
          TaskAttributionDoc,
          engine.root.id,
          BACKGROUND_CONTEXT,
        );
        attributed = (
          await readDurableOriginalPage(
            engine.root,
            undefined,
            undefined,
            undefined,
            undefined,
            doc?.inputs,
          )
        ).parts;
        projectHistory();
        await waitFor(() =>
          expect(
            f.view.container.querySelectorAll('[data-slot="task-section-label"]'),
          ).toHaveLength([1, 1, 2, 3, 3][index]!),
        );
      }
      expect(classify).not.toHaveBeenCalled();
      expect(models.requests).toHaveLength(5);
      expect(
        attributed
          .filter((part) => part.kind === "text" && part.role === "user")
          .map((part) => (part.kind === "text" ? part.taskTodoId : undefined)),
      ).toEqual(decisions);
      // Repair an already-rendered historical switch through the real metadata operation.
      const switched = attributed.filter((part) => part.kind === "text" && part.role === "user")[2];
      if (switched?.kind !== "text" || !switched.entryId) throw new Error("Missing user original");
      const entryId = switched.entryId;
      const controls = new CakeOperationRegistry(
        taskAttributionOperations({
          conversation: () => engine.root,
          todos: () => todos.items,
        }),
      );
      const repair = async (todoId: string) => {
        await controls.invoke(
          { command: "messages.set-todo", input: { entryId, todoId } },
          { signal: new AbortController().signal, toolCallId: "repair", runtime: {} },
        );
        const doc = await engine.harness.snapshot(
          TaskAttributionDoc,
          engine.root.id,
          BACKGROUND_CONTEXT,
        );
        attributed = (
          await readDurableOriginalPage(
            engine.root,
            undefined,
            undefined,
            undefined,
            undefined,
            doc?.inputs,
          )
        ).parts;
        projectHistory();
      };
      const topicTitles = () =>
        Array.from(
          f.view.container.querySelectorAll<HTMLElement>('[data-slot="task-section-header"]'),
        )
          .sort(
            (a, b) => Number(a.dataset.transcriptItemIndex) - Number(b.dataset.transcriptItemIndex),
          )
          .map((heading) =>
            kind === "Project Chat"
              ? heading.querySelector('[aria-label^="Focus to-do:"]')?.textContent
              : heading.querySelector("h3")?.textContent,
          );
      const originalTopics = ["Research options", "Fix the build", "Research options"];
      expect(topicTitles()).toEqual(originalTopics);
      await repair(A);
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: `${headingAction}: Research options` }),
        ).toHaveLength(kind === "Project Chat" ? 1 : 3),
      );
      // Project Chat keeps one rail per contiguous task, retaining a distinct
      // saved subject inside it. Global chat keeps its original topic headings.
      if (kind === "Project Chat") {
        expect(topicTitles()).toEqual(["Research options"]);
        expect(screen.getByRole("heading", { name: "Fix the build" })).toBeDefined();
        // A turn without a to-do continues its subject as a topic, never under its own words.
        expect(screen.getByRole("heading", { name: "Research options" })).toBeDefined();
        expect(screen.queryByRole("heading", { name: /weather in Oslo/ })).toBeNull();
      } else expect(topicTitles()).toEqual(originalTopics);
      expect(screen.queryByRole("button", { name: `${headingAction}: Fix the build` })).toBeNull();
      await repair(B);
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: `${headingAction}: Research options` }),
        ).toHaveLength(2),
      );
    } finally {
      await engine.close();
    }
    expect(
      screen.getAllByRole("button", { name: `${headingAction}: Research options` }),
    ).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: `${headingAction}: Fix the build` })).toHaveLength(
      1,
    );
    const messageCount = f.view.container.querySelectorAll("[data-part-id]").length;
    await f.user.click(
      screen.getAllByRole("button", { name: `${headingAction}: Research options` })[0]!,
    );
    expect(f.mutateUser).not.toHaveBeenCalled();
    if (kind === "Project Chat") {
      expect(f.chat.todos.focusedItems.map(({ id }) => id)).toEqual([A]);
      await f.user.click(screen.getByRole("button", { name: "All messages" }));
    } else {
      expect(screen.getByRole("complementary", { name: "Workspace" })).toBeDefined();
    }
    expect(f.chat.todos.focusedItems).toEqual([]);
    const item = await f.read(A);
    await f.commit(
      projectTodos.update(f.scope, {
        id: A,
        expectedRevision: item.revision,
        title: "Startup findings",
        status: "Ready for review",
      }),
    );
    expect(
      screen.getAllByRole("button", { name: `${headingAction}: Startup findings` }),
    ).toHaveLength(2);
    const taskHeading = screen.getAllByRole("button", {
      name: `${headingAction}: Startup findings`,
    })[0]!.parentElement!;
    const label = within(taskHeading).getByRole("button", {
      name: /Change label for Startup findings/,
    });
    await f.user.click(label);
    expect(label.getAttribute("aria-expanded")).toBe("true");
    expect(f.mutateUser).not.toHaveBeenCalled();
    await f.user.keyboard("{Escape}");
    await f.user.click(
      within(taskHeading).getByRole("button", { name: "Mark done: Startup findings" }),
    );
    expect((await f.read(A)).state).toBe("done");
    for (const heading of screen.getAllByRole("button", {
      name: `${headingAction}: Startup findings`,
    }))
      expect(
        within(heading.parentElement!).getByRole("button", { name: "Reopen: Startup findings" }),
      ).toBeDefined();
    expect(f.view.container.querySelectorAll("[data-part-id]")).toHaveLength(messageCount);
    expect(
      screen.getAllByRole("button", { name: `${headingAction}: Startup findings` }),
    ).toHaveLength(2);

    // The very same durable projection must not enable task sections in an ordinary session.
    f.view.unmount();
    act(() =>
      applySnapshot(f.models.sessionCatalog, {
        sessions: [
          sessionSummary({ sessionId: "viewer", projectPath, workingDirectory: projectPath }),
        ],
        resolvedHasMoreByProject: {},
      }),
    );
    const ordinary = f.root.sessionRegistry.load("viewer", projectPath);
    act(() =>
      applyConversationSnapshot(ordinary.model, {
        sessionId: "viewer",
        sessionFile: "/viewer.jsonl",
        parts: attributed,
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      }),
    );
    ordinary.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
    const ordinaryView = render(
      <StoreProvider store={f.root}>
        <>
          <Chat
            store={ordinary.conversationSessionStore.chatStore}
            transcriptBehavior={projectTranscriptBehaviorFor(f.root, ordinary)}
            composerFocusEnabled={false}
          />
        </>
      </StoreProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getAllByText("Research options and Fix the build are names, not task associations."),
      ).toHaveLength(5),
    );
    expect(ordinaryView.container.querySelector('[data-slot="task-section-label"]')).toBeNull();
    ordinaryView.unmount();
  },
);

it.each(chats)(
  "groups consecutive incoming work by task and updates the existing rail after agent edits and session completion in %s",
  async (kind) => {
    await using f = await renderChat(kind);
    const headingAction = kind === "Project Chat" ? "Focus to-do" : "Show in To-do";
    // The Benchmark notice separates the source card from its exact original.
    // Keep both contiguous sections rather than regrouping the transcript.
    expect(screen.getAllByRole("button", { name: `${headingAction}: Fix the build` })).toHaveLength(
      2,
    );
    expect(
      screen.getAllByRole("button", { name: `${headingAction}: Research options` }),
    ).toHaveLength(1);
    const count = f.view.container.querySelectorAll("[data-part-id]").length;
    await f.commit(
      projectTodos.update(f.scope, {
        id: f.items.workerTodo.id,
        expectedRevision: 0,
        title: "Research engine options",
        status: "Ready for review",
      }),
    );
    expect(
      screen.getByRole("button", { name: `${headingAction}: Research engine options` }),
    ).toBeDefined();
    await f.commit(projectTodos.completeResolved(f.scope, [f.items.sessionTodo]));
    expect((await f.read(f.items.sessionTodo.id)).completion?.by).toBe("sessions");
    expect(await f.paneState("Fix the build")).toBe("done");
    await f.clickPane("Reopen", "Fix the build");
    expect((await f.read(f.items.sessionTodo.id)).state).toBe("open");
    expect(screen.getAllByRole("button", { name: `${headingAction}: Fix the build` })).toHaveLength(
      2,
    );
    expect(f.view.container.querySelectorAll("[data-part-id]")).toHaveLength(count);
  },
);

it.each(["Project Session", "Project Chat side chat", "Cake Chat side chat", "Cake Chat"] as const)(
  "hides every linked footer in %s even with shared Project Chat to-dos",
  async (kind) => {
    await using f = await renderChat(kind === "Cake Chat side chat" ? "Cake Chat" : "Project Chat");
    f.view.unmount();
    let model;
    let store;
    let behavior;
    if (kind === "Project Session") {
      act(() =>
        applySnapshot(f.models.sessionCatalog, {
          sessions: [
            sessionSummary({ sessionId: "viewer", projectPath, workingDirectory: projectPath }),
          ],
          resolvedHasMoreByProject: {},
        }),
      );
      const session = f.root.sessionRegistry.load("viewer", projectPath);
      model = session.model;
      store = session.conversationSessionStore.chatStore;
      behavior = projectTranscriptBehaviorFor(f.root, session);
    } else if (kind === "Project Chat side chat" || kind === "Cake Chat side chat") {
      const timestamp = new Date(0).toISOString();
      const thread = ReviewThread.create({
        parentSessionId: f.chat.sessionId,
        id: "side-thread",
        sidecarSessionId: cakeChatSideChatSessionId(1, f.chat.sessionId),
        workingDirectory: projectPath,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      thread.anchor = { ...thread.anchor, view: "session" };
      act(() => f.models.discussionCatalog(f.chat.sessionId).threads.push(thread));
      const side = f.chat.sideChats.discussionSession(thread.id)!;
      model = side.model;
      store = side.chatStore;
      behavior = nestedTranscriptBehaviorFor(
        f.root,
        store,
        cakeChatTranscriptBehaviorFor(f.root, f.chat),
      );
    } else {
      const chat = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
      model = chat.model;
      store = chat.conversationSessionStore.chatStore;
      behavior = cakeChatTranscriptBehaviorFor(f.root, chat);
    }
    // Deliberately retain the list and a Project Chat reference identity: neither
    // the shared owner nor the linked source is the displayed conversation.
    behavior = { ...behavior, todos: f.chat.todos, messageReferenceSessionId: f.chat.sessionId };
    act(() => {
      applyConversationSnapshot(model, {
        sessionId: store.id,
        sessionFile: "/viewer.jsonl",
        parts,
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      });
      store.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
    });
    const view = render(
      <StoreProvider store={f.root}>
        <>
          <Chat store={store} transcriptBehavior={behavior} composerFocusEnabled={false} />
        </>
      </StoreProvider>,
    );
    await waitFor(() =>
      expect(view.container.querySelector('[data-part-id="notice"]')).not.toBeNull(),
    );
    expect(
      view.container.querySelectorAll('[data-slot="session-message-card"]').length,
    ).toBeGreaterThan(3);
    // Notices and exact-original readers start collapsed; cover their open footers too.
    for (const button of view.container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="response-disclosure"][aria-expanded="false"]',
    ))
      await f.user.click(button);
    expect(view.container.querySelector('[data-slot="result-todo-done"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Mark done|Done|Reopen):/ })).toBeNull();
    await f.commit(projectTodos.completeResolved(f.scope, [f.items.sessionTodo]));
    expect((await f.read(f.items.sessionTodo.id)).completion?.by).toBe("sessions");
    expect(view.container.querySelector('[data-slot="result-todo-done"]')).toBeNull();
    expect(f.mutateUser).not.toHaveBeenCalled();
    view.unmount();
  },
);

it("opens global Cake Chat's To-do pane when its first item arrives, not on hydration", () => {
  using fixture = createRendererStoreFixture({});
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" }],
  });
  const chat = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const item = (id: string, title: string): ProjectTodo => ({
    id,
    title,
    description: `${title}.`,
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  });
  const project = (revision: number, items: ProjectTodo[]) =>
    act(() =>
      applyCakeChatTodosProjection(fixture.models.cakeChatTodos, {
        revision,
        state: {
          ...defaultApplicationState(),
          cakeChatTodos: { ...emptyProjectTodos(), items: structuredClone(items) },
        },
      }),
    );
  fixture.root.workspaceNavigatorStore.close();
  const first = item("00000000-0000-4000-8000-000000000001", "Research options");
  const second = item("00000000-0000-4000-8000-000000000002", "Fix the build");
  project(1, [second]);
  expect(chat.todos.visible).toBe(false);
  project(2, []);
  project(3, [first]);
  expect(chat.todos.visible).toBe(true);
  project(3, [first, second]); // Stale revisions are ignored.
  expect(chat.todos.openItems.map((candidate) => candidate.title)).toEqual(["Research options"]);
});
