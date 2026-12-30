import { createStore, mount } from "r-state-tree";
import { expect, it, onTestFinished, vi } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../../src/renderer/client/Client";
import { ConnectionStore } from "../../../../src/renderer/stores/ConnectionStore";
import { applyPartUpdate } from "../../../../src/renderer/reducers/SessionPartReducer";
import { createRendererStoreFixture } from "../renderer-store-fixture";

type History = Client["sessionChats"]["history"];
type Page = Awaited<ReturnType<History>>;

const chatId = `project-chat:${"a".repeat(64)}`;
const message = (entry: number, id = `entry-${entry}-text`): Extract<UiPart, { kind: "text" }> => ({
  id,
  entryId: `m${entry}`,
  kind: "text",
  role: "user",
  text: `Message ${entry}`,
  status: "complete",
});
const messages = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => message(from + index));

/** The live chat holds messages 60–79 and pages back from "live-older". */
function setup(pages: Record<string, Page | Error>, live: readonly UiPart[] = messages(60, 80)) {
  const history = vi.fn<History>(async ({ cursor }) => {
    const page = pages[cursor];
    if (!page) throw new Error(`Unexpected page ${cursor}`);
    if (page instanceof Error) throw page;
    return page;
  });
  const fixture = createRendererStoreFixture({ client: { sessionChats: { history } } });
  onTestFinished(() => fixture[Symbol.dispose]());
  const {
    model,
    history: pager,
    projectChatScrollNavigator: navigator,
  } = fixture.root.cakeChatCollectionStore.registry.load(chatId);
  model.historyCursor = "live-older";
  for (const part of live) applyPartUpdate(model.parts, part, chatId);
  const shown = () =>
    (navigator.window?.parts ?? model.uiParts).map((part) =>
      part.kind === "text" ? Number(part.entryId?.slice(1)) : part.id,
    );
  return { history, model, pager, navigator, shown };
}
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

it("becomes the live chat once a newer page reaches it, without a gap or a repeat", async () => {
  const f = setup({
    jump: { parts: messages(10, 30), cursor: "older", newerCursor: "n1" },
    n1: { parts: messages(30, 50), newerCursor: "n2" },
    n2: { parts: messages(50, 70), newerCursor: "n3" },
  });
  await f.navigator.jump("jump", "m12");
  f.navigator.loadNewer();
  await vi.waitFor(() => expect(f.shown()).toEqual(range(10, 50)));
  expect(f.navigator.window).toBeDefined();
  expect(f.pager.nextCursor).toBe("live-older");

  f.navigator.loadNewer();
  await vi.waitFor(() => expect(f.navigator.window).toBeUndefined());
  expect(f.shown()).toEqual(range(10, 80));
  // Paging back continues above the joined messages.
  expect(f.pager.nextCursor).toBe("older");
  applyPartUpdate(f.model.parts, message(80), chatId);
  expect(f.shown()).toEqual(range(10, 81));
});

it("prepends a joined window ahead of previously loaded history without replacing it", async () => {
  const f = setup({ jump: { parts: messages(20, 50), cursor: "older" } });
  const history = f.model.earlierParts;
  f.pager.prepend(messages(40, 60), "middle");
  expect(await f.navigator.jump("jump", "m20")).toBe(true);
  expect(f.model.earlierParts).toBe(history);
  expect(f.shown()).toEqual(range(20, 80));
  expect(f.pager.nextCursor).toBe("older");
});

it("lands in the live chat when the page of a heading already reaches it", async () => {
  const f = setup({ jump: { parts: messages(45, 65), newerCursor: "n1" } });
  expect(await f.navigator.jump("jump", "m50")).toBe(true);
  expect(f.navigator.window).toBeUndefined();
  expect(f.shown()).toEqual(range(45, 80));
  expect(f.pager.hasMore).toBe(false);
});

it("recognizes a message that the live chat shows under another ID", async () => {
  const f = setup({ jump: { parts: messages(55, 65), cursor: "older" } }, [
    message(60, "live-1-text"),
    message(61, "live-2-text"),
  ]);
  await f.navigator.jump("jump", "m55");
  expect(f.shown()).toEqual(range(55, 62));
});

it("adds nothing when the live chat already holds the start of the window", async () => {
  const f = setup({ jump: { parts: messages(65, 80), cursor: "inside" } });
  await f.navigator.jump("jump", "m70");
  expect(f.navigator.window).toBeUndefined();
  expect(f.shown()).toEqual(range(60, 80));
  expect(f.pager.nextCursor).toBe("live-older");
});

it("keeps a failure at each end until that end is retried", async () => {
  const pages: Record<string, Page | Error> = {
    jump: { parts: messages(10, 30), cursor: "older", newerCursor: "n1" },
    older: new Error("Older is unavailable"),
    n1: new Error("Newer is unavailable"),
  };
  const f = setup(pages);
  await f.navigator.jump("jump", "m12");
  f.navigator.loadEarlier();
  await vi.waitFor(() => expect(f.navigator.edgeErrors.earlier).toBe("Older is unavailable"));
  f.navigator.loadNewer();
  await vi.waitFor(() => expect(f.navigator.edgeErrors.newer).toBe("Newer is unavailable"));
  // Reading one end must not clear the other's failure, or the two would retry each other forever.
  expect(f.navigator.edgeErrors.earlier).toBe("Older is unavailable");
  expect(f.navigator.error).toBeUndefined();
  expect(f.shown()).toEqual(range(10, 30));

  pages.older = { parts: messages(0, 10) };
  f.navigator.loadEarlier();
  await vi.waitFor(() => expect(f.shown()).toEqual(range(0, 30)));
  expect(f.navigator.edgeErrors).toEqual({ newer: "Newer is unavailable" });
});

it("cannot join a window that the reader has left", async () => {
  const page = Promise.withResolvers<Page>();
  const f = setup({ jump: { parts: messages(10, 30), cursor: "older", newerCursor: "n1" } });
  await f.navigator.jump("jump", "m12");
  f.history.mockReturnValueOnce(page.promise);
  f.navigator.loadNewer();
  f.navigator.returnToRecent();
  page.resolve({ parts: messages(30, 70) });
  await page.promise;
  await Promise.resolve();
  expect(f.shown()).toEqual(range(60, 80));
  expect(f.pager.nextCursor).toBe("live-older");
});

it("hides a dismissed index error until the index loads, and loads it again on reconnect", async () => {
  const chatSections = vi.fn<Client["sessionChats"]["chatSections"]>(async () => {
    throw new Error("Index unavailable");
  });
  const connection = mount(createStore(ConnectionStore, {}));
  connection.connectionChanged(true);
  const fixture = createRendererStoreFixture({
    client: { sessionChats: { chatSections } },
    connection,
  });
  onTestFinished(() => fixture[Symbol.dispose]());
  const { model, projectChatScrollNavigator: navigator } =
    fixture.root.cakeChatCollectionStore.registry.load(chatId);
  model.historyCursor = "older";
  const calls = (count: number) =>
    vi.waitFor(() => expect(chatSections).toHaveBeenCalledTimes(count));
  onTestFinished(navigator.retain());
  await vi.waitFor(() => expect(navigator.notice).toContain("Index unavailable"));

  navigator.dismissNotice();
  expect(navigator.notice).toBeUndefined();
  navigator.refreshIndex();
  await calls(2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(navigator.notice).toBeUndefined();

  navigator.retryIndex();
  await vi.waitFor(() => expect(navigator.notice).toContain("Index unavailable"));
  expect(chatSections).toHaveBeenCalledTimes(3);

  connection.connectionChanged(false);
  navigator.refreshIndex();
  expect(chatSections).toHaveBeenCalledTimes(3);
  chatSections.mockImplementation(async () => ({ messages: [] }));
  connection.connectionChanged(true);
  await calls(4);
  await vi.waitFor(() => expect(navigator.notice).toBeUndefined());
  expect(navigator.messages).toEqual([]);
});
