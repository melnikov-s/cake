/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { StoreProvider } from "r-state-tree/react";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { Chat } from "../../../src/renderer/components/chat";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ContextInspection } from "../../../src/contracts/conversations/context-inspection";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import { ContextInspector } from "../../../src/renderer/components/context-inspector";
import type { Client } from "../../../src/renderer/client/Client";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";

afterEach(cleanup);

/** Startup reconciles the global chat by exact lookup; these readers browse a started one. */
const startedCakeChat = {
  lookup: async () => ({
    sessionId: CAKE_CHAT_SESSION_ID,
    title: "Cake Chat",
    createdAt: "2026-01-01T00:00:00Z",
    modifiedAt: "2026-01-01T00:00:00Z",
    messageCount: 2,
    unstarted: false,
    resolved: false,
    unread: false,
    running: false,
  }),
};

const withEmptyTopics =
  (inspect: Client["sessionChats"]["inspect"]): Client["sessionChats"]["inspect"] =>
  (input, options) =>
    input.kind === "topic-memory"
      ? Promise.resolve({ _tag: "List", current: null, topics: [], nextBefore: null })
      : inspect(input, options);

it("does not acquire an unsent chat and reads its Pi context once materialized", async () => {
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockResolvedValue(toJsonValue(context));
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { inspect: withEmptyTopics(inspect) } },
  });
  const pending = fixture.root.cakeChatCollectionStore.pendingSessions;
  pending.create(CAKE_CHAT_SESSION_ID);
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID)
      .conversationSessionStore.contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    await screen.findByText("No assembled context yet.");
    expect(screen.getByText("≈0 tokens · current text")).toBeTruthy();
    expect(inspect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Reset context" }).hasAttribute("disabled")).toBe(
      true,
    );
    act(() => pending.markMaterialized(CAKE_CHAT_SESSION_ID));
    expect(screen.getByRole("button", { name: "Reset context" }).hasAttribute("disabled")).toBe(
      false,
    );
    await user.click(screen.getByRole("button", { name: "Refresh context" }));
    await screen.findByRole("button", { name: "The current compressed summary" });
    expect(inspect).toHaveBeenCalledExactlyOnceWith(
      { sessionId: CAKE_CHAT_SESSION_ID, kind: "context-outline" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  } finally {
    view.unmount();
  }
});

it("keeps the permanent-chat compaction action out of ordinary Project Session context", async () => {
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockResolvedValue(toJsonValue(context));
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "ordinary-session", projectPath: "/project" })],
    client: { sessionChats: { inspect } },
  });
  const store = fixture.root.sessionRegistry.load("ordinary-session", "/project")
    .conversationSessionStore.contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByRole("button", { name: "The current compressed summary" });
    expect(screen.queryByRole("button", { name: "Reset context" })).toBeNull();
  } finally {
    view.unmount();
  }
});

it("distinguishes loading, failed reads and true emptiness, then refreshes real context", async () => {
  const pending = Promise.withResolvers<JsonValue>();
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ sources: [] })
    .mockResolvedValue(toJsonValue(context));
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { inspect: withEmptyTopics(inspect) }, cakeChats: startedCakeChat },
  });
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID)
      .conversationSessionStore.contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    expect(screen.getByRole("status", { name: "Loading context" })).toBeTruthy();
    expect(screen.queryByText(/tokens · current text/)).toBeNull();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
    await act(async () => pending.reject(new Error("Pi context read failed")));
    expect((await screen.findByRole("alert")).textContent).toContain("Pi context read failed");
    expect(screen.queryByText(/tokens · current text/)).toBeNull();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No assembled context yet.");
    expect(screen.getByText("≈0 tokens · current text")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Refresh context" }));
    await screen.findByRole("button", { name: "The current compressed summary" });
    expect(screen.getByText("≈27 tokens · current text")).toBeTruthy();
  } finally {
    view.unmount();
  }
});

it("routes selection changes to the new conversation and ignores the previous late response", async () => {
  const pending = Promise.withResolvers<JsonValue>();
  const nextId = projectChatSessionId("/project");
  const topics = {
    sources: [{ id: "topics", title: "Project topic recall", text: '{"active":[]}' }],
  };
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async ({ sessionId, kind }) => {
    if (kind === "topic-memory")
      return { _tag: "List", current: null, topics: [], nextBefore: null };
    return sessionId === nextId
      ? topics
      : kind === "context-outline"
        ? pending.promise
        : { sources: [] };
  });
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: { sessionChats: { inspect }, cakeChats: startedCakeChat },
  });
  const global =
    fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID)
      .conversationSessionStore.contextInspectorStore;
  const project =
    fixture.root.cakeChatCollectionStore.registry.load(nextId).conversationSessionStore
      .contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={global} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    view.rerender(<ContextInspector store={project} />);
    expect(inspect.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByText("No open topics yet.");
    await user.click(screen.getByRole("button", { name: "Model context" }));
    await screen.findByRole("button", { name: "Project topic recall" });
    expect(inspect.mock.calls.map(([input]) => input.kind)).toEqual([
      "topic-memory",
      "context-outline",
      "topic-memory",
      "context-outline",
    ]);
    expect(screen.getByRole("button", { name: "Reset context" })).toBeTruthy();
    await act(async () => pending.resolve({ sources: [] }));
    expect(screen.getByRole("button", { name: "Project topic recall" })).toBeTruthy();
    expect(screen.queryByText("No assembled context yet.")).toBeNull();
  } finally {
    view.unmount();
  }
});

it("pages available topics and dialogue on demand, reads originals, and keeps model context separate", async () => {
  const sessionId = projectChatSessionId("/project");
  const current = { id: "topic-14", title: "Database cutover", state: "active" };
  const resolved = { id: "topic-2", title: "Legacy API retirement", state: "resolved" };
  const first = {
    sessionId,
    entryId: "14",
    ref: `cake://session/${encodeURIComponent(sessionId)}?message=14`,
    role: "user",
    timestamp: "2026-05-08T10:03:00.000Z",
    text: "Confirm the cutoff",
    offset: 0,
    totalChars: 35,
    nextOffset: 18,
  };
  const cursor = { sessionId, entryId: "14", position: 14 };
  const delayed = Promise.withResolvers<JsonValue>();
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (request): Promise<JsonValue> => {
    if (request.kind === "context-outline")
      return {
        sources: [{ id: "model-entry", title: "Committed prompt", text: "Live context only" }],
      };
    const query = request.topicMemory;
    switch (query?._tag) {
      case "List":
        return query.state === "resolved"
          ? { _tag: "List", current: null, topics: [resolved], nextBefore: null }
          : {
              _tag: "List",
              current,
              topics: query.before
                ? [{ id: "topic-3", title: "Rate limits", state: "active" }]
                : [],
              nextBefore: query.before ? null : 10,
            };
      case "History":
        if (query.topicId === resolved.id) return delayed.promise;
        return {
          _tag: "History",
          passages: query.after
            ? [
                {
                  ...first,
                  role: "assistant",
                  ref: first.ref.replace("=14", "=15"),
                  entryId: "15",
                  text: "Cutover begins Friday at 17:00 UTC.",
                  nextOffset: null,
                },
              ]
            : [first],
          nextAfter: query.after ? null : cursor,
        };
      case "Original":
        return {
          _tag: "Original",
          passage:
            query.ref === first.ref
              ? { ...first, text: "Confirm the cutoff before signing off.", nextOffset: null }
              : null,
        };
      default:
        throw new Error("Unexpected inspection request");
    }
  });
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: { sessionChats: { inspect }, cakeChats: startedCakeChat },
  });
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(sessionId).conversationSessionStore
      .contextInspectorStore;
  const user = userEvent.setup();
  render(<ContextInspector store={store} usage />);
  expect(inspect).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await screen.findByRole("button", { name: "Database cutover Current" });
  expect(inspect.mock.calls.map(([request]) => request.topicMemory?._tag)).toEqual(["List"]);
  expect(screen.queryByText("Live context only")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Load more topics" }));
  await screen.findByRole("button", { name: "Rate limits" });
  await user.click(screen.getByRole("button", { name: "Database cutover Current" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Database cutover" }));
  await screen.findByText("Confirm the cutoff…");
  expect(screen.getByRole("heading", { name: "Project Chat" })).toBeTruthy();
  expect(screen.getByText("User")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Read original" }));
  await screen.findByText("Confirm the cutoff before signing off.");
  await user.click(screen.getByRole("button", { name: "Load more dialogue" }));
  await screen.findByText("Cutover begins Friday at 17:00 UTC.");
  await user.click(screen.getByRole("button", { name: "Read original" }));
  await screen.findByText("Original message is no longer available.");
  expect(inspect.mock.calls.map(([request]) => request.topicMemory?._tag)).toEqual([
    "List",
    "List",
    "History",
    "Original",
    "History",
    "Original",
  ]);
  await user.click(screen.getByRole("button", { name: "All topics" }));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Database cutover Current" }),
  );
  await user.click(screen.getByRole("button", { name: "Closed" }));
  await user.click(await screen.findByRole("button", { name: "Legacy API retirement" }));
  const historySignal = inspect.mock.calls.at(-1)?.[1]?.signal;
  await user.click(screen.getByRole("button", { name: "All topics" }));
  expect(historySignal?.aborted).toBe(true);
  await act(async () => delayed.resolve({ _tag: "History", passages: [first], nextAfter: null }));
  expect(screen.queryByRole("region", { name: "Topic history" })).toBeNull();
  expect(screen.queryByText("Confirm the cutoff…")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Model context" }));
  await user.click(await screen.findByRole("button", { name: "Committed prompt" }));
  expect(screen.getByText("Live context only")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Legacy API retirement" })).toBeNull();
});

it("closes a topic from its history, then lists it under Closed, and explains a failure", async () => {
  const sessionId = projectChatSessionId("/project");
  let state: "active" | "resolved" = "active";
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(
    async ({ topicMemory }): Promise<JsonValue> => {
      const topic = { id: "topic-14", title: "Database cutover", state };
      return topicMemory?._tag === "List"
        ? {
            _tag: "List",
            current: null,
            topics: topicMemory.state === state ? [topic] : [],
            nextBefore: null,
          }
        : { _tag: "History", passages: [], nextAfter: null };
    },
  );
  const setTopicState = vi
    .fn<Client["sessionChats"]["setTopicState"]>()
    .mockRejectedValueOnce(new Error("The chat is unavailable"))
    .mockImplementation(async (change) => {
      state = change.state;
    });
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: { sessionChats: { inspect, setTopicState }, cakeChats: startedCakeChat },
  });
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(sessionId).conversationSessionStore
      .contextInspectorStore;
  const user = userEvent.setup();
  render(<ContextInspector store={store} />);
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await user.click(await screen.findByRole("button", { name: "Database cutover" }));
  await user.click(screen.getByRole("button", { name: "Close topic" }));
  expect(await screen.findByText("The chat is unavailable")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Close topic" }));
  await screen.findByRole("button", { name: "Reopen topic" });
  expect(setTopicState).toHaveBeenLastCalledWith(
    { sessionId, topicId: "topic-14", state: "resolved" },
    expect.anything(),
  );
  expect(screen.queryByText("The chat is unavailable")).toBeNull();
  await user.click(screen.getByRole("button", { name: "All topics" }));
  await screen.findByText("No open topics yet.");
  await user.click(screen.getByRole("button", { name: "Closed" }));
  await screen.findByRole("button", { name: "Database cutover" });
});

const context: ContextInspection = {
  sources: [
    { id: "system", title: "System prompt", text: "Literal **instructions** and <tags>." },
    {
      id: "instructions",
      title: "AGENTS.md",
      source: "/project/AGENTS.md",
      text: "Included file contents",
    },
    { id: "tools", title: "Tools", text: "Tool declarations" },
    {
      id: "memory",
      title: "Memory",
      children: [
        {
          id: "memory-0",
          title: "The current compressed summary",
          kind: "summary",
          detail: { entryId: "summary" },
        },
      ],
    },
  ],
};
const older: ContextInspection = {
  sources: [
    {
      id: "earlier-a",
      title: "Earlier summary A",
      kind: "summary",
      detail: { entryId: "branch-a" },
    },
    {
      id: "earlier-b",
      title: "Earlier summary B",
      kind: "summary",
      detail: { entryId: "branch-b" },
    },
  ],
};
const baseline: ContextInspection = {
  sources: [
    {
      id: "leaf-a",
      title: "Summary of one original",
      kind: "summary",
      detail: { entryId: "leaf-a" },
    },
    {
      id: "leaf-b",
      title: "Another original summary",
      kind: "summary",
      detail: { entryId: "leaf-b" },
    },
  ],
};
const originals: ContextInspection = {
  sources: [
    { id: "original-1", title: "You", text: "Keep it quiet and simple.", kind: "original" },
    {
      id: "original-2",
      title: "Assistant",
      text: "I will use disclosure triangles.",
      kind: "original",
    },
  ],
};

it.each(["project-chat", "global"])(
  "browses %s sources and nested source detail as literal, read-only detail",
  async (scope) => {
    const currentDetail = { entryId: "summary" };
    const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (input) => {
      if (input.kind === "context-outline") return toJsonValue(context);
      if (input.kind === "memory-detail")
        return toJsonValue(
          input.entryId === "summary" ? older : input.entryId === "branch-a" ? baseline : originals,
        );
      throw new Error("The context reader must not run agent commands");
    });
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
      client: { sessionChats: { inspect: withEmptyTopics(inspect) }, cakeChats: startedCakeChat },
    });
    const sessionId = scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project");
    const owner = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
    const store = owner.conversationSessionStore.contextInspectorStore;
    const user = userEvent.setup();
    const view = render(
      <StoreProvider store={fixture.root}>
        <Chat store={owner.conversationSessionStore.chatStore} />
      </StoreProvider>,
    );
    try {
      await user.click(screen.getByRole("button", { name: "Browse context" }));
      await user.click(screen.getByRole("button", { name: "Model context" }));
      await screen.findByRole("button", { name: "The current compressed summary" });
      expect(screen.getByText("≈27 tokens · current text").getAttribute("title")).toContain(
        "Includes active summaries; excludes earlier detail",
      );
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(inspect.mock.calls[0]?.[0]).toEqual({ sessionId, kind: "context-outline" });
      await user.click(screen.getByRole("button", { name: "System prompt" }));
      expect(screen.getByText("Literal **instructions** and <tags>.").textContent).toBe(
        "Literal **instructions** and <tags>.",
      );
      expect(document.querySelector("strong")).toBeNull();
      await user.click(screen.getByRole("button", { name: "AGENTS.md" }));
      expect(screen.getByText("Included file contents")).toBeTruthy();
      expect(inspect).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
      await screen.findByRole("button", { name: "Earlier summary A" });
      await user.click(screen.getByRole("button", { name: "Earlier summary A" }));
      await screen.findByRole("button", { name: "Summary of one original" });
      await user.click(screen.getByRole("button", { name: "Summary of one original" }));
      await screen.findByText("Keep it quiet and simple.");
      expect(screen.getAllByText("Original")).toHaveLength(2);
      expect(screen.getByText("I will use disclosure triangles.")).toBeTruthy();
      expect(inspect.mock.calls.map(([input]) => input.kind)).toEqual([
        "context-outline",
        "memory-detail",
        "memory-detail",
        "memory-detail",
      ]);
      expect(inspect.mock.calls[1]?.[0]).toEqual({
        sessionId,
        kind: "memory-detail",
        ...currentDetail,
      });
      const earlierDetail = { entryId: "branch-a" };
      expect(inspect.mock.calls[2]?.[0]).toEqual({
        sessionId,
        kind: "memory-detail",
        ...earlierDetail,
      });
      await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
      await user.click(screen.getByRole("button", { name: "The current compressed summary" }));
      expect(inspect.mock.calls[3]?.[0]).toEqual({
        sessionId,
        kind: "memory-detail",
        entryId: "leaf-a",
      });
      expect(inspect).toHaveBeenCalledTimes(4);
      expect(screen.getByText("≈27 tokens · current text")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Close context" }));
      expect(screen.queryByText(/tokens · current text/)).toBeNull();
      expect(store.sources).toEqual([]);
      expect(store.details).toEqual({});
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Browse context" }));
    } finally {
      view.unmount();
    }
  },
);

it("offers retry for failed history without losing the current summary", async () => {
  let failed = false;
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (input) => {
    if (input.kind === "context-outline") return toJsonValue(context);
    if (!failed) {
      failed = true;
      throw new Error("Earlier detail unavailable");
    }
    return toJsonValue(originals);
  });
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { inspect: withEmptyTopics(inspect) }, cakeChats: startedCakeChat },
  });
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID)
      .conversationSessionStore.contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    await user.click(await screen.findByRole("button", { name: "The current compressed summary" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Earlier detail unavailable");
    expect(
      screen
        .getByRole("button", { name: "The current compressed summary" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Keep it quiet and simple.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("≈27 tokens · current text")).toBeTruthy();
  } finally {
    view.unmount();
  }
});

it("aborts a closed reader, ignores its late result, and refreshes from the current scope on reopen", async () => {
  let release: (value: JsonValue) => void = () => {
    throw new Error("No pending read");
  };
  const inspect = vi
    .fn<Client["sessionChats"]["inspect"]>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue(toJsonValue(context));
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { inspect: withEmptyTopics(inspect) }, cakeChats: startedCakeChat },
  });
  const store =
    fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID)
      .conversationSessionStore.contextInspectorStore;
  const user = userEvent.setup();
  const view = render(<ContextInspector store={store} />);
  try {
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Context" }), { key: "Escape" });
    expect(inspect.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => {
      release(toJsonValue(context));
    });
    expect(store.sources).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await user.click(screen.getByRole("button", { name: "Model context" }));
    await screen.findByRole("button", { name: "System prompt" });
    await user.click(screen.getByRole("button", { name: "Refresh context" }));
    await waitFor(() => expect(inspect).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: "System prompt" });
  } finally {
    view.unmount();
  }
});
