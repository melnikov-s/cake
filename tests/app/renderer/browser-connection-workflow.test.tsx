/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { createStore, mount } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import type { CakeChatSummary } from "../../../src/contracts/cake-chats/cake-chat-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { BrowserConnectionStore } from "../../../src/renderer/stores/BrowserConnectionStore";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

const summary: CakeChatSummary = {
  sessionId: CAKE_CHAT_SESSION_ID,
  title: "Cake Chat",
  createdAt: "2026-01-01T00:00:00Z",
  modifiedAt: "2026-01-01T00:00:00Z",
  messageCount: 1,
  running: false,
  resolved: false,
  unread: false,
};
const disconnected = () =>
  new ClientError("transport", "test", "Disconnected. No command was sent.", "test");
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done))));
afterEach(cleanup);

/** The browser page, whose socket opens only after its Stores have mounted. */
function openPage(lookup = vi.fn<Client["cakeChats"]["lookup"]>(async () => summary)) {
  const connection = mount(createStore(BrowserConnectionStore, {}));
  const whenConnected =
    <Args extends unknown[], Value>(command: (...args: Args) => Promise<Value>) =>
    (...args: Args) =>
      connection.connected ? command(...args) : Promise.reject(disconnected());
  const open = vi.fn<Client["cakeChats"]["open"]>(async () => {});
  const getHomeDirectory = vi.fn(async () => "/home/alex");
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000001"),
  );
  const fixture = renderAppShellNavigation(
    {
      cakeChats: { lookup: whenConnected(lookup), open: whenConnected(open) },
      application: { getHomeDirectory: whenConnected(getHomeDirectory) },
      sessionChats: { prompt: whenConnected(prompt) },
    },
    { cakeChatCatalogLoaded: false, connection },
  );
  return { ...fixture, connection, lookup, open, getHomeDirectory, prompt };
}

it("loads the selected chat once the connection opens, without an error before or after", async () => {
  const page = openPage();
  await settle();
  expect(page.lookup).not.toHaveBeenCalled();
  expect(screen.queryByText("Operation failed")).toBeNull();

  act(() => page.connection.connectionChanged(true));
  await settle();
  expect(page.lookup).toHaveBeenCalledTimes(1);
  expect(page.open).toHaveBeenCalledTimes(1);
  expect(page.getHomeDirectory).toHaveBeenCalledTimes(1);
  expect(page.root.cakeChatCollectionStore.hydrated).toBe(true);
  expect(screen.queryByText("Operation failed")).toBeNull();
});

it("loads the selected chat after a connection that dropped during its first load", async () => {
  const first = Promise.withResolvers<CakeChatSummary>();
  const page = openPage(
    vi
      .fn<Client["cakeChats"]["lookup"]>(async () => summary)
      .mockImplementationOnce(() => first.promise),
  );
  act(() => page.connection.connectionChanged(true));
  await settle();
  act(() => page.connection.connectionChanged(false));
  first.reject(disconnected());
  await settle();
  expect(screen.queryByText("Operation failed")).toBeNull();
  expect(page.open).not.toHaveBeenCalled();

  act(() => page.connection.connectionChanged(true));
  await settle();
  expect(page.lookup).toHaveBeenCalledTimes(2);
  expect(page.open).toHaveBeenCalledTimes(1);

  // Later reconnects resume observation; they do not load the chat again.
  act(() => page.connection.connectionChanged(false));
  act(() => page.connection.connectionChanged(true));
  await settle();
  expect(page.lookup).toHaveBeenCalledTimes(2);
});

it("still shows a first load that the server refused", async () => {
  const page = openPage(
    vi.fn<Client["cakeChats"]["lookup"]>(async () => {
      throw new ClientError("rejected", "cakeChats.lookup", "Chat storage is damaged", "test");
    }),
  );
  act(() => page.connection.connectionChanged(true));
  await screen.findByText("Chat storage is damaged");
  expect(page.lookup).toHaveBeenCalledTimes(1);
});

it("says why it cannot send, and continues after the user reviewed a lost command", async () => {
  const page = openPage();
  act(() => page.connection.connectionChanged(true));
  await settle();
  const input = await screen.findByRole("combobox", { name: "Message Cake Chat" });
  act(() => page.connection.deliveryUncertain("sessionChats.prompt"));
  expect(screen.queryByText(/The connection was lost during/)).toBeNull();

  await page.user.type(input, "Hello{Enter}");
  expect(page.prompt).not.toHaveBeenCalled();
  expect(input).toHaveProperty("value", "Hello");
  screen.getByText(/The connection was lost during sessionChats.prompt/);

  act(() => page.connection.connectionChanged(false));
  screen.getByText("Disconnected. You can send when Cake reconnects.");
  act(() => page.connection.connectionChanged(true));
  await page.user.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.queryByText(/The connection was lost during/)).toBeNull();
  await page.user.type(input, "{Enter}");
  await vi.waitFor(() => expect(page.prompt).toHaveBeenCalledTimes(1));
});
