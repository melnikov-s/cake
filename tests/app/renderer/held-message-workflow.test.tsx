/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, mount } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import type { MessageOperation } from "../../../src/renderer/persistence/outbox-storage";
import {
  MessageOutboxStore,
  type MessageOutboxStoreProps,
  type OutgoingMessage,
} from "../../../src/renderer/stores/MessageOutboxStore";
import { browserStorage } from "../../helpers/browserStorage";
import { hostConnection } from "../../helpers/hostConnection";
import { renderConversationSession } from "./conversation-session-workflow-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const never = () => new Promise<never>(() => undefined);
afterEach(cleanup);

/** One page of a browser. The next page starts with what this one left in its storage. */
function openPage(browser = browserStorage(), server: Partial<MessageOutboxStoreProps> = {}) {
  const sent: OutgoingMessage[] = [];
  const outbox = mount(
    createStore(MessageOutboxStore, {
      connection: hostConnection(),
      storage: browser.storage,
      send: async (id, message) => {
        sent.push(message);
        return TurnId.make(id);
      },
      check: async () => "unknown",
      withdraw: async () => "withdrawn",
      connectionLost: () => false,
      ...server,
    }),
  );
  const deliver =
    (operation: MessageOperation) =>
    async (
      input: OutgoingMessage["input"] & { sessionId: string },
      options?: { readonly signal?: AbortSignal },
    ) => {
      const message = { operation, sessionId: input.sessionId, input };
      return TurnId.make(String(await outbox.deliver(message, options?.signal)));
    };
  const client = {
    outbox,
    sessionChats: {
      prompt: deliver("sessionChats.prompt"),
      editMessage: deliver("sessionChats.editMessage"),
    },
    projectSessions: { start: deliver("projectSessions.start") },
  };
  return {
    outbox,
    sent,
    client,
    reload: () => {
      outbox[Symbol.dispose]();
      return openPage(browser);
    },
  };
}
const sendText = async (
  fixture: Pick<ReturnType<typeof renderConversationSession>, "inputLabel" | "user">,
  text: string,
) => {
  const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
  await fixture.user.type(input, text);
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
  expect(input.value).toBe("");
};

/** A chat whose messages are still loading shows no composer. Others in the app can send to it. */
const sendWhileLoading = (fixture: ReturnType<typeof renderConversationSession>, text: string) => {
  expect(screen.queryByRole("combobox", { name: fixture.inputLabel })).toBeNull();
  act(() => {
    fixture.composer.draftStore.setText(text);
    void fixture.composer.submit();
  });
};

it("sends the text as written when the page closes while a prompt is cleaned up", async () => {
  const page = openPage();
  using fixture = renderConversationSession(
    "project",
    { ...page.client, workspaces: { postProcessPrompt: never } },
    [],
    "Preview",
  );
  fixture.enablePostProcessing();
  await sendText(fixture, "the first words");
  await sendText(fixture, "the second words");
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() =>
    expect(sent.map(({ input }) => input.text)).toEqual(["the first words", "the second words"]),
  );
});

it("sends a message when its chat is closed while a prompt is cleaned up", async () => {
  const page = openPage();
  const fixture = renderConversationSession(
    "project",
    { ...page.client, workspaces: { postProcessPrompt: never } },
    [],
    "Preview",
  );
  fixture.enablePostProcessing();
  await sendText(fixture, "the written words");
  fixture[Symbol.dispose]();
  await waitFor(() =>
    expect(page.sent.map(({ input }) => input.text)).toEqual(["the written words"]),
  );
});

it("sends a message when the page closes while its session is loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  sendWhileLoading(fixture, "early words");
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() => expect(sent.map(({ input }) => input.text)).toEqual(["early words"]));
});

it("sends an edit when the page closes while its session is loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  const { deliveryStore } = fixture.composer;
  void deliveryStore.sendEdit("entry", "edited words", [], false);
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() =>
    expect(sent).toMatchObject([
      { operation: "sessionChats.editMessage", input: { entryId: "entry", text: "edited words" } },
    ]),
  );
});

it("does not send a message later that was cancelled while its session was loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  sendWhileLoading(fixture, "cancelled words");
  const { deliveryStore, draftStore } = fixture.composer;
  await act(() => deliveryStore.takeBack(deliveryStore.activeOperations[0]!));
  expect(draftStore.text).toBe("cancelled words");
  fixture.publish({ streaming: false });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(page.sent).toEqual([]);
  expect(page.outbox.waiting).toBe(0);
});

/** A session that nobody has written to yet, and that gets a new worktree. */
function renderNewSession(
  page: { readonly client: TestClientOverrides },
  create: Client["managedWorktrees"]["create"],
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    client: {
      ...page.client,
      managedWorktrees: { create },
      workspaces: {
        generateSessionTitle: async () => undefined,
        loadStagedSlashCommands: async () => [],
      },
    },
  });
  const { sessionId, conversationSessionStore } =
    fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", "new-session");
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.projectSessionCreationStore.worktrees.select(sessionId, { kind: "new" });
  const view = render(
    <Chat store={conversationSessionStore.chatStore} composerFocusEnabled={false} />,
  );
  return {
    inputLabel: "Message",
    user: userEvent.setup(),
    draft: conversationSessionStore.composerStore.draftStore,
    delivery: conversationSessionStore.composerStore.deliveryStore,
    /** Another chat takes the screen, and this one stays loaded. */
    leave: () => view.unmount(),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("gives back a first message when the page closes while its worktree is created", async () => {
  const page = openPage();
  const create = vi.fn(never);
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "new work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const next = page.reload();
  expect(next.outbox.returned).toMatchObject([
    { text: "new work", refusal: "The page was closed before this message could be sent." },
  ]);
  expect(next.sent).toEqual([]);
});

/** A worktree that is created once `finish` is called. */
function slowWorktree() {
  let created!: (record: WorktreeRecord) => void;
  const create = vi.fn(() => new Promise<WorktreeRecord>((resolve) => (created = resolve)));
  const finish = () =>
    act(async () =>
      created({
        projectPath: "/project",
        worktreePath: "/worktrees/new",
        branch: "agent/new",
        baseBranch: "main",
        state: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
  return { create, finish };
}
const settle = () => act(() => new Promise<void>((resolve) => setImmediate(resolve)));

it("does not send a first message that was cancelled while its worktree was created", async () => {
  const page = openPage();
  const { create, finish } = slowWorktree();
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "cancelled work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await act(() => fixture.delivery.takeBack(fixture.delivery.activeOperations[0]!));
  expect(fixture.draft.text).toBe("cancelled work");
  await finish();
  await settle();
  expect(page.sent).toEqual([]);
  expect(page.outbox.waiting).toBe(0);
  // The worktree is there now, and the message can still be sent once.
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(page.sent.map(({ input }) => input.text)).toEqual(["cancelled work"]));
  expect(create).toHaveBeenCalledOnce();
});

it("sends a second message although the first one that wanted the worktree was cancelled", async () => {
  const page = openPage();
  const { create, finish } = slowWorktree();
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "cancelled work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await sendText(fixture, "wanted work");
  await act(() => fixture.delivery.takeBack(fixture.delivery.activeOperations[0]!));
  await finish();
  await waitFor(() => expect(page.sent.map(({ input }) => input.text)).toEqual(["wanted work"]));
  await settle();
  expect(page.sent).toHaveLength(1);
  expect(fixture.draft.text).toBe("cancelled work");
});

it("does not send a cancelled first message from the desktop app, which has no outbox", async () => {
  const { create, finish } = slowWorktree();
  const start = vi.fn(async ({ clientId }: { clientId?: string }) => TurnId.make(clientId!));
  using fixture = renderNewSession(
    {
      client: {
        projectSessions: { start },
        sessionChats: { withdrawMessage: async () => "withdrawn" },
      },
    },
    create,
  );
  const { user, inputLabel } = fixture;
  await user.type(screen.getByRole("combobox", { name: inputLabel }), "cancelled work");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await act(() => fixture.delivery.takeBack(fixture.delivery.activeOperations[0]!));
  expect(fixture.draft.text).toBe("cancelled work");
  await finish();
  await settle();
  expect(start).not.toHaveBeenCalled();
});

it.each([
  ["returned", "withdrawn", "started work"],
  ["sent", "delivered", ""],
] as const)(
  "leaves a first message only %s when it is cancelled after its start request left",
  async (_result, status, draft) => {
    const requests: string[] = [];
    let answer!: (id: TurnId) => void;
    const page = openPage(browserStorage(), {
      send: (id) => {
        requests.push(id);
        return new Promise((resolve) => (answer = resolve));
      },
      withdraw: async () => status,
    });
    const { create, finish } = slowWorktree();
    using fixture = renderNewSession(page, create);
    await sendText(fixture, "started work");
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    await finish();
    await waitFor(() => expect(requests).toHaveLength(1));
    await act(() => fixture.delivery.takeBack(requests[0]!));
    expect(fixture.draft.text).toBe(draft);
    if (status === "delivered") await act(async () => answer(TurnId.make(requests[0]!)));
    await settle();
    expect(fixture.draft.text).toBe(draft);
    expect(requests).toHaveLength(1);
    expect(page.outbox.waiting).toBe(0);
  },
);

it("keeps a refused message in the notice while its chat is loaded but not on screen", async () => {
  const browser = browserStorage();
  let refuse!: (error: Error) => void;
  const page = openPage(browser, {
    send: () => new Promise((_resolve, reject) => (refuse = reject)),
  });
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  fixture.publish({ streaming: false });
  await sendText(fixture, "refused words");
  await waitFor(() => expect(refuse).toBeDefined());
  fixture.leave();
  await act(async () => refuse(new Error("Model unavailable")));
  const returned = [{ text: "refused words", refusal: "Model unavailable" }];
  await waitFor(() => expect(page.outbox.returned).toMatchObject(returned));
  expect(fixture.composer.draftStore.text).toBe("");
  // The phone closes the app: only the outbox's own storage survives.
  expect(browser.saved()).toMatchObject([{ input: { text: "refused words" } }]);
  fixture.showAgain();
  await waitFor(() => expect(fixture.composer.draftStore.text).toBe("refused words"));
  expect(fixture.composer.error).toBe("Model unavailable");
  expect(page.outbox.returned).toEqual([]);
  expect(browser.saved()).toEqual([]);
});

it("keeps a message that could not be prepared while its chat is not on screen", async () => {
  const page = openPage();
  let fail!: (error: Error) => void;
  const create = vi.fn(() => new Promise<never>((_resolve, reject) => (fail = reject)));
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "stranded work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  fixture.leave();
  await act(async () => fail(new Error("No space left")));
  await waitFor(() => expect(page.outbox.returned).toMatchObject([{ text: "stranded work" }]));
  expect(fixture.draft.text).toBe("");
});

it("sends two messages in order that waited for the same new worktree", async () => {
  const page = openPage();
  const { create, finish } = slowWorktree();
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "first work");
  await sendText(fixture, "second work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await finish();
  const start = (text: string) => ({
    operation: "projectSessions.start",
    input: { text, workingDirectory: "/worktrees/new" },
  });
  await waitFor(() => expect(page.sent).toMatchObject([start("first work"), start("second work")]));
  expect(create).toHaveBeenCalledOnce();
  expect(fixture.draft.text).toBe("");
});

it("returns a cancelled message that is still cleaned up, and keeps the order of the others", async () => {
  const page = openPage();
  const first = Promise.withResolvers<{ text: string; comments: string[] }>();
  const postProcessPrompt = vi.fn<Client["workspaces"]["postProcessPrompt"]>(async ({ text }) =>
    text === "the first words" ? await first.promise : { text, comments: [] },
  );
  using fixture = renderConversationSession(
    "project",
    { ...page.client, workspaces: { postProcessPrompt } },
    [],
    "Preview",
  );
  fixture.publish({ streaming: true });
  fixture.enablePostProcessing();
  await sendText(fixture, "the first words");
  await sendText(fixture, "the second words");
  await sendText(fixture, "the third words");
  await fixture.user.click(
    screen.getByRole("button", { name: "Cancel queued message: the second words" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel }).value,
    ).toBe("the second words"),
  );
  expect(screen.queryByText("the second words", { selector: "span" })).toBeNull();
  expect(page.sent).toEqual([]);
  await act(async () => first.resolve({ text: "the first words", comments: [] }));
  await waitFor(() =>
    expect(page.sent.map(({ input }) => input.text)).toEqual([
      "the first words",
      "the third words",
    ]),
  );
});
