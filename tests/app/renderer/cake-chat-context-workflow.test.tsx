/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS } from "../../../src/contracts/cake-chats/cake-chat-preferences";
import {
  ChatSubjectId,
  type ChatMessage,
  type ChatSubjectView,
} from "../../../src/contracts/cake-chats/chat-memory";
import type { ContextInspection } from "../../../src/contracts/conversations/context-inspection";
import type { SessionUsage, UiPart } from "../../../src/contracts/conversations/session-contract";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { renderTranscriptContent as render } from "./render-transcript-content";
import { installHistoryEdges } from "./history-edges";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const at = Date.UTC(2026, 11, 20, 12);
const chats = [CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")];
const status = { limitTokens: 300_000, current: { changesModel: false } };
const usage = (change: Partial<SessionUsage> = {}): SessionUsage => ({
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
  chatContext: status,
  context: { tokens: 45_000, contextWindow: 1_000_000, percent: 4.5 },
  cache: { expiresAt: at + 5 * 60_000, lifetimeMs: 5 * 60_000 },
  ...change,
});

const topicId = ChatSubjectId.make("topic-1");
const todoId = ChatSubjectId.make("70000000-0000-4000-8000-000000000001");
const subjects: ChatSubjectView[] = [
  {
    id: topicId,
    kind: "topic",
    title: "Release schedule",
    createdAt: Date.UTC(2026, 10, 2, 12),
    lastDiscussedAt: Date.UTC(2026, 11, 19, 12),
  },
  {
    id: todoId,
    kind: "todo",
    title: "Write release notes",
    state: "open",
    createdAt: Date.UTC(2026, 11, 1, 12),
  },
];
const message = (key: string, change: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 1,
  key,
  chatId: CAKE_CHAT_SESSION_ID,
  role: "user",
  text: key,
  createdAt: at,
  sourceSessionId: "source",
  subjectId: topicId,
  ...change,
});

/** As the Claude integration describes it. */
const onClaude: ContextInspection = {
  tokens: 45_000,
  notice: "Claude Code reports these sizes.",
  sources: [
    { id: "cake", title: "Cake’s instructions", text: "Be a Project Chat", tokens: 9_000 },
    {
      id: "deferred",
      title: "Tools it can load",
      tokens: 60_000,
      loaded: false,
      children: [{ id: "deferred-web", title: "WebSearch", loaded: false }],
    },
    {
      id: "tools",
      title: "Claude Code’s tools",
      tokens: 27_000,
      children: [
        { id: "bash", title: "Bash", text: "Runs a command", tokens: 26_000 },
        { id: "edit", title: "Edit", tokens: 1_000 },
      ],
    },
    {
      id: "messages",
      title: "Messages",
      tokens: 9_000,
      children: [{ id: "m1", title: "You", text: "hi", kind: "original" }],
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function fixture(sessionId = CAKE_CHAT_SESSION_ID, initial = usage(), parts: UiPart[] = []) {
  const chatSubjects = vi.fn<Client["sessionChats"]["chatSubjects"]>(async () => ({
    subjects,
    more: false,
  }));
  const subjectMessages = vi.fn<Client["sessionChats"]["subjectMessages"]>(async () => ({
    messages: [],
  }));
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async () => toJsonValue(onClaude));
  const f = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: { sessionChats: { chatSubjects, subjectMessages, inspect } },
  });
  const owner = f.root.cakeChatCollectionStore.registry.load(sessionId);
  f.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
  let revision = 0;
  const publish = (next: SessionUsage, rows = parts) =>
    act(() =>
      applyConversationUpdate(owner.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: {
          sessionId,
          sessionFile: "",
          parts: rows,
          models: [],
          model: { provider: "openai", id: "gpt-5.6", name: "GPT-5.6" },
          thinkingLevel: "off",
          availableThinkingLevels: ["off"],
          streaming: false,
          diagnostics: [],
          commands: [],
          compatibility: { resources: [], diagnostics: [] },
          extensionUi: { statuses: [] },
          tree: [],
          usage: next,
        },
      }),
    );
  publish(initial);
  owner.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
    kind: "top",
  });
  const view = render(
    <StoreProvider store={f.root}>
      <Chat
        store={owner.conversationSessionStore.chatStore}
        compact
        embedded
        composerFocusEnabled={false}
      />
    </StoreProvider>,
  );
  return {
    chatSubjects,
    subjectMessages,
    inspect,
    publish,
    meter: screen.getByRole("button", { name: "Browse context" }),
    [Symbol.dispose]() {
      view.unmount();
      f[Symbol.dispose]();
    },
  };
}
function frozenTime() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(at);
}
const statistic = (name: string) =>
  screen.getByRole("rowheader", { name }).nextElementSibling?.textContent;

it.each(chats)("shows how full %s is, its cache and its next message", async (sessionId) => {
  frozenTime();
  using f = fixture(sessionId);
  expect(f.meter.textContent).toContain("≈45k/300k");
  expect(within(f.meter).getByText("15%")).toBeTruthy();
  expect(f.meter.getAttribute("data-cache-state")).toBe("likely-warm");
  expect(f.meter.getAttribute("aria-description")).toBe(
    "Estimated active context 45,000 of 300,000 tokens. Cache: Warm, ≈5 min left\nNext message: Continues this context",
  );
  fireEvent.click(f.meter);
  expect(await screen.findByRole("dialog", { name: "Context" })).toBeTruthy();
  expect(statistic("Tokens")).toBe("45,000");
  expect(statistic("Limit")).toBe("300,000");
  expect(statistic("Prompt cache")).toBe("Warm, ≈5 min left");
  expect(statistic("Next message")).toBe("Continues this context");
  f.publish(usage({ context: { tokens: 48_000, contextWindow: 1_000_000, percent: 4.8 } }));
  expect(statistic("Tokens")).toBe("48,000");
  expect(f.meter.textContent).toContain("≈48k/300k");
  // It is a view: nothing here changes the context.
  expect(screen.queryByRole("button", { name: /reset|compact/i })).toBeNull();
});

it.each(chats)("lists everything that the model of %s is given, largest first", async (chat) => {
  using f = fixture(chat);
  // Sizes are counted when the user asks, not for the meter.
  expect(f.inspect).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.click(f.meter);
  const tools = await screen.findByRole("button", { name: "Claude Code’s tools" });
  expect(f.inspect).toHaveBeenCalledExactlyOnceWith(
    { sessionId: chat, kind: "context-outline" },
    expect.anything(),
  );
  expect(f.chatSubjects).not.toHaveBeenCalled();
  const rows = () =>
    [...document.querySelectorAll("[data-slot=context-source] > button")].map((row) => [
      row.getAttribute("aria-label"),
      row.getAttribute("aria-description"),
    ]);
  expect(rows()).toEqual([
    ["Claude Code’s tools", "≈27k tokens, 60% of the context"],
    ["Cake’s instructions", "≈9k tokens, 20% of the context"],
    ["Messages", "≈9k tokens, 20% of the context"],
    ["Tools it can load", "≈60k tokens, not loaded"],
  ]);
  await user.click(tools);
  await user.click(screen.getByRole("button", { name: "Bash" }));
  expect(screen.getByText("Runs a command")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByText("The text is unavailable.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Messages" }));
  expect(screen.getByText("hi", { selector: "pre" })).toBeTruthy();
  expect(screen.getByText("Claude Code reports these sizes.")).toBeTruthy();
});

it("explains a total that differs from the meter", async () => {
  using f = fixture();
  f.inspect.mockResolvedValue({
    sources: [{ id: "system", title: "System prompt", text: "x".repeat(4_000) }],
  });
  const user = userEvent.setup();
  await user.click(f.meter);
  expect((await screen.findByText(/^The sources add up/)).textContent).toBe(
    "The sources add up to ≈1k tokens. The meter shows ≈45k, which was measured after the last reply. Cake estimates these sizes at about 4 characters per token.",
  );
  f.publish(usage({ context: { tokens: null, contextWindow: 1_000_000, percent: null } }));
  expect(screen.getByText(/The meter starts with the first reply\./)).toBeTruthy();
});

it("says why a chat has no context to show", async () => {
  using f = fixture();
  const unavailable = "This chat has no session yet. The next message starts one.";
  f.inspect.mockResolvedValue({ sources: [], unavailable });
  await userEvent.setup().click(f.meter);
  expect(await screen.findByText(unavailable)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/add up/)).toBeNull();
});

it("keeps topics and the model context side by side", async () => {
  using f = fixture();
  const user = userEvent.setup();
  await user.click(f.meter);
  await screen.findByRole("button", { name: "Messages" });
  await user.click(screen.getByRole("button", { name: "Topics" }));
  await screen.findByRole("button", { name: /Release schedule/ });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Topics" }));
  expect(screen.queryByRole("button", { name: "Messages" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Model context" }));
  expect(screen.getByRole("button", { name: "Messages" })).toBeTruthy();
  expect(f.inspect).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Refresh context" }));
  await screen.findByRole("button", { name: "Messages" });
  expect(f.inspect).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Topics" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull();
  expect(document.activeElement).toBe(f.meter);
});

it("says that the next message starts fresh once the cache expires", () => {
  frozenTime();
  using f = fixture();
  act(() => vi.advanceTimersByTime(5 * 60_000));
  expect(f.meter.getAttribute("data-cache-state")).toBe("likely-cold");
  expect(f.meter.getAttribute("aria-description")).toContain(
    "Cache: Expired\nNext message: Starts fresh: the prompt cache expired",
  );
});

it.each([
  ["the limit", { context: { tokens: 300_000, contextWindow: 1_000_000, percent: 30 } }, /limit/],
  [
    "another model",
    { chatContext: { ...status, current: { changesModel: true } } },
    /model changed/,
  ],
] as const)("says that the next message starts fresh because of %s", (_name, change, reason) => {
  frozenTime();
  using f = fixture(CAKE_CHAT_SESSION_ID, usage(change));
  const description = f.meter.getAttribute("aria-description");
  expect(description).toContain("Next message: Starts fresh");
  expect(description).toMatch(reason);
});

it("shows an empty context before the first message", () => {
  const first = usage({
    chatContext: { limitTokens: DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS },
  });
  delete (first as { context?: unknown }).context;
  delete (first as { cache?: unknown }).cache;
  using f = fixture(CAKE_CHAT_SESSION_ID, first);
  expect(within(f.meter).getByText("0%")).toBeTruthy();
  expect(f.meter.getAttribute("aria-description")).toContain(
    "Cache: Unknown\nNext message: Starts the conversation",
  );
});

it("estimates the cache only from replies of the current session", () => {
  frozenTime();
  const reply = (id: string, requestedAt: number): UiPart => ({
    id,
    kind: "text",
    role: "assistant",
    text: id,
    status: "complete",
    response: {
      provider: "openai",
      modelId: "gpt-5.6",
      requestedAt,
      retention: "short",
      inputTokens: 40_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  });
  const compaction: UiPart = {
    id: "chat-compaction:source",
    kind: "compaction",
    summary: "",
    tokensBefore: 0,
  };
  const estimated = usage();
  delete (estimated as { cache?: unknown }).cache;
  using f = fixture(CAKE_CHAT_SESSION_ID, estimated, [reply("before", at), compaction]);
  expect(f.meter.getAttribute("data-cache-state")).toBe("unknown");
  f.publish(estimated, [reply("before", at), compaction, reply("after", at)]);
  expect(f.meter.getAttribute("data-cache-state")).toBe("likely-warm");
});

it("lists topics and to-dos with their dates and pages through what was said", async () => {
  const edges = installHistoryEdges();
  using f = fixture();
  let busy = true;
  f.subjectMessages.mockImplementation(async ({ before }) => {
    if (!before)
      return {
        messages: [
          message("When do we cut the release?"),
          message("On Friday.", { role: "assistant" }),
          message("From the project", { chatId: chats[1]! }),
        ],
        before: "older",
      };
    if (!busy) return { messages: [message("The first question")] };
    busy = false;
    throw new Error("Chat memory is busy");
  });
  const user = userEvent.setup();
  await user.click(f.meter);
  await user.click(screen.getByRole("button", { name: "Topics" }));
  const topic = await screen.findByRole("button", { name: /Release schedule/ });
  expect(topic.textContent).toContain("Created Nov 2, 2026 Last discussed Dec 19, 2026");
  const todo = screen.getByRole("button", { name: /Write release notes/ });
  expect(todo.textContent).toContain("Created Dec 1, 2026");
  expect(todo.textContent).not.toContain("Last discussed");
  expect(screen.queryByRole("button", { name: /close topic|reopen/i })).toBeNull();

  await user.click(topic);
  await screen.findByText("When do we cut the release?");
  expect(f.subjectMessages).toHaveBeenLastCalledWith(
    { sessionId: CAKE_CHAT_SESSION_ID, subjectId: topicId },
    expect.anything(),
  );
  expect(document.activeElement?.textContent).toBe("Release schedule");
  expect(screen.getByText("Assistant")).toBeTruthy();
  expect(screen.getAllByText("Project Chat")).toHaveLength(1);
  await edges.reach("earlier");
  expect(screen.getByRole("alert").textContent).toBe("Chat memory is busy");
  await edges.reach("earlier");
  expect(f.subjectMessages).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Retry loading earlier messages" }));
  await screen.findByText("The first question");
  expect(f.subjectMessages.mock.lastCall?.[0]).toMatchObject({ before: "older" });
  expect(
    [...document.querySelectorAll("blockquote")].map(({ textContent }) => textContent),
  ).toEqual([
    "The first question",
    "When do we cut the release?",
    "On Friday.",
    "From the project",
  ]);
  expect(document.querySelector('[data-slot="history-edge"]')).toBeNull();
  await user.click(screen.getByRole("button", { name: "Topics and to-dos" }));
  await vi.waitFor(() => expect(document.activeElement?.textContent).toContain("Release schedule"));
});

it("reads more topics near the end of the list and retries a failed page", async () => {
  const edges = installHistoryEdges();
  using f = fixture();
  f.chatSubjects
    .mockResolvedValueOnce({ subjects: [subjects[0]!], more: true })
    .mockRejectedValueOnce(new Error("Chat memory is busy"))
    .mockResolvedValueOnce({ subjects, more: false });
  const user = userEvent.setup();
  await user.click(f.meter);
  await user.click(screen.getByRole("button", { name: "Topics" }));
  await screen.findByRole("button", { name: /Release schedule/ });
  await edges.reach("newer");
  expect(screen.getByRole("alert").textContent).toBe("Chat memory is busy");
  expect(screen.getByRole("button", { name: /Release schedule/ })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry loading more topics" }));
  await screen.findByRole("button", { name: /Write release notes/ });
  expect(f.chatSubjects.mock.calls.map(([input]) => input.limit)).toEqual([50, 100, 100]);
  expect(document.querySelector('[data-slot="history-edge"]')).toBeNull();
});

it("explains a failed read, reads again on request, and forgets it all when closed", async () => {
  using f = fixture();
  f.chatSubjects.mockRejectedValueOnce(new Error("Chat memory is busy"));
  const user = userEvent.setup();
  await user.click(f.meter);
  await user.click(screen.getByRole("button", { name: "Topics" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Chat memory is busy");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: /Release schedule/ });
  expect(screen.queryByRole("alert")).toBeNull();

  const late = Promise.withResolvers<{ subjects: ChatSubjectView[]; more: boolean }>();
  f.chatSubjects.mockReturnValueOnce(late.promise);
  await user.click(screen.getByRole("button", { name: "Refresh messages" }));
  await user.click(screen.getByRole("button", { name: "Close context" }));
  expect(f.chatSubjects.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  expect(document.activeElement).toBe(f.meter);
  f.chatSubjects.mockResolvedValue({ subjects: [], more: false });
  await user.click(f.meter);
  await user.click(screen.getByRole("button", { name: "Topics" }));
  await act(async () => late.resolve({ subjects, more: false }));
  await screen.findByText("No messages yet.");
  expect(screen.queryByRole("button", { name: /Release schedule/ })).toBeNull();
});
