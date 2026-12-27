/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, toSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { Chat } from "../../../src/renderer/components/chat";
import { ProjectTodosPanel } from "../../../src/renderer/components/project-todos-panel";
import { ProjectTodoSelectionBar } from "../../../src/renderer/components/project-todo-selection-bar";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";

const task = (id: string, title: string): ProjectTodo => ({
  id,
  title,
  description: `${title} original description`,
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});

it("shows a first send immediately, isolates pending work across switches and restores a rejected draft", async () => {
  const a = task("00000000-0000-4000-8000-000000000011", "Empty");
  const b = task("00000000-0000-4000-8000-000000000012", "Other");
  const gate = Promise.withResolvers<TurnId>();
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(() => gate.promise);
  using f = createRendererStoreFixture({
    client: { sessionChats: { prompt }, cakeChats: { open: async () => undefined } },
  });
  const sessionId = CAKE_CHAT_SESSION_ID;
  applySnapshot(f.models.cakeChatTodos, { todos: { ...emptyProjectTodos(), items: [a, b] } });
  applySnapshot(f.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId, title: "Cake Chat" }],
  });
  const owner = f.root.cakeChatCollectionStore.registry.load(sessionId);
  f.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
  await f.root.navigationStore.openCakeChat(sessionId);
  owner.model.observedSnapshotRevision = 1;
  owner.todos.open();
  const chat = owner.conversationSessionStore.chatStore;
  const view = render(
    <StoreProvider store={f.root}>
      <Chat store={chat} composerFocusEnabled={false} transcriptBehavior={{ todos: owner.todos }} />
      <ProjectTodosPanel store={owner.todos} />
    </StoreProvider>,
  );
  try {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Empty" }));
    const text = "What is the weather in Osaka?";
    let submission: ReturnType<typeof chat.submit>;
    await act(async () => {
      submission = chat.submit(text);
    });
    expect(await screen.findByText(text, { selector: ".transcript *" })).toBeDefined();
    expect(prompt.mock.calls[0]![0].selectedTodoId).toBe(a.id);
    await user.click(screen.getByRole("button", { name: "Other" }));
    expect(screen.queryByText(text, { selector: ".transcript *" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Empty" }));
    expect(screen.getByText(text, { selector: ".transcript *" })).toBeDefined();
    await act(async () => {
      gate.reject(new Error("This to-do is unavailable"));
      await submission;
    });
    expect(chat.draft).toBe(text);
    expect(screen.queryByText(text, { selector: ".transcript *" })).toBeNull();
    expect(chat.parts).toHaveLength(0);
  } finally {
    view.unmount();
  }
});

it.each([CAKE_CHAT_SESSION_ID, `project-chat:${"a".repeat(64)}`])(
  "captures selection before admission and preserves explicit replies on switch, failure and removal in %s",
  async (sessionId) => {
    const a = task("00000000-0000-4000-8000-000000000011", "Task A");
    const b = task("00000000-0000-4000-8000-000000000012", "Task B");
    const projectChat = sessionId !== CAKE_CHAT_SESSION_ID;
    const originalDescription = b.description;
    const admitted = Promise.withResolvers<TurnId>();
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(() => admitted.promise);
    let todos = { ...emptyProjectTodos(), items: [a, b] };
    const olderAnswer = {
      kind: "text",
      id: "old",
      entryId: "old-entry",
      role: "assistant",
      text: "Older answer",
      status: "complete",
      taskTodoId: a.id,
    } as const;
    const project = () => ({ ...projectRecord({ path: "/project" }), todos });
    using f = createRendererStoreFixture({
      projects: [
        sessionId === CAKE_CHAT_SESSION_ID ? projectRecord({ path: "/project" }) : project(),
      ],
      client: {
        sessionChats: { prompt },
        cakeChats: { open: async () => undefined },
        projectTodos: {
          mutateUser: async ({ mutation }) => {
            if (mutation._tag !== "Select") throw new Error("Unexpected mutation");
            todos = { ...todos, selectedId: mutation.selectedId };
            publishTodos();
            return todos;
          },
          focus: async ({ id }) => ({
            ranges: id === a.id ? [{ id: "older", sessionId, parts: [olderAnswer] }] : [],
            before: null,
            linkedRefs: [],
          }),
        },
      },
    });
    function publishTodos() {
      if (sessionId === CAKE_CHAT_SESSION_ID) applySnapshot(f.models.cakeChatTodos, { todos });
      else applySnapshot(f.models.projects, { projects: [project()] });
    }
    publishTodos();
    const collection = f.root.cakeChatCollectionStore;
    applySnapshot(f.models.cakeChatCatalog, {
      loaded: true,
      sessions: [
        {
          sessionId,
          title: "Chat",
          ...(sessionId === CAKE_CHAT_SESSION_ID ? {} : { projectPath: "/project" }),
        },
      ],
    });
    const owner = collection.registry.load(sessionId);
    collection.pendingSessions.markMaterialized(sessionId);
    applyConversationUpdate(owner.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        sessionId,
        sessionFile: "/chat.sqlite",
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: true,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
        parts: [
          olderAnswer,
          {
            kind: "text",
            id: "new",
            entryId: "new-entry",
            role: "user",
            text: "New question",
            status: "complete",
          },
        ],
      },
    });
    await f.root.navigationStore.openCakeChat(sessionId);
    owner.todos.open();
    const chat = owner.conversationSessionStore.chatStore;
    chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
    const view = render(
      <StoreProvider store={f.root}>
        <>
          <ProjectTodoSelectionBar todos={owner.todos} />
          <Chat
            store={chat}
            embedded
            composerFocusEnabled={false}
            transcriptBehavior={{ todos: owner.todos, canReplyToMessage: true }}
          />
          <aside aria-label="To-do">
            <ProjectTodosPanel store={owner.todos} />
          </aside>
        </>
      </StoreProvider>,
    );
    try {
      const user = userEvent.setup();
      const panel = within(screen.getByRole("complementary", { name: "To-do" }));
      const focusA = () => panel.getByRole("button", { name: "Task A" });
      await user.click(focusA());
      expect(focusA().getAttribute("aria-pressed")).toBe("true");
      const shellBefore = toSnapshot(f.root.appShellStore);
      await user.click(panel.getByRole("button", { name: "Attach to-do as context: Task B" }));
      expect(toSnapshot(f.root.appShellStore)).toEqual(shellBefore);
      expect(focusA().getAttribute("aria-pressed")).toBe("true");
      expect(panel.getByRole("button", { name: "Task B" }).getAttribute("aria-pressed")).toBe(
        "false",
      );
      expect(panel.getByRole("button", { name: "Mark done: Task B" })).toBeDefined();
      expect(screen.getByRole("button", { name: "Remove To-do · Task B" })).toBeDefined();
      await user.click(screen.getByRole("button", { name: "All messages" }));
      expect(screen.getByRole("button", { name: "Remove To-do · Task B" })).toBeDefined();
      await user.click(focusA());
      await user.click(screen.getByRole("button", { name: "Remove To-do · Task B" }));
      expect(focusA().getAttribute("aria-pressed")).toBe("true");

      // Message replies summarize the quote without changing the draft or removal path.
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "Keep my draft" } });
      await user.click(screen.getByRole("button", { name: "Reply to message" }));
      expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("Keep my draft");
      expect(
        screen.getByRole("button", { name: "Preview quoted message: Older answer" }),
      ).toBeDefined();
      await user.click(screen.getByRole("button", { name: "Remove Reply to message" }));
      await user.click(panel.getByRole("button", { name: "Attach to-do as context: Task B" }));
      // In Project Chat an explicit attachment from All messages still queues on the
      // permanent chat. A filtered reply would instead start a dedicated Focus.
      const clear = () => user.click(screen.getByRole("button", { name: "All messages" }));
      if (projectChat) await clear();
      await user.click(screen.getByRole("button", { name: "Send" }));
      expect(prompt).toHaveBeenCalledTimes(1);
      const submitted = prompt.mock.calls[0]![0];
      expect(submitted.text).toBe("Keep my draft");
      expect(submitted.selectedTodoId).toBe(projectChat ? b.id : a.id);
      expect(submitted.attachments).toEqual([
        {
          kind: "text",
          name: "To-do · Task B",
          text: expect.stringContaining(originalDescription),
        },
      ]);
      expect(screen.queryByRole("button", { name: "Remove To-do · Task B" })).toBeNull();
      expect(screen.getByRole("list", { name: "Queued prompts" })).toBeDefined();
      if (projectChat) await user.click(focusA());
      expect(focusA().getAttribute("aria-pressed")).toBe("true");

      // A different next-message attachment and later live edits cannot rewrite the queued snapshot.
      await user.click(panel.getByRole("button", { name: "Attach to-do as context: Task A" }));
      await user.click(panel.getByRole("button", { name: "Task B" }));
      act(() => {
        todos = { ...todos, items: [a, { ...b, description: "Changed after send", revision: 1 }] };
        publishTodos();
      });
      await act(async () => admitted.resolve(TurnId.make("10000000-0000-4000-8000-000000000001")));
      expect(screen.getByRole("button", { name: "Remove To-do · Task A" })).toBeDefined();
      expect(submitted.attachments).toEqual([
        {
          kind: "text",
          name: "To-do · Task B",
          text: expect.stringContaining(originalDescription),
        },
      ]);
      expect(submitted.attachments[0]).not.toEqual(
        expect.objectContaining({ text: expect.stringContaining("Changed after send") }),
      );

      if (projectChat) await clear();
      prompt.mockRejectedValueOnce(new Error("Admission failed"));
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "Retry this" } });
      await user.click(screen.getByRole("button", { name: "Send" }));
      expect(prompt).toHaveBeenCalledTimes(2);
      expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("Retry this");
      expect(screen.getByRole("button", { name: "Remove To-do · Task A" })).toBeDefined();
      expect(prompt.mock.calls[1]![0].selectedTodoId).toBe(projectChat ? a.id : b.id);
      if (projectChat) await user.click(panel.getByRole("button", { name: "Task B" }));
      expect(panel.getByRole("button", { name: "Task B" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      expect(prompt.mock.calls[1]![0].attachments).toEqual([
        {
          kind: "text",
          name: "To-do · Task A",
          text: expect.stringContaining("Task A original description"),
        },
      ]);
      await user.click(screen.getByRole("button", { name: "All messages" }));
      // The failed quote remains attached with its target, independent of the current view.
      const send = async (text: string) => {
        fireEvent.change(screen.getByRole("combobox"), { target: { value: text } });
        await user.click(screen.getByRole("button", { name: "Send" }));
        const request = prompt.mock.calls.at(-1)![0];
        expect(request.text).toBe(text);
        return request;
      };
      expect((await send("Retry from All messages")).selectedTodoId).toBe(a.id);
      const attach = (title: string) =>
        user.click(panel.getByRole("button", { name: `Attach to-do as context: ${title}` }));
      await attach(b.title);
      const direct = await send("What can we do about this?");
      expect(direct.selectedTodoId).toBe(b.id);
      expect(direct.attachments).toEqual([
        {
          kind: "text",
          name: "To-do · Task B",
          text: expect.stringContaining("Changed after send"),
        },
      ]);
      expect(owner.todos.focusedItems).toEqual([]);
      await attach(b.title);
      await user.click(screen.getByRole("button", { name: "Remove To-do · Task B" }));
      expect((await send("No attachment")).selectedTodoId).toBeUndefined();
      await user.click(screen.getByRole("button", { name: "Reply to message" }));
      expect((await send("Reply to the previous answer")).selectedTodoId).toBe(a.id);
      await attach(a.title);
      await attach(b.title);
      const mixed = await send("Compare both");
      expect(mixed.selectedTodoId).toBeNull();
      expect(mixed.attachments).toHaveLength(2);
      // Matching names and payloads alone (or metadata from another composer) are not choices.
      act(() =>
        owner.conversationSessionStore.composerStore.draftStore.appendAttachments(
          direct.attachments,
        ),
      );
      expect((await send("Pasted text")).selectedTodoId).toBeUndefined();
      act(() =>
        owner.conversationSessionStore.composerStore.draftStore.addReplyContext(
          "Quote",
          "Other chat",
          { sessionId: "other", id: a.id },
        ),
      );
      expect((await send("Different chat")).selectedTodoId).toBeUndefined();
    } finally {
      view.unmount();
    }
  },
);
