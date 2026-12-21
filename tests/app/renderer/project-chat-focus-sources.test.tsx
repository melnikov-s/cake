/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import type { Client } from "../../../src/renderer/client/Client";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { applyPartUpdate } from "../../../src/renderer/reducers/SessionPartReducer";
import { projectRecord } from "./fixtures/catalog-fixtures";
import {
  createRendererStoreFixture,
  type RendererStoreFixtureOptions,
} from "./renderer-store-fixture";

const todoId = "510ee0f7-8879-4ec9-84bb-e495d3f993f2";
const projectChatId = `project-chat:${"a".repeat(64)}`;
const sourceSession = "6c69857e-67aa-4d03-919f-669c09e4e28a";
const entryId = "760bf863";
const ref = messageReference(sourceSession, entryId);
const title = "Baseline revisions, test locations and logs";
const source = { kind: "source", ref, title } as const;
const task = (associations: readonly ProjectTodo["associations"][number][] = []): ProjectTodo => ({
  id: todoId,
  title: "Older investigation",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations,
});
const message = (text: string, taskTodoId?: string): UiPart => ({
  id: text,
  kind: "text",
  text,
  role: "user",
  status: "complete",
  taskTodoId,
});

function renderFocus(item: ProjectTodo, client: RendererStoreFixtureOptions["client"]) {
  const fixture = createRendererStoreFixture({
    projects: [
      { ...projectRecord({ path: "/cake" }), todos: { ...emptyProjectTodos(), items: [item] } },
    ],
    client,
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: projectChatId, title: "Cake", projectPath: "/cake" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(projectChatId);
  const openSession = vi.fn();
  const view = render(
    <MarkdownLinkProvider actions={{ openSession, openExternalUrl: vi.fn() }}>
      <ChatTranscript
        store={session.conversationSessionStore.chatStore}
        behavior={{ todos: session.todos }}
      />
    </MarkdownLinkProvider>,
  );
  return {
    session,
    openSession,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

afterEach(cleanup);

it("opens Focus directly on a distant tagged turn after the initial Project Chat projection", async () => {
  const old = message("Distant tagged update", todoId);
  const finalPage = Promise.withResolvers<{ parts: UiPart[] }>();
  const history = vi.fn<Client["sessionChats"]["history"]>(async ({ cursor }) => {
    if (cursor === "7") return finalPage.promise;
    return { parts: [message(`Unrelated page ${cursor}`)], cursor: String(Number(cursor) + 1) };
  });
  using f = renderFocus(task(), { sessionChats: { history } });
  const { model, todos, conversationSessionStore } = f.session;
  act(() => {
    model.lifecycleObserved = true;
    todos.selectConversation(todoId);
  });
  expect(screen.getByText("Loading messages…")).toBeDefined();
  expect(screen.queryByText("No messages tagged to this to-do.")).toBeNull();
  act(() => {
    model.transcriptCurrent = true;
    model.historyCursor = "1";
    applyPartUpdate(model.parts, message("Recent unrelated turn"), projectChatId);
  });
  expect(screen.getByText("Checking earlier messages…")).toBeDefined();
  expect(model.earlierParts).toHaveLength(0);
  await act(async () => finalPage.resolve({ parts: [old] }));
  expect(await screen.findByText("Distant tagged update")).toBeDefined();
  expect(history.mock.calls.map(([request]) => request.cursor)).toEqual([
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "4",
    "5",
    "6",
  ]);
  expect(conversationSessionStore.chatStore.transcriptInteraction.selectedMessageId).toBe(old.id);
  expect(screen.queryByText(/^Unrelated page |^Recent unrelated turn$/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  act(() => todos.clearFocus());
  expect(model.uiParts.map((part) => part.id)).toEqual([
    old.id,
    ...[6, 5, 4, 3, 2, 1].map((i) => `Unrelated page ${i}`),
    "Recent unrelated turn",
  ]);
});

it("loads the beginning of a sliced range without showing neighboring work or loading a separate range", async () => {
  const range = { inputIds: ["a-input"], todoId };
  const tool = (id: string, taskFocus: UiPart["taskFocus"]): UiPart => ({
    id,
    kind: "tool",
    name: id,
    input: "",
    state: "success",
    taskFocus,
  });
  const own = tool("owned_lookup", range);
  const foreign = tool("unrelated_lookup", { inputIds: ["b-input"] });
  const input = { ...message("First prompt in the sliced range"), taskFocus: range };
  const previous = {
    ...message("Earlier separate range"),
    taskFocus: { inputIds: ["previous-a"], todoId },
  };
  const history = vi.fn<Client["sessionChats"]["history"]>(async ({ cursor }) =>
    cursor === "sliced"
      ? { parts: [input, own, foreign], cursor: "previous" }
      : { parts: [previous] },
  );
  using f = renderFocus(task(), { sessionChats: { history } });
  const { model, todos } = f.session;
  const reply: UiPart = {
    id: "a-reply",
    kind: "text",
    role: "assistant",
    text: "Latest reply",
    status: "complete",
    taskFocus: range,
  };
  act(() => {
    model.historyCursor = "sliced";
    applyPartUpdate(model.parts, reply, projectChatId);
    todos.selectConversation(todoId);
  });
  expect(await screen.findByText("First prompt in the sliced range")).toBeDefined();
  const log = document.querySelector('[data-slot="activity-group"]')!;
  await userEvent.setup().click(log.querySelector("summary")!);
  expect(log.querySelector('[data-part-id="owned_lookup"]')).not.toBeNull();
  expect(log.querySelector('[data-part-id="unrelated_lookup"]')).toBeNull();
  expect(screen.queryByText("Earlier separate range")).toBeNull();
  await userEvent.setup().click(await screen.findByRole("button", { name: "Show more" }));
  expect(await screen.findByText("Earlier separate range")).toBeDefined();
});

it.each(["readable", "denied", "wrong original"] as const)(
  "keeps a source-only Focus exact and navigable when the original is %s",
  async (outcome) => {
    const request = Promise.withResolvers<Awaited<ReturnType<Client["sessionChats"]["inspect"]>>>();
    const inspect = vi.fn<Client["sessionChats"]["inspect"]>(() => request.promise);
    using f = renderFocus(task([source]), { sessionChats: { inspect } });
    const originalText = "The linked original contains the baseline revisions.";
    const wrongText = "An unrelated message should never appear.";
    const local = message("Unrelated Project Chat message");
    act(() => {
      applyPartUpdate(f.session.model.parts, local, projectChatId);
      f.session.todos.selectConversation(todoId);
    });
    const linked = within(screen.getByRole("region", { name: "Linked sources" }));
    const open = linked.getByRole("link", { name: `Open source: ${title}` });
    expect(open.getAttribute("href")).toBe(ref);
    expect(linked.getByText("Loading original message")).toBeDefined();
    expect(inspect.mock.calls.map(([target]) => target)).toEqual([
      {
        sessionId: sourceSession,
        kind: "messages-read",
        entryId,
        offset: 0,
        maxChars: 20_000,
        presentation: "transcript",
      },
    ]);
    await act(async () => {
      if (outcome === "denied") request.reject(new Error("Source access denied"));
      else {
        const exact = outcome === "readable";
        const text = exact ? originalText : wrongText;
        request.resolve({
          message: {
            ref,
            link: ref,
            sessionId: sourceSession,
            entryId: exact ? entryId : "wrong-entry",
            parentId: null,
            timestamp: "2026-01-01T00:00:00Z",
            role: "assistant",
            active: true,
            inputRefs: [],
            hasImages: false,
          },
          text,
          totalChars: text.length,
          offset: 0,
          nextOffset: null,
          truncated: false,
        });
      }
    });
    if (outcome === "readable") {
      expect(await linked.findByText(originalText)).toBeDefined();
      expect(linked.getByText("Original message · assistant")).toBeDefined();
    } else {
      expect(await linked.findByText("Original message unavailable")).toBeDefined();
      expect(linked.queryByText(originalText)).toBeNull();
      expect(linked.queryByText(wrongText)).toBeNull();
    }
    expect(screen.queryByText("No messages tagged to this to-do.")).toBeNull();
    expect(screen.queryByText(local.id)).toBeNull();
    await userEvent.setup().click(open);
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith(sourceSession, entryId);
    expect(f.session.model.uiParts.map((part) => part.id)).toEqual([local.id]);
    act(() => f.session.todos.clearFocus());
    expect(screen.queryByRole("region", { name: "Linked sources" })).toBeNull();
    expect(screen.getAllByText(local.id).length).toBeGreaterThan(0);
  },
);
