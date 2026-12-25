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
import { installHistoryEdges } from "./history-edges";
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
const message = (text: string, taskTodoId?: string): Extract<UiPart, { kind: "text" }> => ({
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

it("opens directly on the shared range without replacing or advancing the local transcript", async () => {
  const old = message("Distant tagged update", todoId);
  const finalPage = Promise.withResolvers<Awaited<ReturnType<Client["projectTodos"]["focus"]>>>();
  const focus = vi.fn<Client["projectTodos"]["focus"]>(() => finalPage.promise);
  const history = vi.fn<Client["sessionChats"]["history"]>();
  using f = renderFocus(task(), { projectTodos: { focus }, sessionChats: { history } });
  const { model, todos } = f.session;
  act(() => {
    model.lifecycleObserved = true;
    todos.selectConversation(todoId);
  });
  expect(screen.getByText("Loading to-do messages")).toBeDefined();
  expect(screen.queryByText("No messages yet for this to-do.")).toBeNull();
  act(() => {
    model.transcriptCurrent = true;
    model.historyCursor = "1";
    applyPartUpdate(model.parts, message("Recent unrelated turn"), projectChatId);
  });
  expect(model.earlierParts).toHaveLength(0);
  await act(async () =>
    finalPage.resolve({
      ranges: [{ id: "1", sessionId: projectChatId, parts: [old] }],
      before: null,
      linkedRefs: [],
    }),
  );
  expect(await screen.findByText("Distant tagged update")).toBeDefined();
  expect(focus).toHaveBeenCalled();
  for (const [request] of focus.mock.calls)
    expect(request).toEqual({ sessionId: projectChatId, scope: "/cake", id: todoId });
  expect(history).not.toHaveBeenCalled();
  expect(screen.queryByText("Recent unrelated turn")).toBeNull();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  act(() => todos.clearFocus());
  expect(screen.getAllByText("Recent unrelated turn").length).toBeGreaterThan(0);
  expect(model.uiParts.map((part) => part.id)).toEqual(["Recent unrelated turn"]);
  expect(model.historyCursor).toBe("1");
});

it("shows the running reply after the saved messages, and pages to older ones", async () => {
  const edges = installHistoryEdges();
  const saved = (text: string) => ({
    ...message(text, todoId),
    id: `saved:${text}`,
    entryId: text,
  });
  const focus = vi.fn<Client["projectTodos"]["focus"]>(async ({ before }) =>
    before
      ? {
          ranges: [{ id: "older", sessionId: projectChatId, parts: [saved("Earlier message")] }],
          before: null,
          linkedRefs: [],
        }
      : {
          ranges: [
            {
              id: "newer",
              sessionId: projectChatId,
              parts: [
                saved("Saved question"),
                // Its session has not given it an ID yet.
                { ...saved("Running question"), entryId: undefined },
              ],
            },
          ],
          before: "2-2",
          linkedRefs: [],
        },
  );
  using f = renderFocus(task(), { projectTodos: { focus } });
  const { model, todos } = f.session;
  const tool = (id: string): UiPart => ({
    id,
    kind: "tool",
    name: id,
    input: "",
    state: "success",
  });
  act(() => {
    model.streaming = true;
    for (const part of [
      { ...message("Other topic"), taskTodoId: null, topic: { id: "topic-a", title: "Other" } },
      tool("unrelated_lookup"),
      message("Running question", todoId),
      tool("owned_lookup"),
      {
        ...message("Reply in progress", todoId),
        role: "assistant" as const,
        status: "streaming" as const,
      },
    ])
      applyPartUpdate(model.parts, part, projectChatId);
    todos.selectConversation(todoId);
  });
  expect(await screen.findByText("Saved question")).toBeDefined();
  expect(screen.getAllByText("Running question")).toHaveLength(1);
  expect(screen.getByText("Reply in progress")).toBeDefined();
  expect(screen.queryByText("Other topic")).toBeNull();
  const log = document.querySelector('[data-slot="activity-group"]')!;
  await userEvent.setup().click(log.querySelector("summary")!);
  expect(log.querySelector('[data-part-id="owned_lookup"]')).not.toBeNull();
  expect(log.querySelector('[data-part-id="unrelated_lookup"]')).toBeNull();
  expect(screen.queryByText("Earlier message")).toBeNull();
  await edges.reach("earlier");
  expect(await screen.findByText("Earlier message")).toBeDefined();
  expect(focus.mock.calls.at(-1)?.[0].before).toBe("2-2");
});

it.each(["readable", "denied", "wrong original"] as const)(
  "keeps a source-only Focus exact and navigable when the original is %s",
  async (outcome) => {
    const request =
      Promise.withResolvers<Awaited<ReturnType<Client["projectTodos"]["focusSource"]>>>();
    const focusSource = vi.fn<Client["projectTodos"]["focusSource"]>(() => request.promise);
    using f = renderFocus(task([source]), {
      projectTodos: {
        focus: async () => ({ ranges: [], before: null, linkedRefs: [ref] }),
        focusSource,
      },
    });
    const originalText = "The linked original contains the baseline revisions.";
    const wrongText = "An unrelated message should never appear.";
    const local = message("Unrelated Project Chat message");
    act(() => {
      applyPartUpdate(f.session.model.parts, local, projectChatId);
      f.session.todos.selectConversation(todoId);
    });
    const linked = within(await screen.findByRole("region", { name: "Linked sources" }));
    const open = linked.getByRole("link", { name: `Open source: ${title}` });
    expect(open.getAttribute("href")).toBe(ref);
    expect(linked.getByText("Loading original message")).toBeDefined();
    expect(focusSource.mock.calls.map(([target]) => target)).toEqual([
      { sessionId: projectChatId, scope: "/cake", id: todoId, ref, offset: 0 },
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
      expect(linked.getByText("Original message from assistant")).toBeDefined();
    } else {
      expect(await linked.findByText("Original message unavailable")).toBeDefined();
      expect(linked.queryByText(originalText)).toBeNull();
      expect(linked.queryByText(wrongText)).toBeNull();
    }
    expect(screen.queryByText("No messages yet for this to-do.")).toBeNull();
    expect(screen.queryByText(local.id)).toBeNull();
    await userEvent.setup().click(open);
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith(sourceSession, entryId);
    expect(f.session.model.uiParts.map((part) => part.id)).toEqual([local.id]);
    act(() => f.session.todos.clearFocus());
    expect(screen.queryByRole("region", { name: "Linked sources" })).toBeNull();
    expect(screen.getAllByText(local.id).length).toBeGreaterThan(0);
  },
);
