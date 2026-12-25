/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type {
  ConversationSnapshot,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { installHistoryEdges } from "./history-edges";
import { createRendererStoreFixture } from "./renderer-store-fixture";

type History = Client["sessionChats"]["history"];
const chatId = `project-chat:${"a".repeat(64)}`;
const message = (entry: number): Extract<UiPart, { kind: "text" }> => ({
  id: `entry-${entry}-text`,
  entryId: `m${entry}`,
  kind: "text",
  role: "user",
  text: `Message ${entry}`,
  status: "complete",
});
const messages = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => message(from + index));
afterEach(cleanup);

function open(history: History, live: UiPart[], historyCursor: string | undefined) {
  const fixture = createRendererStoreFixture({
    client: { sessionChats: { history, chatSections: async () => ({ messages: [] }) } },
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chatId);
  let revision = 0;
  const publish = (parts: UiPart[], cursor = historyCursor) => {
    const snapshot: ConversationSnapshot = {
      sessionId: chatId,
      workspacePath: "/cake",
      sessionFile: "/cake/chat",
      parts,
      ...(cursor ? { historyCursor: cursor } : null),
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    };
    applyConversationUpdate(session.model, { _tag: "Snapshot", revision: ++revision, snapshot });
  };
  publish(live);
  const chat = session.conversationSessionStore.chatStore;
  const show = () =>
    render(
      <ChatTranscript store={chat} behavior={{ todos: session.todos }} footer="Live footer" />,
    );
  let view = show();
  onTestFinished(() => {
    view.unmount();
    fixture[Symbol.dispose]();
  });
  const transcript = () => document.querySelector<HTMLElement>(".transcript")!;
  return {
    session,
    publish,
    transcript,
    loaded: () => Number(transcript().dataset.transcriptLoadedParts),
    reopen() {
      view.unmount();
      view = show();
    },
  };
}

/** Older pages of `size` parts before `before`; the cursor is where the next one ends. */
const pagesBefore = (size: number) =>
  vi.fn<History>(async ({ cursor }) => {
    const end = Number(cursor);
    const start = Math.max(0, end - size);
    return {
      parts: messages(start, end),
      cursor: start > 0 ? String(start) : undefined,
    };
  });

it("fills a short transcript, then stops with a screen to spare", async () => {
  // A screen holds ten messages, and the reader is at the end.
  const edges = installHistoryEdges();
  const history = pagesBefore(3);
  const f = open(history, messages(96, 100), "96");
  await edges.layout((side) => (side === "earlier" ? (f.loaded() - 10) / 10 : Infinity));
  for (let i = 0; i < 20; i++) await edges.settle();
  // 4, 7, 10, 13, 16 and 19 messages leave less than a screen above; 22 leave more.
  expect(f.loaded()).toBe(22);
  expect(history).toHaveBeenCalledTimes(6);
});

it("opens a chat that fills the screen without reading any history", async () => {
  const edges = installHistoryEdges(() => 3);
  const history = pagesBefore(20);
  open(history, messages(60, 100), "60");
  for (let i = 0; i < 5; i++) await edges.settle();
  expect(history).not.toHaveBeenCalled();
});

it.each(["wheel", "keyDown", "pointerDown", "touchMove"] as const)(
  "stops after a few pages with nothing to read, until the reader scrolls again (%s)",
  async (input) => {
    const edges = installHistoryEdges(() => 0);
    const history = vi.fn<History>(async ({ cursor }) => ({
      parts: [],
      cursor: String(Number(cursor) - 1),
    }));
    const f = open(history, messages(200, 240), "200");
    for (let i = 0; i < 20; i++) await edges.settle();
    expect(history).toHaveBeenCalledTimes(5);
    fireEvent[input](f.transcript(), { key: "PageUp", deltaY: -100 });
    for (let i = 0; i < 20; i++) await edges.settle();
    expect(history).toHaveBeenCalledTimes(10);
  },
);

it("never chains through the history when the position lags behind the pages", async () => {
  // The start always looks on screen, as it does before a list has placed a new page.
  const edges = installHistoryEdges(() => 0);
  const history = pagesBefore(200);
  const f = open(history, messages(10_000, 10_100), "10000");
  for (let i = 0; i < 20; i++) await edges.settle();
  expect(history.mock.calls.length).toBeLessThanOrEqual(2);
  expect(f.loaded()).toBeLessThanOrEqual(500);
});

it("reads newer pages by itself, keeps a failure for Retry, and rejoins the live chat", async () => {
  const edges = installHistoryEdges();
  let broken = true;
  const history = vi.fn<History>(async ({ cursor }) => {
    if (cursor === "jump")
      return { parts: messages(10, 30), cursor: "older", newerCursor: "newer-1" };
    if (cursor === "newer-1") return { parts: messages(30, 50), newerCursor: "newer-2" };
    if (broken) throw new Error("Chat history is busy");
    return { parts: messages(50, 70), newerCursor: "newer-3" };
  });
  const f = open(history, messages(60, 80), "live-older");
  await edges.settle();
  const navigator = f.session.projectChatScrollNavigator;
  await act(async () => {
    await navigator.jump("jump", "m12");
  });
  expect(screen.queryByText("Live footer")).toBeNull();
  await edges.settle();
  expect(history).toHaveBeenCalledTimes(1);

  await edges.reach("newer");
  expect(f.loaded()).toBe(40);
  expect(screen.queryByRole("button", { name: /^(Load|Show) / })).toBeNull();
  await edges.layout((side) => (side === "newer" ? 0 : Infinity));
  expect(screen.getByRole("alert").textContent).toBe("Chat history is busy");
  fireEvent.wheel(f.transcript(), { deltaY: 100 });
  for (let i = 0; i < 5; i++) await edges.settle();
  expect(history).toHaveBeenCalledTimes(3);
  expect(f.loaded()).toBe(40);

  broken = false;
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Retry loading newer messages" }));
  await edges.settle();
  expect(navigator.window).toBeUndefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Live footer")).toBeDefined();
  expect(f.loaded()).toBe(70);
  // Replies show here again.
  act(() => f.publish([...messages(60, 80), { ...message(80), role: "assistant" }]));
  expect(f.loaded()).toBe(71);
  expect(await screen.findByText("Message 80")).toBeDefined();
});

it("keeps messages that left the recent page while the reader was away", async () => {
  const edges = installHistoryEdges();
  const f = open(pagesBefore(20), messages(60, 80), "60");
  await edges.settle();
  await edges.reach("earlier");
  expect(f.loaded()).toBe(40);
  f.reopen();
  // The chat went on: its recent page starts later now.
  act(() => f.publish(messages(70, 90)));
  await edges.settle();
  expect(f.session.model.uiParts.map(({ id }) => id)).toEqual(messages(40, 90).map(({ id }) => id));
});

it("reads history again when the chat moved on by more than a page while the reader was away", async () => {
  const edges = installHistoryEdges();
  const f = open(pagesBefore(20), messages(60, 80), "60");
  await edges.settle();
  await edges.reach("earlier");
  f.reopen();
  // Messages 80–99 are in neither, and nothing on screen would say so.
  act(() => f.publish(messages(100, 120), "100"));
  expect(f.session.model.uiParts).toHaveLength(20);
  await edges.settle();
  await edges.reach("earlier");
  expect(f.session.model.uiParts.map(({ id }) => id)).toEqual(
    messages(80, 120).map(({ id }) => id),
  );
});
