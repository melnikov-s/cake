/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { createStore, mount } from "r-state-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import {
  message,
  openConversationWindow,
  projectChatId,
  snapshot,
} from "./conversation-window-fixture";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
});

const composer = () => screen.queryByRole<HTMLTextAreaElement>("combobox", { name: /^Message/ });
const loading = (label = "Loading messages") =>
  screen.queryByRole("status", { name: `${label} in progress` });
const pane = () => document.querySelector('[data-slot="chat"]');

/** The browser page with its connection, or the desktop window without one. */
function open(sessionId: string, host = "browser") {
  const tryNow = vi.fn();
  const connection = mount(createStore(ConnectionStore, { tryNow }));
  connection.connectionChanged(true);
  return openConversationWindow(sessionId, {
    ...(host === "browser" ? { browserHost: true, connection } : null),
    prepare: (root) => {
      const session =
        root.cakeChatCollectionStore.registry.find(sessionId) ??
        root.sessionRegistry.findSession(sessionId);
      session!.conversationSessionStore.chatStore.setDraft("An unsent draft");
    },
  }).then((window) => Object.assign(window, { connection, tryNow }));
}

describe.each([
  ["Project Chat", projectChatId, "browser"],
  ["Cake Chat", CAKE_CHAT_SESSION_ID, "browser"],
  ["Project Session", "task", "browser"],
  ["Project Chat", projectChatId, "desktop"],
  ["Project Session", "task", "desktop"],
])("%s", (_kind, sessionId, host) => {
  it(`shows only that messages load, then them and the composer with its draft (${host})`, async () => {
    using chat = await open(sessionId, host);
    expect(loading()).not.toBeNull();
    expect(composer()).toBeNull();
    expect(screen.queryByRole("heading", { name: /What|Let’s talk/ })).toBeNull();

    await chat.publish({ snapshot: snapshot(sessionId, [message("one", "The first answer")]) });
    expect(await screen.findByText("The first answer")).toBeDefined();
    expect(composer()?.value).toBe("An unsent draft");
    await waitFor(() => expect(loading()).toBeNull());
  });

  it(`says why messages could not be loaded, and loads them when asked again (${host})`, async () => {
    using chat = await open(sessionId, host);
    chat.refuseMessages("The history is damaged");
    await chat.loseMessages();
    expect(await screen.findByText("Could not open chat")).toBeDefined();
    await waitFor(() => expect(screen.getByText("The history is damaged")).toBeDefined());
    expect(loading()).toBeNull();
    // A changed model can repair the chat, so its composer is there.
    expect(composer()?.value).toBe("An unsent draft");

    chat.refuseMessages(undefined);
    const before = chat.observe.mock.calls.length;
    await chat.user.click(screen.getByRole("button", { name: "Try again" }));
    expect(loading()).not.toBeNull();
    expect(composer()).toBeNull();
    expect(screen.queryByText("Could not open chat")).toBeNull();
    await waitFor(() => expect(chat.observe.mock.calls.length).toBeGreaterThan(before));
    await chat.publish({ snapshot: snapshot(sessionId, [message("one", "Back again")]) });
    expect(await screen.findByText("Back again")).toBeDefined();
    expect(composer()?.value).toBe("An unsent draft");
  });
});

describe.each([
  ["Project Chat", projectChatId],
  ["Cake Chat", CAKE_CHAT_SESSION_ID],
  ["Project Session", "task"],
])("%s in the browser", (_kind, sessionId) => {
  it("keeps its messages and the composer while it reconnects", async () => {
    using chat = await open(sessionId);
    await chat.publish({ snapshot: snapshot(sessionId, [message("one", "Shown before")]) });
    await screen.findByText("Shown before");
    await waitFor(() => expect(loading()).toBeNull());
    const input = composer();
    const kept = () => {
      expect(screen.getByText("Shown before")).toBeDefined();
      expect(composer()).toBe(input);
      expect(loading()).toBeNull();
      expect(loading("Reconnecting")).toBeNull();
    };
    act(() => chat.connection.connectionChanged(false));
    await chat.loseMessages();
    kept();
    act(() => chat.connection.connectionChanged(true));
    kept();
    await chat.publish({
      snapshot: snapshot(sessionId, [
        message("one", "Shown before"),
        message("two", "Sent meanwhile"),
      ]),
    });
    expect(await screen.findByText("Sent meanwhile")).toBeDefined();
    kept();
  });

  it("shows the composer of an empty chat as soon as Cake says that it is empty", async () => {
    using chat = await open(sessionId);
    await chat.publish({ snapshot: snapshot(sessionId, []) });
    expect(await screen.findByRole("heading", { name: /What|Let’s talk/ })).toBeDefined();
    expect(composer()?.value).toBe("An unsent draft");
    expect(loading()).toBeNull();
  });

  it("says that the connection is lost before the messages came, and can hurry it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    using chat = await open(sessionId);
    act(() => chat.connection.connectionChanged(false));
    await chat.loseMessages();
    expect(loading("Reconnecting")).not.toBeNull();
    expect(composer()).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    expect(chat.tryNow).toHaveBeenCalledTimes(1);

    act(() => chat.connection.connectionChanged(true));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await chat.publish({ snapshot: snapshot(sessionId, [message("one", "Arrived late")]) });
    expect(await screen.findByText("Arrived late")).toBeDefined();
    expect(composer()?.value).toBe("An unsent draft");
  });
});

it("shows a new session's composer right away", async () => {
  using chat = await openConversationWindow(CAKE_CHAT_SESSION_ID, { browserHost: true });
  expect(composer()).toBeNull();
  await act(async () => chat.root.navigationStore.startOneOffChat());
  await waitFor(() => expect(composer()).not.toBeNull());
  expect(loading()).toBeNull();
});

it("keeps keyboard focus in the pane while loading, and gives it to the composer", async () => {
  using chat = await openConversationWindow("task", { browserHost: true });
  expect(document.activeElement).toBe(pane());
  await chat.publish({ snapshot: snapshot("task", [message("one", "Here")]) });
  await waitFor(() => expect(document.activeElement).toBe(composer()));
});

it("leaves focus where the user moved it while the messages loaded", async () => {
  using chat = await openConversationWindow("task", { browserHost: true });
  const other = screen.getByRole("button", { name: "Open Cake Chat" });
  act(() => other.focus());
  await chat.publish({ snapshot: snapshot("task", [message("one", "Here")]) });
  await screen.findByText("Here");
  expect(composer()).not.toBeNull();
  expect(document.activeElement).toBe(other);
});

it("gives focus to the composer when the messages arrive before the chat has finished opening", async () => {
  using chat = await openConversationWindow("task", { browserHost: true });
  await chat.publish({ snapshot: snapshot("task", [message("one", "Here")]) });
  const frames: FrameRequestCallback[] = [];
  const held = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((frame) => frames.push(frame));
  let opened: Promise<void>;
  await act(async () => {
    opened = chat.root.navigationStore.openSessionFromNavigator({
      kind: "cake-chat",
      sessionId: projectChatId,
    });
  });
  await waitFor(() => expect(document.activeElement).toBe(pane()));
  await chat.publish(
    { snapshot: snapshot(projectChatId, [message("one", "Here too")]) },
    projectChatId,
  );
  expect(document.activeElement).toBe(composer());
  held.mockRestore();
  await act(async () => {
    for (const frame of frames) requestAnimationFrame(frame);
    await opened;
  });
  expect(document.activeElement).toBe(composer());
});
